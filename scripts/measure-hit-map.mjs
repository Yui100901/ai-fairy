// node --expose-gc scripts/measure-hit-map.mjs
// Vite SSR, the real projection modules and a deterministic synthetic
// readback. No DOM layout, GPU, native bridge, assets or attached devices.
import { execFileSync } from 'node:child_process'
import { relative } from 'node:path'
import { createServer } from 'vite'
import assert from 'node:assert/strict'

const ref = 'b11beb94da357feee9469c097c148dbad0eab862'
const files = new Set(['src/pet/hitMap.ts', 'src/appearance/frame.ts', 'src/appearance/atomic.ts',
  'src/pet/gesture.ts', 'src/pet/peekGeometry.ts'])
const count = 30
const edge = 128
const bytes = new Uint8ClampedArray(edge * edge * 4).fill(255)
const stats = samples => {
  samples.sort((a, b) => a - b)
  return [0.5, 0.95, 1].map(q => +samples[Math.ceil(samples.length * q) - 1].toFixed(4))
}

async function measure(baseline) {
  const server = await createServer({
    configFile: false, optimizeDeps: { noDiscovery: true }, appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null },
    plugins: baseline ? [{
      name: 'same-host-baseline', enforce: 'pre',
      load(id) {
        const path = relative(process.cwd(), id).replaceAll('\\', '/')
        if (files.has(path)) return execFileSync('git', ['show', ref + ':' + path], { encoding: 'utf8' })
      },
    }] : [],
  })
  try {
    const { setFrame } = await server.ssrLoadModule('/src/appearance/frame.ts')
    const { readMask } = await server.ssrLoadModule('/src/pet/hitMap.ts')
    const batches = [], longest = [], initial = []
    let peakHeap = 0, peakBuffers = 0, summary
    for (let n = -5; n < count; n++) {
      let reads = 0, singles = 0
      const frame = {
        rect: { x: 0, y: 0, width: 1, height: 1 }, aspect: 1, regions: [],
        alphaAt() { singles++; return 255 },
        mask() { reads++; return { width: edge, height: edge, data: bytes.slice() } },
      }
      const canvases = [0, 1, 2].map(i => {
        const canvas = Object.assign(new EventTarget(), {
          width: edge, height: edge, dataset: {},
          getBoundingClientRect: () => ({ left: edge * i, top: 0, width: edge, height: edge }),
        })
        setFrame(canvas, frame, false, i > 0)
        return canvas
      })
      const root = { clientWidth: 3 * edge, clientHeight: edge, querySelectorAll: () => canvases }
      const meter = { hits: 0, projections: 0, scanned: 0 }
      global.gc?.()
      const start = process.memoryUsage()
      let total = 0, worst = 0, first = 0
      for (let run = 0; run < 10; run++) {
        const t = performance.now()
        const rows = readMask(root, meter)
        const elapsed = performance.now() - t
        total += elapsed
        if (!run) first = elapsed
        worst = Math.max(worst, elapsed)
        assert.equal(rows.length, edge)
        assert(rows.every(row => row.length === 2 && row[0] === 0 && row[1] === 3 * edge))
        if (n >= 0) {
          const current = process.memoryUsage()
          peakHeap = Math.max(peakHeap, current.heapUsed - start.heapUsed)
          peakBuffers = Math.max(peakBuffers, current.arrayBuffers - start.arrayBuffers)
        }
      }
      assert.equal(reads, baseline ? 10 : 1)
      if (n >= 0) {
        initial.push(first)
        batches.push(total)
        longest.push(worst)
        summary = { reads, singles, ...meter }
      }
      canvases.forEach((canvas, i) => setFrame(canvas, null, false, i > 0))
    }
    console.log(JSON.stringify({ baseline, count, initial: stats(initial), batches: stats(batches),
      longest: stats(longest), peakHeap, peakBuffers, ...summary }))
  } finally { await server.close() }
}
await measure(true)
await measure(false)
