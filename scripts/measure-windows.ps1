#Requires -Version 5.1
# Run only against an already running Release installation. See docs/performance.md.
[CmdletBinding()]
param(
    [int]$RootProcessId,
    [ValidateSet('tray','single','double','hidden','animation')][string]$Scenario,
    [guid]$Series,
    [ValidatePattern('^[0-9a-fA-F]{40}$')][string]$Commit,
    [ValidatePattern('^\d+\.\d+\.\d+\.\d+$')][string]$WebViewVersion,
    [ValidateSet('balanced','performance','saver','custom')][string]$PowerPlan,
    [string]$OutputDirectory,
    [switch]$BaselineConfirmed
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Read-FairyCounters {
    # One snapshot, no cross-provider PID joins. Never request command lines,
    # executable paths, titles, user identities, or machine identifiers.
    Get-CimInstance -ClassName Win32_PerfRawData_PerfProc_Process -Property @(
        'Name','IDProcess','CreatingProcessID','ElapsedTime','PercentProcessorTime',
        'Timestamp_Sys100NS','WorkingSetPrivate'
    ) -Filter "Name LIKE 'ai-fairy%' OR Name LIKE 'msedgewebview2%'"
}

function Select-FairyTree([object[]]$Rows, [int]$RootId, $Previous) {
    # In the raw counter class PERF_ELAPSED_TIME is the process start tick,
    # not the formatted age. The PID alone is not a stable identity.
    $root = @($Rows | Where-Object {
        $_.IDProcess -eq $RootId -and $_.Name -match '^ai-fairy(?:\.exe)?(?:#\d+)?$'
    })
    if ($root.Count -ne 1) { throw 'AI Fairy root missing or ambiguous.' }
    $main = $root[0]
    if ($null -ne $Previous -and $Previous.Start -ne $main.ElapsedTime) {
        throw 'AI Fairy root changed. Repeat this run.'
    }
    $owned = @{}
    $owned[[int]$RootId] = $main
    $views = @($Rows | Where-Object { $_.Name -match '^msedgewebview2(?:\.exe)?(?:#\d+)?$' })
    do {
        $before = $owned.Count
        foreach ($view in $views) {
            $id = [int]$view.IDProcess
            if ($owned.ContainsKey($id)) { continue }
            $parent = $owned[[int]$view.CreatingProcessID]
            # A previously observed child can outlive its original parent.
            $known = $null -ne $Previous -and $Previous.Owned.ContainsKey($id) -and
                $Previous.Owned[$id].ElapsedTime -eq $view.ElapsedTime
            if ($known -or ($null -ne $parent -and $parent.ElapsedTime -le $view.ElapsedTime)) {
                $owned[$id] = $view
            }
        }
    } while ($owned.Count -gt $before)

    if ($owned.Count -lt 2) { throw 'No dedicated WebView2 process found.' }
    $bytes = 0L
    foreach ($item in $owned.Values) {
        if ($item.ElapsedTime -le 0 -or $item.Timestamp_Sys100NS -le 0 -or
            $null -eq $item.WorkingSetPrivate -or $null -eq $item.PercentProcessorTime) {
            throw 'Required process counter unavailable.'
        }
        $bytes += [long]$item.WorkingSetPrivate
    }
    if ($bytes -le 0) { throw 'Private working set unavailable.' }
    @{
        Owned = $owned
        Start = $main.ElapsedTime
        Time = [long]$main.Timestamp_Sys100NS
        Bytes = $bytes
    }
}

function Measure-FairyInterval($Previous, $Current, [int]$Cores) {
    $ticks = $Current.Time - $Previous.Time
    if ($ticks -le 0 -or $Cores -lt 1) { throw 'Invalid counter clock or CPU count.' }
    $cpu = 0L
    $matched = 0
    foreach ($id in $Current.Owned.Keys) {
        $item = $Current.Owned[$id]
        $old = $Previous.Owned[$id]
        if ($null -eq $old -or $old.ElapsedTime -ne $item.ElapsedTime) { continue }
        $delta = [long]$item.PercentProcessorTime - [long]$old.PercentProcessorTime
        if ($delta -lt 0) { throw 'Process CPU counter regressed.' }
        $cpu += $delta
        $matched++
    }
    # Both counters use 100 ns units. The final CPU ticks of an exited child
    # are unknown. Never substitute zero or a replacement's lifetime total.
    $started = $Current.Owned.Count - $matched
    $exited = $Previous.Owned.Count - $matched
    # PowerShell 5.1 serializes an if-expression with no false branch as an
    # empty object. Keep an unavailable CPU sample as an explicit JSON null.
    $percent = $null
    if ($started + $exited -eq 0) {
        $percent = 100.0 * $cpu / $ticks / $Cores
    }
    [ordered]@{
        intervalMs = $ticks / 10000.0
        cpuPercent = $percent
        privateWorkingSetBytes = $Current.Bytes
        webViews = $Current.Owned.Count - 1
        started = $started
        exited = $exited
    }
}

# Synthetic tests can load the pure functions without polling any machine.
if ($MyInvocation.InvocationName -eq '.') { return }
if ($env:OS -ne 'Windows_NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
    throw 'Use a 64-bit shell on Windows x64.'
}
if (!$BaselineConfirmed -or !$Scenario -or !$Commit -or !$PowerPlan -or !$WebViewVersion -or
    !$OutputDirectory -or !$Series -or $Series -eq [guid]::Empty -or $RootProcessId -le 0) {
    throw 'Supply all arguments and confirm the baseline described in docs/performance.md.'
}
$dest = Join-Path $OutputDirectory ($Scenario.ToLowerInvariant() + '.json')
if (Test-Path -LiteralPath $dest) { throw 'Scenario already recorded. Use a fresh directory.' }
$cores = [int](Get-CimInstance -ClassName Win32_ComputerSystem -Property NumberOfLogicalProcessors).NumberOfLogicalProcessors
$os = (Get-CimInstance -ClassName Win32_OperatingSystem -Property Version).Version
$initial = Select-FairyTree @(Read-FairyCounters) $RootProcessId $null
$warm = [Diagnostics.Stopwatch]::StartNew()
Start-Sleep -Seconds 60
$warmupMs = $warm.ElapsedMilliseconds
$last = Select-FairyTree @(Read-FairyCounters) $RootProcessId $initial
$clock = [Diagnostics.Stopwatch]::StartNew()
$samples = foreach ($second in 1..300) {
    # Schedule absolute deadlines so CIM query time doesn't accumulate.
    $delay = $second * 1000 - $clock.ElapsedMilliseconds
    if ($delay -le 0) { throw 'Sampling missed a deadline. Repeat this run.' }
    Start-Sleep -Milliseconds $delay
    $next = Select-FairyTree @(Read-FairyCounters) $RootProcessId $last
    Measure-FairyInterval $last $next $cores
    $last = $next
}

$report = [ordered]@{
    schema = 1
    scenario = $Scenario.ToLowerInvariant()
    series = $Series.ToString()
    commit = $Commit.ToLowerInvariant()
    platform = 'windows-x64'
    distribution = 'release-nsis'
    osVersion = $os
    webViewVersion = $WebViewVersion
    powerPlan = $PowerPlan.ToLowerInvariant()
    logicalProcessors = $cores
    baselineConfirmed = [bool]$BaselineConfirmed
    warmupMs = $warmupMs
    samples = $samples
}
$json = ConvertTo-Json -InputObject $report -Depth 4 -Compress
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
$file = [IO.File]::Open($dest, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
try { $file.Write($bytes, 0, $bytes.Length) } finally { $file.Dispose() }
Write-Output 'Scenario recorded. Run the Node summary when all five are ready.'
