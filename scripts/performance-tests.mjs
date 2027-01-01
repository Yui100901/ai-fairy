import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scenarios, summarize } from './performance.mjs'
import './gpu-performance-tests.mjs'
import './model-fixtures-tests.mjs'
import './part-input-tests.mjs'

function fixtures() {
  return Object.fromEntries(scenarios.map(scenario => [scenario, {
    schema: 1, baselineConfirmed: true, scenario,
    series: '3fd222ab-c28f-4ee0-9c0b-deb1fd203311',
    commit: 'a'.repeat(40), platform: 'windows-x64', distribution: 'release-nsis',
    osVersion: '10.0.22631', webViewVersion: '140.0.0.0', powerPlan: 'balanced',
    logicalProcessors: 8, warmupMs: 60_010,
    samples: Array.from({ length: 300 }, () => ({
      intervalMs: 1000, privateWorkingSetBytes: 250 * 1_048_576, cpuPercent: 2,
      webViews: 4, started: 0, exited: 0,
    })),
  }]))
}

test('inclusive idle targets, peaks, median and last-minute change use correct units', () => {
  const runs = fixtures()
  runs.animation.samples.forEach(s => { s.cpuPercent = 15 })
  runs.double.samples.slice(-60).forEach(s => { s.cpuPercent = 3 })
  runs.double.samples[0].privateWorkingSetBytes = 400 * 1_048_576
  const { metrics, doubleIdle, complete } = summarize(runs)
  assert.equal(complete, true)
  assert.ok(Object.values(doubleIdle).every(Boolean))
  assert.equal(metrics.double.privateWorkingSetMiB.peak, 400)
  assert.deepEqual(metrics.double.cpuPercent, { count: 300, median: 2, peak: 3, lastMinuteDelta: 1 })
  runs.double.samples.slice(150).forEach(s => {
    s.cpuPercent = 2.00001
    s.privateWorkingSetBytes += 1
  })
  const over = summarize(runs)
  assert.equal(over.metrics.double.cpuPercent.median, (2 + 2.00001) / 2)
  assert.ok(Object.values(over.doubleIdle).every(x => x === false))
})

test('reject missing, mixed, invalid or mistimed runs', () => {
  for (const corrupt of [
    r => { delete r.single }, r => { r.hidden.scenario = 'double' },
    r => { r.single.commit = 'b'.repeat(40) }, r => { r.tray.logicalProcessors = 0 },
    r => { r.hidden.webViewVersion = '141.0.0.0' }, r => { r.double.baselineConfirmed = false },
    r => { r.animation.warmupMs = 59999 }, r => { r.tray.samples.pop() },
    r => { r.double.samples[1].privateWorkingSetBytes = 0 },
    r => { r.double.samples[1].cpuPercent = NaN },
    r => { r.double.samples[1].cpuPercent = null },
    r => { r.double.samples[2].webViews = 2 },
    r => { r.double.samples[3].intervalMs = 1600 },
    r => r.tray.samples.forEach(s => { s.intervalMs += 20 }),
  ]) {
    const runs = fixtures()
    corrupt(runs)
    assert.throws(() => summarize(runs))
  }
})

test('a process replacement leaves the CPU budget undecided and preserves memory', () => {
  const runs = fixtures()
  Object.assign(runs.double.samples[10], { cpuPercent: null, started: 1, exited: 1 })
  const report = summarize(runs)
  assert.equal(report.complete, false)
  assert.equal(report.metrics.double.cpuPercent.count, 299)
  assert.equal(report.metrics.double.privateWorkingSetMiB.count, 300)
  assert.equal(report.doubleIdle.cpuMedianAtMost2Percent, null)
})

