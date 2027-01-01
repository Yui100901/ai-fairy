import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'

test('part input checks only visible pixels and does not cast rays for idle masks', () => {
  const report = JSON.parse(execFileSync(process.execPath, ['--expose-gc', 'scripts/measure-part-input.mjs'],
    { encoding: 'utf8' }))
  assert.deepEqual(report.runs.map(run => [run.kind, run.input]), [
    ['2d', false], ['2d', true], ['3d', false], ['3d', true],
  ])
  const { frames, batches } = report
  assert.deepEqual([report.edge, report.warmup, frames, batches], [128, 20, 120, 8])
  for (const { kind, input, count, frameMs, inputMs, cpuMs, peakDeltaBytes } of report.runs) {
    const n = input ? frames * batches : 0
    assert.deepEqual(count, {
      readbacks: frames, singles: 0, queries: 3 * n,
      ear: n, body: n, misses: n, covered: n,
      hotspots: kind === '2d' ? 2 * n : 0,
      rays: kind === '3d' ? 2 * n : 0,
    })
    // Absolute timings and process resources vary by runner.
    if (!input) assert.equal(inputMs, null)
    for (const { p50, p95, max } of input ? [frameMs, inputMs] : [frameMs]) {
      assert.ok([p50, p95, max].every(Number.isFinite) && 0 <= p50 && p50 <= p95 && p95 <= max)
    }
    for (const value of [cpuMs, peakDeltaBytes.rss, peakDeltaBytes.heapUsed, peakDeltaBytes.arrayBuffers]) {
      assert.ok(Number.isFinite(value) && value >= 0)
    }
  }
})
