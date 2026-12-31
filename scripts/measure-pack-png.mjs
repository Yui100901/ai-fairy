// node --expose-gc scripts/measure-pack-png.mjs
// Synthetic transport, real page parser and strip player. No WebView or GPU.
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import ts from 'typescript'

function client(module, dependencies) {
  const source = readFileSync('src/appearance/' + module + '.ts', 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText
  const exports = {}
  new Function('exports', 'require', code)(exports, name => dependencies[name])
  return exports
}

const MiB = 1024 * 1024
const packets = [1, 4].map((size, index) => {
  const raw = Buffer.alloc(size * MiB, 97)
  raw.set([137, 80, 78, 71, 13, 10, 26, 10])
  const bytes = Buffer.alloc(raw.length + 12)
  bytes.write('AFSP')
  bytes.writeUInt16LE(1, 4)
  bytes.writeUInt16LE(6 - index, 6)
  bytes.writeUInt32LE(raw.length, 8)
  bytes.set(raw, 12)
  return { bytes, base64: raw.toString('base64') }
})

// Old client conversion from pack.ts. Precompute both response forms.
function legacy(data) {
  const text = atob(data)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

let count, wire, copies, live, peak, maxBuffers, startBuffers
function received(bytes) { count++; wire += bytes }
const png = client('png', { '@tauri-apps/api/core': {
  async invoke(command, { index }) {
    assert.equal(command, 'read_pack_strip')
    const packet = packets[index].bytes
    received(packet.length)
    return packet
  },
} })
const median = times => Number(times.sort((a, b) => a - b)[Math.floor(times.length / 2)].toFixed(3))
console.log('Node', process.version, 'TS', ts.version)
for (const [index, { base64, bytes }] of packets.entries()) {
  for (const mode of ['old', 'binary']) {
    const ms = []
    for (let i = -3; i < 15; i++) {
      const start = performance.now()
      const payload = mode === 'old' ? legacy(base64) : png.pngBytes(bytes, 6 - index)
      const elapsed = performance.now() - start
      assert.equal(payload.length, bytes.length - 12)
      if (i >= 0) ms.push(elapsed)
    }
    console.log(mode, bytes.length - 12, 'median-ms', median(ms))
  }
}

globalThis.createImageBitmap = async blob => {
  assert.equal(blob.type, 'image/png')
  peak = Math.max(peak, ++live)
  maxBuffers = Math.max(maxBuffers, process.memoryUsage().arrayBuffers - startBuffers)
  return { close() { live-- } }
}
async function baseline(_, __, ___, current, { index }) {
  const { base64 } = packets[index]
  received(base64.length)
  await Promise.resolve()
  if (!current()) return
  const data = legacy(base64)
  copies += data.length
  return createImageBitmap(new Blob([data], { type: 'image/png' }))
}

async function simulate(mode, originals, clones) {
  const { playStrips } = client('strips', { './png': mode === 'old' ? { readPng: baseline } : png })
  const queue = new Set()
  globalThis.window = {
    setTimeout(fn) { queue.add(fn); return fn },
    clearTimeout(fn) { queue.delete(fn) },
  }
  const asset = { assetId: 1, frameCount: 11, perStrip: 6, fps: 12 }
  count = wire = copies = live = peak = maxBuffers = 0
  global.gc()
  startBuffers = process.memoryUsage().arrayBuffers
  let first, paints = 0, longest = 0
  const start = performance.now()
  const stop = Array.from({ length: originals }, (_, i) =>
    playStrips('synthetic-' + i, asset, () => {
      first ??= performance.now() - start
      paints += 1 + clones // replicas consume the source canvas
    }, () => assert.fail('invalid playback')))
  async function drain(t0) {
    await new Promise(resolve => setImmediate(resolve))
    longest = Math.max(longest, performance.now() - t0)
  }
  await drain(start)
  const cold = count
  for (let t = 0; t < 21; t++) {
    const t0 = performance.now()
    const tasks = [...queue]
    queue.clear()
    for (const tick of tasks) void tick()
    await drain(t0)
  }
  const reuse = count - cold
  for (const release of stop) release()
  await drain(performance.now())
  assert.equal(paints, 22 * originals * (1 + clones))
  assert.equal(cold, 2 * originals)
  assert.equal(reuse, 0)
  assert.equal(peak, 2 * originals)
  assert.equal(live, 0)
  assert.equal(queue.size, 0)
  return { cold, reuse, wire, copies, first, longest, maxBuffers, peak, live }
}
for (const [originals, clones] of [[1, 0], [3, 0], [1, 2]]) {
  for (const mode of ['old', 'binary']) {
    const runs = []
    for (let i = -1; i < 5; i++) {
      const run = await simulate(mode, originals, clones)
      if (i >= 0) runs.push(run)
    }
    const stats = Object.fromEntries(Object.keys(runs[0]).map(key => [key, median(runs.map(r => r[key]))]))
    console.log(mode, { originals, clones, ...stats })
  }
}