test('CLI exit codes distinguish missing data, over-budget and complete. Never echo paths', t => {
  const dir = mkdtempSync(join(tmpdir(), 'fairy-private-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = () => spawnSync(process.execPath, [join(import.meta.dirname, 'performance.mjs'), dir],
    { encoding: 'utf8' })
  const absent = run()
  assert.equal(absent.status, 2)
  assert.ok(!absent.stderr.includes(dir))
  const fixturesByKey = fixtures()
  const save = () => scenarios.forEach(key => {
    writeFileSync(join(dir, key + '.json'), JSON.stringify(fixturesByKey[key]))
  })
  fixturesByKey.tray.privatePath = dir
  save()
  const ok = run()
  assert.equal(ok.status, 0)
  assert.ok(!ok.stdout.includes(dir))
  fixturesByKey.double.samples.forEach(s => { s.cpuPercent = 3 })
  save()
  assert.equal(run().status, 1)
})

// Load functions only. No live CIM providers or Windows desktop are needed.
const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh'
const options = { cwd: import.meta.dirname, encoding: 'utf8',
  env: { ...process.env, POWERSHELL_TELEMETRY_OPTOUT: '1' } }
const ps = code => spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', code], options)
const available = ps('exit 0').status === 0

test('PID ancestry, replacements and normalized CPU use synthetic Windows counters', {
  skip: !available && 'PowerShell unavailable',
}, () => {
  const result = ps(String.raw`
    . ./measure-windows.ps1
    function Item($id, $parent, $birth, $name, $cpu) {
        [pscustomobject]@{ IDProcess=$id; CreatingProcessID=$parent; ElapsedTime=$birth
          Name=$name; PercentProcessorTime=$cpu; WorkingSetPrivate=4096; Timestamp_Sys100NS=10000000L }
    }
    $rows = @(
        Item 1 0 10 'ai-fairy' 20
        Item 3 2 15 'msedgewebview2#1' 11
        Item 2 1 11 'msedgewebview2' 10
        Item 4 1 9 'msedgewebview2#2' 9
        Item 5 1 11 'codex' 12
        Item 6 5 12 'msedgewebview2#3' 12
        Item 7 1 11 'msedge' 11
        Item 8 0 2 'msedgewebview2#4' 3
        Item 9 1 11 'ai-fairy#1' 15
    )
    $first = Select-FairyTree $rows 1 $null
    $nextRows = foreach ($item in $rows) {
        $copy = $item.PSObject.Copy()
        $copy.Timestamp_Sys100NS += 10000000L
        $copy.PercentProcessorTime += 200000
        $copy
    }
    $second = Select-FairyTree $nextRows 1 $first
    $stable = Measure-FairyInterval $first $second 4
    $nextRows[2] = Item 2 1 25 'msedgewebview2#5' 0
    $nextRows[0].Timestamp_Sys100NS += 10000000L
    $third = Select-FairyTree $nextRows 1 $second
    $replaced = Measure-FairyInterval $second $third 4
    $nextRows[0] = Item 1 0 100 'ai-fairy' 99
    $rootRejected = $false
    try { $null = Select-FairyTree $nextRows 1 $third } catch { $rootRejected = $true }
    ConvertTo-Json -Compress -InputObject @($stable,$replaced,$rootRejected)
  `)
  assert.equal(result.status, 0, result.stderr)
  const [stable, replaced, rejected] = JSON.parse(result.stdout)
  assert.deepEqual(stable, { intervalMs: 1000, cpuPercent: 1.5, privateWorkingSetBytes: 12288,
    webViews: 2, started: 0, exited: 0 })
  assert.deepEqual(replaced, { ...stable, cpuPercent: null, started: 1, exited: 1 })
  assert.equal(rejected, true)
})

test('GPU sampler excludes foreign counters, detects PID reuse and leaves absent fields unmeasured', {
  skip: !available && 'PowerShell unavailable',
}, () => {
  const result = ps(String.raw`
    . ./measure-gpu-windows.ps1
    $scope = @{ Owned = @{ 1 = @{ElapsedTime=2}; 2 = @{ElapsedTime=3} } }
    $engines = @(
        @{Name='pid_2_luid_0x0000_0x0042_phys_0_eng_1_engtype_3D';UtilizationPercentage=7}
        @{Name='pid_1_luid_0x0000_0x0042_phys_0_eng_0_engtype_Copy';UtilizationPercentage=2}
        @{Name='pid_20_luid_0x0000_0x0042_phys_0_eng_1_engtype_3D';UtilizationPercentage=85}
    )
    $memory = @(
        @{Name='pid_2_luid_0x0000_0x0042_phys_0';DedicatedUsage=123;SharedUsage=456}
        @{Name='pid_20_luid_0x0000_0x0042_phys_0';DedicatedUsage=800;SharedUsage=1000}
    )
    $measured = Measure-FairyGpu $scope $engines $memory
    $missing = Measure-FairyGpu $scope @() @()
    $other = @{ Owned = @{ 1 = @{ElapsedTime=2}; 2 = @{ElapsedTime=8} } }
    $changed = Get-FairyGpuSample $scope $scope $other $measured 4
    ConvertTo-Json -Compress -InputObject @($measured, $missing, $changed)
  `)
  assert.equal(result.status, 0, result.stderr)
  const [measured, missing, changed] = JSON.parse(result.stdout)
  assert.deepEqual(measured, { gpuProcesses: 2, maxProcessEnginePercent: 7, dedicatedBytes: 123, sharedBytes: 456 })
  assert.deepEqual(missing, { gpuProcesses: null, maxProcessEnginePercent: null, dedicatedBytes: null, sharedBytes: null })
  assert.deepEqual(changed, { status: 'process-changed' })
})
