// Independent diagnostic evidence. Never convert resource counts to GPU
// utilization, or apply the A20 idle thresholds to these runs.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const policies = ['baseline', 'saver']
const scenarios = ['image', 'glb-static', 'glb-animated', 'vrm', 'double', 'copies']
const phases = ['load', 'idle', 'action', 'resume', 'switch']
const trials = [1, 2, 3]
const metrics = {
  cpuPercent: 'cpuPercent', privateWorkingSetMiB: 'privateWorkingSetBytes',
  maxProcessEnginePercent: 'maxProcessEnginePercent', dedicatedMiB: 'dedicatedBytes', sharedMiB: 'sharedBytes',
  webViews: 'webViews', gpuProcesses: 'gpuProcesses',
}
const fields = {
  series: /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
  platform: ['windows-x64'], distribution: ['release-nsis'],
  osVersion: /^\d+\.\d+\.\d+$/, webViewVersion: /^\d+\.\d+\.\d+\.\d+$/,
  powerPlan: ['balanced', 'performance', 'saver', 'custom'], supply: ['ac', 'battery'],
  graphics: ['integrated', 'discrete', 'hybrid', 'virtual'], driverVersion: /^\d+(?:\.\d+){1,5}$/,
}
const counts = ['logicalProcessors', 'ramGiB', 'screenWidth', 'screenHeight', 'dpi', 'refreshHz', 'windowWidth', 'windowHeight']
const check = ok => { if (!ok) throw new Error('Missing, invalid or mixed measurements') }
const uint = n => Number.isSafeInteger(n) && n >= 0
const decimal = n => Number.isFinite(n) && n >= 0
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value)
const map = (keys, fn) => Object.fromEntries(keys.map(key => [key, fn(key)]))

function conditions(input) {
  const result = map(Object.keys(fields), key => {
    const type = fields[key]
    const value = input[key]
    check(type instanceof RegExp ? matches(value, type) : type.includes(value))
    return value
  })
  for (const key of counts) {
    check(uint(input[key]) && input[key] > 0)
    result[key] = input[key]
  }
  return result
}

function median(values) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? sorted[mid] : (sorted[mid] + sorted[mid - 1]) / 2
}

function summarizeWindows(run, key, report) {
  check(run.schema === 1 && run.warmupSeconds === 60 && Array.isArray(run.samples) && run.samples.length === 60)
  check(policies.includes(run.policy) && scenarios.includes(run.scenario) && phases.includes(run.phase) && trials.includes(run.trial))
  check([run.policy, run.scenario, run.phase, run.trial].join('.') === key)
  check(matches(run.commit, /^[0-9a-f]{40}$/))
  const env = conditions(run.conditions)
  report.conditions ??= env
  check(JSON.stringify(report.conditions) === JSON.stringify(env))
  report.commits[run.policy] ??= run.commit
  check(run.commit === report.commits[run.policy])
  const gaps = { 'process-unavailable': 0, 'process-changed': 0, 'clock-gap': 0 }
  const data = map(Object.keys(metrics), () => [])
  let durationMs = 0
  for (const s of run.samples) {
    if (s.status !== 'ok') {
      check(typeof s.status === 'string' && Object.hasOwn(gaps, s.status))
      gaps[s.status]++
      continue
    }
    check(decimal(s.intervalMs) && s.intervalMs >= 500 && s.intervalMs <= 1500)
    durationMs += s.intervalMs
    check(uint(s.webViews) && s.webViews >= 1 && uint(s.privateWorkingSetBytes) && s.privateWorkingSetBytes > 0)
    check(decimal(s.cpuPercent) && s.cpuPercent <= 100)
    check(s.gpuProcesses === null || (uint(s.gpuProcesses) && s.gpuProcesses > 0 && s.gpuProcesses <= s.webViews + 1))
    for (const [metric, column] of Object.entries(metrics)) {
      const value = s[column]
      if (value === null) continue
      if (!['cpuPercent', 'privateWorkingSetBytes', 'webViews'].includes(column)) check(s.gpuProcesses !== null)
      if (column === 'maxProcessEnginePercent') check(decimal(value) && value <= 100)
      else if (column.endsWith('Bytes')) check(uint(value) && value > 0)
      data[metric].push(column.endsWith('Bytes') ? value / 1_048_576 : value)
    }
  }
  if (data.cpuPercent.length === 60) check(Math.abs(durationMs - 60_000) <= 1000)
  const statistics = map(Object.keys(metrics), metric => {
    const values = data[metric]
    return { valid: values.length, missing: 60 - values.length, median: median(values), peak: values.length ? Math.max(...values) : null }
  })
  return { gaps, sampledMs: durationMs || null, statistics }
}

