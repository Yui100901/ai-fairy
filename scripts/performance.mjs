// Report the two A20 Windows idle budgets. No package, rendering or release verdict.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const scenarios = ['tray', 'single', 'double', 'hidden', 'animation']
const environment = ['series', 'commit', 'platform', 'distribution', 'osVersion', 'webViewVersion',
  'powerPlan', 'logicalProcessors']
const integer = (x, min = 0) => Number.isSafeInteger(x) && x >= min
const matches = (x, pattern) => typeof x === 'string' && pattern.test(x)
const check = (ok, message) => { if (!ok) throw new Error(message) }

function validate(run, scenario, first) {
  check(run?.schema === 1 && run.scenario === scenario && run.baselineConfirmed === true &&
    run.platform === 'windows-x64' && run.distribution === 'release-nsis' &&
    matches(run.series, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/) &&
    matches(run.commit, /^[0-9a-f]{40}$/) && matches(run.osVersion, /^\d+\.\d+\.\d+$/) &&
    matches(run.webViewVersion, /^\d+\.\d+\.\d+\.\d+$/) &&
    ['balanced', 'performance', 'saver', 'custom'].includes(run.powerPlan) &&
    integer(run.logicalProcessors, 1), 'invalid baseline')
  check(environment.every(key => run[key] === first[key]), 'mixed test conditions')
  check(integer(run.warmupMs, 60_000) && Array.isArray(run.samples) &&
    run.samples.length === 300, 'incomplete run')
  let duration = 0
  let priorViews
  for (const sample of run.samples) {
    check(sample && Number.isFinite(sample.intervalMs) &&
      sample.intervalMs >= 500 && sample.intervalMs <= 1500, 'invalid sample interval')
    duration += sample.intervalMs
    check(integer(sample.privateWorkingSetBytes, 1) && integer(sample.webViews, 1) &&
      integer(sample.started) && integer(sample.exited) && sample.started <= sample.webViews &&
      (priorViews === undefined || sample.webViews === priorViews + sample.started - sample.exited),
    'invalid process sample')
    priorViews = sample.webViews
    const cpu = sample.cpuPercent
    check(sample.started + sample.exited > 0 ? cpu === null :
      Number.isFinite(cpu) && cpu >= 0 && cpu <= 100, 'invalid CPU sample')
  }
  check(Math.abs(duration - 300_000) <= 1000, 'invalid total duration')
  return duration
}

function median(values) {
  const sorted = values.filter(x => x !== null).sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (!middle) return sorted[0] ?? null
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function stats(values) {
  const before = median(values.slice(-120, -60))
  const end = median(values.slice(-60))
  const valid = values.filter(x => x !== null)
  return {
    count: valid.length,
    median: median(valid),
    peak: valid.length ? Math.max(...valid) : null,
    lastMinuteDelta: before === null || end === null ? null : end - before,
  }
}

export function summarize(runs) {
  const metrics = {}
  for (const key of scenarios) {
    const run = runs[key]
    const durationMs = validate(run, key, runs.tray)
    metrics[key] = {
      durationMs,
      cpuPercent: stats(run.samples.map(s => s.cpuPercent)),
      privateWorkingSetMiB: stats(run.samples.map(s => s.privateWorkingSetBytes / 1_048_576)),
      webViews: stats(run.samples.map(s => s.webViews)),
      started: run.samples.reduce((n, s) => n + s.started, 0),
      exited: run.samples.reduce((n, s) => n + s.exited, 0),
    }
  }
  const idle = metrics.double
  // A replacement makes one CPU interval unknowable. Keep diagnostic
  // statistics, but don't grant a pass for a partial series.
  return {
    conditions: Object.fromEntries(environment.map(k => [k, runs.tray[k]])),
    metrics,
    complete: scenarios.every(k => metrics[k].cpuPercent.count === 300),
    doubleIdle: {
      cpuMedianAtMost2Percent: idle.cpuPercent.count === 300 ? idle.cpuPercent.median <= 2 : null,
      privateWorkingSetMedianAtMost250MiB: idle.privateWorkingSetMiB.median <= 250,
    },
  }
}

if (import.meta.main) {
  try {
    check(process.argv.length === 3, 'expected one directory')
    const runs = Object.fromEntries(scenarios.map(key => [
      key, JSON.parse(readFileSync(join(process.argv[2], key + '.json'), 'utf8')),
    ]))
    const report = summarize(runs)
    console.log(JSON.stringify(report, null, 2))
    if (!report.complete || !Object.values(report.doubleIdle).every(value => value === true)) {
      process.exitCode = 1
    }
  } catch {
    // Never include local paths or malformed input in shared logs.
    console.error('Missing or invalid Windows samples. Check all five runs against docs/performance.md.')
    process.exitCode = 2
  }
}
