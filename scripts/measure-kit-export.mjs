// node --expose-gc scripts/measure-kit-export.mjs
// Isolate page work. ACKs are synthetic event-loop turns, not disk timings.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import ts from 'typescript'

function compile(source) {
  const exports = {}
  const code = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText
  new Function('exports', 'require', code)(exports, () => ({}))
  return exports
}

const root = 'src/studio/interactions/'
const { archive } = compile(execFileSync('git', ['show', 'fac1559:' + root + 'archive.ts'], { encoding: 'utf8' }))
const { transfer, block, header } = compile(readFileSync(root + 'wire.ts', 'utf8'))
const id = 'a'.repeat(32)
const median = numbers => Number(numbers.sort((a,b) => a-b)[Math.floor(numbers.length / 2)].toFixed(3))
const used = () => process.memoryUsage().arrayBuffers

async function legacy(files, size) {
  const startBuffers = used()
  const start = performance.now()
  const zip = archive(files)
  const longest = performance.now() - start
  const bytes = new Uint8Array(await zip.arrayBuffer())
  const total = performance.now() - start
  assert.equal(bytes.length, size + 116)
  return { longest, total, wire: bytes.length, maxPacket: bytes.length, buffers: used() - startBuffers }
}

async function current(files, size) {
  const startBuffers = used()
  const start = performance.now()
  let resumed = start, longest = 0, wire = 0, maxPacket = 0, buffers = 0, live = 0
  await transfer(files, ['image.png'], id, async packet => {
    longest = Math.max(longest, performance.now() - resumed)
    assert.equal(++live, 1)
    assert.ok(packet.byteLength <= block + header)
    const view = new DataView(packet)
    assert.equal(view.getUint32(44, true), size)
    assert.equal(view.getUint8(header), 97)
    wire += packet.byteLength
    maxPacket = Math.max(maxPacket, packet.byteLength)
    buffers = Math.max(buffers, used() - startBuffers)
    await setImmediate()
    live--
    resumed = performance.now()
  }, new AbortController().signal)
  assert.equal(wire, size + Math.ceil(size / block) * header)
  return { longest, total: performance.now() - start, wire, maxPacket, buffers }
}

async function cancel(files, mode) {
  // Queue cancellation before the first turn. The legacy synchronous call
  // cannot observe it. For streaming, one acknowledgement may be outstanding.
  const controller = new AbortController()
  const start = performance.now()
  const event = setImmediate().then(() => controller.abort())
  if (mode === legacy) archive(files)
  else {
    let sent = 0
    await assert.rejects(transfer(files, ['image.png'], id, async () => {
      sent++
      await setImmediate()
    }, controller.signal), { name: 'AbortError' })
    assert.equal(sent, 1)
  }
  await event
  return performance.now() - start
}

console.log(process.version, ts.version)
for (const mib of [1, 8, 32]) {
  const size = mib * 1024 ** 2
  const files = new Map([['image.png', new Uint8Array(size).fill(97)]])
  for (const mode of [legacy, current]) {
    const samples = []
    const runs = mib === 32 ? 7 : 15
    for (let i = -3; i < runs; i++) {
      global.gc()
      const sample = await mode(files, size)
      if (i >= 0) samples.push(sample)
    }
    const delays = []
    for (let i = 0; i < 3; i++) {
      global.gc()
      delays.push(await cancel(files, mode))
    }
    const report = Object.fromEntries(Object.keys(samples[0]).map(key => [key, median(samples.map(s => s[key]))]))
    console.log(mib, mode.name, JSON.stringify({ ...report, cancel: median(delays) }))
  }
}
