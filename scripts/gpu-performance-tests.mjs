import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { summarizeGpu } from './gpu-performance.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'private-fairy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const save = (key, value) => writeFileSync(join(dir, key + '.json'), JSON.stringify(value))
  const windows = (scenario, trial = 1, policy = 'baseline', phase = 'idle') => ({
    schema: 1, policy, scenario, phase, trial, warmupSeconds: 60, commit: (policy === 'baseline' ? 'a' : 'b').repeat(40),
    conditions: {
      series: '169a312a-20ba-4233-b955-9de10076cb00', platform: 'windows-x64', distribution: 'release-nsis',
      osVersion: '10.0.12345', webViewVersion: '140.0.0.0', logicalProcessors: 4, ramGiB: 16,
      powerPlan: 'balanced', supply: 'ac', graphics: 'integrated', driverVersion: '9.8.7.6', privatePath: dir,
      screenWidth: 1920, screenHeight: 1080, dpi: 120, refreshHz: 60, windowWidth: 300, windowHeight: 300,
    },
    samples: Array.from({ length: 60 }, () => ({
      status: 'ok', intervalMs: 1000, cpuPercent: 3, privateWorkingSetBytes: 300 * 1_048_576, webViews: 2,
      gpuProcesses: 1, maxProcessEnginePercent: policy === 'baseline' ? 5 : 3, dedicatedBytes: 1_048_576,
      sharedBytes: 4_194_304, user: dir,
    })),
  })
  const cli = () => spawnSync(process.execPath, [join(import.meta.dirname, 'gpu-performance.mjs'), dir], { encoding: 'utf8' })
  return { dir, save, windows, cli }
}

test('GPU matrix keeps six independent workloads, comparable repeats and attribution gaps', t => {
  const { dir, save, windows, cli } = fixture(t)
  for (const scenario of ['image', 'glb-static', 'glb-animated', 'vrm', 'double', 'copies']) {
    for (const trial of [1, 2, 3]) {
      const run = windows(scenario, trial)
      if (scenario === 'copies' && trial === 1) run.samples[10] = { status: 'process-changed', cpuPercent: 0 }
      if (scenario === 'double') {
        for (const value of run.samples) Object.assign(value, {
          gpuProcesses: null, maxProcessEnginePercent: null, dedicatedBytes: null, sharedBytes: null,
        })
      }
      run.samples[0].cpuPercent = 6
      save('baseline.' + scenario + '.idle.' + trial + '.windows', run)
    }
  }
  for (const trial of [1, 2, 3]) save('saver.image.idle.' + trial + '.windows', windows('image', trial, 'saver'))
  const result = cli()
  assert.equal(result.status, 0)
  assert.ok(!result.stdout.includes(dir))
  const { rows, comparisons, missingScenarios } = JSON.parse(result.stdout)
  assert.deepEqual(missingScenarios, [])
  assert.equal(rows.length, 7)
  assert.equal(rows[0].medians.sharedMiB, 4)
  assert.equal(rows[0].runs[0].windows.statistics.cpuPercent.peak, 6)
  assert.equal(rows[0].runs[0].frames, null)
  const partial = rows.at(-1)
  assert.equal(partial.medians.cpuPercent, null)
  assert.equal(partial.runs[0].windows.gaps['process-changed'], 1)
  assert.equal(partial.runs[0].windows.statistics.dedicatedMiB.valid, 59)
  assert.equal(rows.at(-2).medians.privateWorkingSetMiB, 300)
  assert.deepEqual(rows.at(-2).runs[0].windows.statistics.maxProcessEnginePercent,
    { valid: 0, missing: 60, median: null, peak: null })
  assert.equal(comparisons[0].saverMinusBaseline.maxProcessEnginePercent, -2)
})

