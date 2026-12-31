// Node only. Synthetic float samples, simulated devices, FIFO structured clones.
// Run from repository root with fac1559 in the local commit history.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import ts from 'typescript'

const now = () => performance.now()
const request = { requestId: 'synthetic' }
const last = 960000
const audio = Float32Array.from({ length: last }, (_, i) => (i % 129 - 64) / 63)

function build(ref) {
  const read = path => ref
    ? execFileSync('git', ['show', ref + ':' + path], { encoding: 'utf8' })
    : readFileSync(path, 'utf8')
  const worklet = new Function('AudioWorkletProcessor', 'registerProcessor', read('src/voice/capture.js'))
  const { outputText } = ts.transpileModule(read('src/voice/api.ts'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  })
  const api = new Function('exports', 'require', 'navigator', 'window', 'AudioContext', 'AudioWorkletNode', outputText)
  return { worklet, api }
}

async function measure({ worklet, api }, count) {
  const results = { blocks: 0, bytes: 0, controls: 0, recycleBytes: 0, maxQueuedBytes: 0, commands: 0 }
  const times = { total: 0, process: 0, processMax: 0, pageMax: 0, stop: 0, finishToInvoke: 0 }
  const queue = []
  let bytes = 0
  let processor
  let release
  let pcm
  let closed = 0
  let stopped = 0
  const track = Object.assign(new EventTarget(), {
    readyState: 'live', stop() { stopped++; times.stop = now() - release },
  })
  const tracks = () => [track]
  const device = { mediaDevices: { getUserMedia: async () => ({ getTracks: tracks, getAudioTracks: tracks }) } }
  class AudioContext {
    sampleRate = 16000
    audioWorklet = { addModule() {} }
    resume() {}
    createMediaStreamSource() { return { connect() {} } }
    async close() { closed++ }
  }
  function post(data, transfer, page) {
    const length = data.byteLength ?? data.pcm?.byteLength ?? 0
    if (page && length) {
      results.blocks++
      results.bytes += length
    } else {
      results.controls++
      results.recycleBytes += length
    }
    bytes += length
    results.maxQueuedBytes = Math.max(results.maxQueuedBytes, bytes)
    queue.push({ page, data: structuredClone(data, { transfer }), length })
  }
  const port = { postMessage: (data, transfer) => post(data, transfer, false), close() {} }
  class AudioWorkletNode {
    constructor(_, __, options) {
      const base = class { port = { postMessage: (data, transfer) => post(data, transfer, true) } }
      worklet(base, (_, Capture) => { processor = new Capture(options) })
    }
    port = port
    disconnect() {}
  }
  function pump() {
    while (queue.length) {
      const { page, data, length } = queue.shift()
      bytes -= length
      const before = now()
      if (page) {
        port.onmessage({ data })
        if (release && data.kind === 'done') times.ack = now() - release
        times.pageMax = Math.max(times.pageMax, now() - before)
      } else processor.port.onmessage?.({ data })
    }
  }
  const exports = {}
  const mocks = {
    listen: async () => () => {}, isTauri: () => true,
    async invoke(name, data) {
      results.commands++
      if (name === 'transcribe_voice') {
        times.finishToInvoke = now() - release
        pcm = data
      }
    },
  }
  api(exports, () => mocks, device, { AudioContext, AudioWorkletNode, setTimeout, clearTimeout },
    AudioContext, AudioWorkletNode)
  const active = await exports.voiceApi.start(request, new AbortController().signal, why => assert.equal(why, 'limit'))
  const begin = now()
  for (let i = 0; i < count; i += 128) {
    const inputs = [[audio.slice(i, Math.min(i + 128, count))]]
    const t = now()
    processor.process(inputs)
    const dt = now() - t
    times.process += dt
    times.processMax = Math.max(dt, times.processMax)
    pump()
  }
  release = now()
  const pending = active.finish()
  pump()
  await pending
  times.total = now() - begin
  assert.equal(pcm.byteLength, count * 2)
  assert.equal(pcm.some(Boolean), false)
  assert.deepEqual([queue.length, bytes, closed, stopped, results.commands], [0, 0, 1, 1, 3])
  return { results, times }
}

function distribution(values) {
  values.sort((a, b) => a - b)
  return [0.5, 0.95, 1].map(p => +values[Math.ceil(p * values.length) - 1].toFixed(5))
}

console.log(process.version, process.platform, process.arch, 'times in ms [p50, p95, max]')
const sources = [build('fac1559'), build()]
for (const count of [last, last - 1]) {
  const series = [[], []]
  for (let i = -3; i < 30; i++) {
    for (const [j, source] of sources.entries()) {
      const run = await measure(source, count)
      if (i >= 0) series[j].push(run)
    }
  }
  for (const [j, runs] of series.entries()) {
    const { results, times } = runs[0]
    assert.equal(results.blocks, j === 0 ? 7500 : 938)
    assert.equal(results.bytes, (j === 0 ? 4 : 2) * count)
    console.log(j === 0 ? 'fac1559' : 'candidate', count, results, Object.fromEntries(
      Object.keys(times).map(key => [key, distribution(runs.map(r => r.times[key]))])))
  }
}
