#Requires -Version 5.1
# Local diagnostic only. Do not use this run for the A20 idle budget.
[CmdletBinding()]
param(
    [int]$ApplicationPid,
    [ValidateSet('baseline','saver')][string]$Policy,
    [ValidateSet('image','glb-static','glb-animated','vrm','double','copies')][string]$Case,
    [ValidateSet('load','idle','action','resume','switch')][string]$Phase,
    [ValidateRange(1,3)][int]$Trial,
    [guid]$GroupId,
    [ValidatePattern('^[0-9a-fA-F]{40}$')][string]$Revision,
    [ValidatePattern('^\d+\.\d+\.\d+\.\d+$')][string]$RuntimeVersion,
    [ValidateSet('balanced','performance','saver','custom')][string]$Plan,
    [ValidateSet('ac','battery')][string]$Supply,
    [ValidateSet('integrated','discrete','hybrid','virtual')][string]$Graphics,
    [ValidatePattern('^\d+(?:\.\d+){1,5}$')][string]$DriverVersion,
    [int]$ScreenWidth, [int]$ScreenHeight, [int]$Dpi, [int]$RefreshHz,
    [int]$WindowWidth, [int]$WindowHeight,
    [string]$Folder,
    [switch]$ConditionsConfirmed
)
# Reuse the existing PID/start-tick ancestry and CPU denominator unchanged.
. "$PSScriptRoot/measure-windows.ps1"

function Measure-FairyGpu($Tree, $Engines, $Memory) {
    $owners = @{}
    $peak = $null
    $dedicated = $null
    $shared = $null
    $prefix = '^pid_(\d+)_luid_0x[0-9a-f]+_0x[0-9a-f]+_phys_\d+'
    foreach ($row in $Engines) {
        if (!($row.Name -match ($prefix + '_eng_\d+_engtype_.+$'))) { continue }
        $owner = [int]$Matches[1]
        if (!$Tree.Owned.ContainsKey($owner)) { continue }
        $value = $row.UtilizationPercentage
        if ($null -eq $value -or $value -lt 0 -or $value -gt 100) { $peak = $null; break }
        $owners[$owner] = $true
        if ($null -eq $peak -or $peak -lt $value) { $peak = [double]$value }
    }
    foreach ($row in $Memory) {
        if (!($row.Name -match ($prefix + '$'))) { continue }
        $owner = [int]$Matches[1]
        if (!$Tree.Owned.ContainsKey($owner)) { continue }
        if ($null -eq $row.DedicatedUsage -or $null -eq $row.SharedUsage) {
            $dedicated = $shared = $null
            break
        }
        $owners[$owner] = $true
        $dedicated = [long]$dedicated + [long]$row.DedicatedUsage
        $shared = [long]$shared + [long]$row.SharedUsage
    }
    # Some drivers return a placeholder zero for unsupported memory counters.
    # Avoid conditional hash values here: PowerShell 5.1 emits an empty object
    # for an if-expression without an else branch instead of JSON null.
    $processCount = $null
    if ($owners.Count -gt 0) { $processCount = $owners.Count }
    $dedicatedBytes = $null
    if ($dedicated -gt 0) { $dedicatedBytes = $dedicated }
    $sharedBytes = $null
    if ($shared -gt 0) { $sharedBytes = $shared }
    [ordered]@{
        gpuProcesses = $processCount
        maxProcessEnginePercent = $peak
        dedicatedBytes = $dedicatedBytes
        sharedBytes = $sharedBytes
    }
}

function Read-FairyGpu($Tree) {
    # Never request command lines or machine-wide adapter totals. Check the
    # process IDs again in Measure-FairyGpu even if WQL applied our filter.
    $filter = ($Tree.Owned.Keys | ForEach-Object { "Name LIKE 'pid[_]$([int]$_)[_]%'" }) -join ' OR '
    $engines = $memory = $null
    try {
        $engines = Get-CimInstance -ClassName Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter $filter -Property Name,UtilizationPercentage
    } catch { $engines = $null }
    try {
        $memory = Get-CimInstance -ClassName Win32_PerfRawData_GPUPerformanceCounters_GPUProcessMemory -Filter $filter -Property Name,DedicatedUsage,SharedUsage
    } catch { $memory = $null }
    try { Measure-FairyGpu $Tree $engines $memory }
    catch { Measure-FairyGpu $Tree @() @() }
}