const live = ['scenes', 'contexts', 'animations', 'textures', 'geometries', 'clocks']
const optional = [...live, 'peakClocks', 'estimatedBytes', 'cachedBytes']
function summarizeFrames(input) {
  check(input.version === 1 && uint(input.missingWindows) && Array.isArray(input.targets))
  const ids = new Set()
  const targets = input.targets.map(row => {
    check(uint(row.target) && row.target > 0 && !ids.has(row.target))
    ids.add(row.target)
    const result = {}
    for (const field of ['target', 'frames', 'pauses', 'releases', 'hiddenFrames', ...optional]) {
      check(uint(row[field]) || (optional.includes(field) && row[field] === null))
      result[field] = row[field]
    }
    for (const field of ['elapsedMs', 'fps', 'firstFrameMs', 'meanIntervalMs', 'maxIntervalMs']) {
      check(decimal(row[field]) || (!['elapsedMs', 'fps'].includes(field) && row[field] === null))
      result[field] = row[field]
    }
    return result
  })
  return {
    missingWindows: input.missingWindows, targets,
    alignedDuration: targets.length ? targets.every(t => Math.abs(t.elapsedMs - 60_000) <= 2000) : null,
    drawingWhileHidden: targets.filter(t => t.hiddenFrames > 0).map(t => t.target),
    overlappingClocks: targets.filter(t => t.peakClocks > 1).map(t => t.target),
  }
}

// Only compare live end counts under the same restored workload. A larger
// allocator high-water mark, bounded cache, or model estimate isn't a leak.
function growth(runs) {
  return map(live, field => {
    const values = runs.map(({ frames }) => {
      if (!frames?.alignedDuration || frames.missingWindows || frames.targets.some(t => t[field] === null)) return null
      return frames.targets.reduce((n, t) => n + t[field], 0)
    })
    if (values.includes(null)) return null
    return values[0] < values[1] && values[1] < values[2]
  })
}

function read(path) {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
}

export function summarizeGpu(directory) {
  const files = new Set(readdirSync(directory))
  const report = { conditions: null, commits: {}, rows: [], comparisons: [], missingScenarios: [] }
  for (const scenario of scenarios) {
    for (const phase of phases) {
      const sides = {}
      for (const policy of policies) {
        const runs = trials.map(trial => {
          const key = [policy, scenario, phase, trial].join('.')
          const load = (type, parse) => {
            const name = key + '.' + type + '.json'
            return files.has(name) ? parse(read(join(directory, name)), key, report) : null
          }
          return { trial, windows: load('windows', summarizeWindows), frames: load('frames', summarizeFrames) }
        })
        if (!runs.some(r => r.windows || r.frames)) continue
        const medians = map(Object.keys(metrics), metric => {
          const stats = runs.map(r => r.windows?.statistics[metric])
          return stats.every(s => s?.valid === 60) ? median(stats.map(s => s.median)) : null
        })
        const row = { scenario, phase, policy, medians, runs }
        if (phase === 'switch') row.sustainedGrowth = growth(runs)
        report.rows.push(row)
        sides[policy] = medians
      }
      if (sides.baseline && sides.saver) {
        report.comparisons.push({ scenario, phase, saverMinusBaseline: map(Object.keys(metrics), metric => {
          const before = sides.baseline[metric]
          const after = sides.saver[metric]
          return before === null || after === null ? null : after - before
        }) })
      }
    }
    if (!report.rows.some(row => row.scenario === scenario)) report.missingScenarios.push(scenario)
  }
  check(report.rows.length)
  return report
}

if (import.meta.main) {
  try {
    check(process.argv.length === 3)
    console.log(JSON.stringify(summarizeGpu(process.argv[2]), null, 2))
  } catch {
    console.error('Missing, invalid or mixed measurements. Check docs/gpu-measurement.md.')
    process.exitCode = 2
  }
}