test('GPU CLI reads local frame diagnostics, finds hidden draws, duplicate clocks and retained live resources', t => {
  const { dir, save, cli } = fixture(t)
  for (const trial of [1, 2, 3]) {
    // Same anonymous schema as the frame diagnostic. No DOM or GPU required.
    const targets = [{
      target: 1, elapsedMs: 60_000, firstFrameMs: 80, fps: 1, frames: 60, pauses: 1, releases: 1,
      hiddenFrames: trial === 2 ? 1 : 0, meanIntervalMs: 1000, maxIntervalMs: 1000,
      scenes: 0, contexts: 0, textures: trial, geometries: 0, clocks: 0, animations: 0, peakClocks: trial === 3 ? 2 : 1,
      estimatedBytes: 8000 * trial, cachedBytes: 4096 * Math.min(2, trial), privatePath: dir,
    }]
    save('baseline.image.switch.' + trial + '.frames', { version: 1, missingWindows: 0, targets, name: dir })
  }
  const result = cli()
  assert.equal(result.status, 0)
  assert.ok(!result.stdout.includes(dir))
  const row = JSON.parse(result.stdout).rows[0]
  assert.deepEqual(row.sustainedGrowth, {
    scenes: false, contexts: false, animations: false, textures: true, geometries: false, clocks: false,
  })
  assert.equal(row.runs[0].frames.targets[0].firstFrameMs, 80)
  assert.equal(row.runs[0].frames.alignedDuration, true)
  assert.deepEqual(row.runs[0].frames.drawingWhileHidden, [])
  assert.deepEqual(row.runs[1].frames.drawingWhileHidden, [1])
  assert.deepEqual(row.runs[2].frames.overlappingClocks, [1])
  assert.equal(row.runs[0].windows, null)
  const late = { ...row.runs[2].frames.targets[0], elapsedMs: 91_000 }
  save('baseline.image.switch.3.frames', { version: 1, missingWindows: 0, targets: [late] })
  assert.equal(summarizeGpu(dir).rows[0].sustainedGrowth.textures, null)
  save('baseline.image.switch.3.frames', { version: 1, missingWindows: 1, targets: [] })
  assert.equal(summarizeGpu(dir).rows[0].sustainedGrowth.textures, null)
})

test('GPU CLI rejects invalid samples and mixed conditions without disclosing local values', t => {
  const { dir, save, windows, cli } = fixture(t)
  const row = windows('vrm')
  save('baseline.vrm.idle.1.windows', row)
  for (const mutate of [
    r => { r.conditions.ramGiB++ }, r => { r.conditions.dpi++ }, r => { r.samples[0].maxProcessEnginePercent = 150 },
    r => { r.samples.pop() }, r => { r.commit = 'b'.repeat(40) }, r => { r.samples[0].gpuProcesses = null },
    r => { r.conditions.powerPlan = dir }, r => { r.phase = 'load' },
  ]) {
    const changed = windows('vrm', 2)
    mutate(changed)
    save('baseline.vrm.idle.2.windows', changed)
    assert.throws(() => summarizeGpu(dir))
  }
  const failure = cli()
  assert.equal(failure.status, 2)
  assert.ok(!(failure.stderr + failure.stdout).includes(dir))
})

test('desktop diagnostic exports pair with process samples for an original and its mirror', async t => {
  const { animationClock, startDiagnostics, finishDiagnostics, readSamples, loading, frameSample, released } =
    await import('../src/appearance/diagnostics.ts')
  const { windows, save, cli } = fixture(t)
  const source = { dataset: {} }
  const mirror = { dataset: {} }
  let now = 0
  t.mock.method(performance, 'now', () => now)
  globalThis.document = { hidden: false, querySelectorAll: () => [source, mirror] }
  t.after(() => { finishDiagnostics(); delete globalThis.document })
  for (const trial of [1, 2, 3]) {
    const stop = animationClock(source)
    startDiagnostics()
    loading(source)
    now += 20
    frameSample(source, true)
    frameSample(mirror, true)
    now += 9980
    document.hidden = true
    stop()
    released(source)
    frameSample(source, false)
    frameSample(mirror, false)
    now += 25_000
    document.hidden = false
    const end = animationClock(source)
    for (let i = 0; i < 250; i++) {
      frameSample(source, true)
      frameSample(mirror, true)
      now += 100
    }
    const targets = readSamples(finishDiagnostics()).map((row, i) => ({ target: i + 1, ...row }))
    end()
    const key = 'baseline.copies.resume.' + trial
    save(key + '.windows', windows('copies', trial, 'baseline', 'resume'))
    save(key + '.frames', { version: 1, missingWindows: 0, targets })
  }
  const result = cli()
  assert.equal(result.status, 0, result.stderr)
  const [row] = JSON.parse(result.stdout).rows
  assert.equal(row.medians.sharedMiB, 4)
  for (const { frames } of row.runs) {
    assert.equal(frames.alignedDuration, true)
    assert.deepEqual(frames.drawingWhileHidden, [])
    assert.deepEqual(frames.overlappingClocks, [])
    assert.deepEqual(frames.targets.map(s => s.frames), [251, 251])
    assert.deepEqual(frames.targets.map(s => s.peakClocks), [1, 0])
    assert.deepEqual(frames.targets.map(s => s.pauses), [1, 1])
    assert.deepEqual(frames.targets.map(s => s.textures), [null, null])
    assert.deepEqual(frames.targets.map(s => s.firstFrameMs), [20, null])
  }
})