function Get-FairyGpuSample($Previous, $Before, $After, $Gpu, [int]$Cores) {
    # GPU counters identify processes by PID alone. Bracket the provider
    # queries with native start-tick checks and retire the entire interval
    # on a replacement, including one that reuses a PID.
    if (!$Previous -or !$Before -or !$After) { return @{ status = 'process-unavailable' } }
    foreach ($snapshot in @($Before, $After)) {
        if ($Previous.Owned.Count -ne $snapshot.Owned.Count) { return @{ status = 'process-changed' } }
        foreach ($id in $Previous.Owned.Keys) {
            if (!$snapshot.Owned.ContainsKey($id) -or $snapshot.Owned[$id].ElapsedTime -ne $Previous.Owned[$id].ElapsedTime) {
                return @{ status = 'process-changed' }
            }
        }
    }
    $sample = Measure-FairyInterval $Previous $After $Cores
    if ($sample.intervalMs -lt 500 -or $sample.intervalMs -gt 1500 -or $sample.cpuPercent -gt 100) {
        return @{ status = 'clock-gap' }
    }
    $sample.status = 'ok'
    foreach ($key in $Gpu.Keys) { $sample[$key] = $Gpu[$key] }
    $sample
}

if ($MyInvocation.InvocationName -eq '.') { return }
if ($env:OS -ne 'Windows_NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Use a 64-bit shell on Windows x64.'
}
if (!$ConditionsConfirmed -or !$Policy -or !$Case -or !$Phase -or !$Trial -or !$GroupId -or
    $GroupId -eq [guid]::Empty -or !$Revision -or !$RuntimeVersion -or !$Plan -or !$Supply -or
    !$Graphics -or !$DriverVersion -or !$Folder -or $ApplicationPid -le 0 -or $ScreenWidth -le 0 -or
    $ScreenHeight -le 0 -or $Dpi -le 0 -or $RefreshHz -le 0 -or $WindowWidth -le 0 -or $WindowHeight -le 0) {
    throw 'Supply all arguments and confirm the conditions in docs/gpu-measurement.md.'
}
$dest = Join-Path $Folder ("$Policy.$Case.$Phase.$Trial.windows.json".ToLowerInvariant())
if (Test-Path -LiteralPath $dest) { throw 'Trial already exists.' }
$computer = Get-CimInstance -ClassName Win32_ComputerSystem -Property NumberOfLogicalProcessors,TotalPhysicalMemory
$cores = [int]$computer.NumberOfLogicalProcessors
$conditions = [ordered]@{
    series = $GroupId.ToString()
    platform = 'windows-x64'
    distribution = 'release-nsis'
    osVersion = (Get-CimInstance -ClassName Win32_OperatingSystem -Property Version).Version
    webViewVersion = $RuntimeVersion
    logicalProcessors = $cores
    ramGiB = [math]::Round($computer.TotalPhysicalMemory / 1GB)
    powerPlan = $Plan.ToLowerInvariant()
    supply = $Supply.ToLowerInvariant()
    graphics = $Graphics.ToLowerInvariant()
    driverVersion = $DriverVersion
    screenWidth = $ScreenWidth
    screenHeight = $ScreenHeight
    dpi = $Dpi
    refreshHz = $RefreshHz
    windowWidth = $WindowWidth
    windowHeight = $WindowHeight
}
$last = Select-FairyTree @(Read-FairyCounters) $ApplicationPid $null
$null = Read-FairyGpu $last
Write-Output 'Warm-up: 60 seconds. Prepare the local frame diagnostic.'
Start-Sleep -Seconds 60
$last = Select-FairyTree @(Read-FairyCounters) $ApplicationPid $last
$reference = $last
Write-Output 'Start the diagnostic now. Sampling for 60 seconds.'
$clock = [Diagnostics.Stopwatch]::StartNew()
$samples = foreach ($second in 1..60) {
    $delay = $second * 1000 - $clock.ElapsedMilliseconds
    if ($delay -gt 0) { Start-Sleep -Milliseconds $delay }
    try {
        $before = Select-FairyTree @(Read-FairyCounters) $ApplicationPid $reference
        $gpu = Read-FairyGpu $before
        $after = Select-FairyTree @(Read-FairyCounters) $ApplicationPid $before
        Get-FairyGpuSample $last $before $after $gpu $cores
        $reference = $last = $after
    } catch {
        @{ status = 'process-unavailable' }
        $last = $null
    }
}
Write-Output 'Stop and save the frame diagnostic now.'
$report = [ordered]@{
    schema = 1
    policy = $Policy.ToLowerInvariant()
    scenario = $Case.ToLowerInvariant()
    phase = $Phase.ToLowerInvariant()
    trial = $Trial
    commit = $Revision.ToLowerInvariant()
    conditions = $conditions
    warmupSeconds = 60
    samples = $samples
}
$json = ConvertTo-Json -InputObject $report -Depth 5 -Compress
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
$file = [IO.File]::Open($dest, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
try { $file.Write($bytes, 0, $bytes.Length) } finally { $file.Dispose() }
