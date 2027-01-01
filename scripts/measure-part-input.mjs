// node --expose-gc scripts/measure-part-input.mjs
// Replay published frames and local input. No browser, WebGL or native calls.
import assert from 'node:assert/strict'
import { createServer, version } from 'vite'
import { Group, Mesh, MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Raycaster, REVISION } from 'three'

const edge = 128
const warmup = 20
const frames = 120
const batches = 8
const action = 'core:idle'
const ear = { id: 'ear', base: 'head', accepts: ['touch'], priority: 1 }
const spots = [
  { ...ear, action, shape: 'rect', x: .125, y: .125, width: .75, height: .75 },
  { ...ear, id: 'cover', base: 'body', priority: 2, action, shape: 'rect', x: .40625, y: .125, width: .1875, height: .75 },
]
const map = { zones: { ear: 'ear-left' }, spatial: [{ ...ear, partId: 'ear-left', target: 'node:Ear' }] }

// At x=64 the unbound front mesh occludes the ear. It must still be
// clickable as a body pixel. Both fixtures have the same alpha silhouette.
function model(spatialScene) {
  const scene = new Group()
  const camera = new OrthographicCamera(-1, 1, 1, -1, .01, 100)
  camera.position.z = 10
  for (const [name, width, columns, z] of [['Ear', 1.5, 12, 0], ['Cover', .375, 3, .5]]) {
    const mesh = new Mesh(new PlaneGeometry(width, 1.5, columns, 12), new MeshBasicMaterial())
    mesh.name = name
    mesh.position.z = z
    scene.add(mesh)
  }
  return spatialScene({ scene }, camera, () => false)
}

function distribution(samples) {
  samples.sort((a, b) => a - b)
  const at = q => +samples[Math.ceil(samples.length * q) - 1].toFixed(5)
  return { p50: at(.5), p95: at(.95), max: at(1) }
}

const rgba = new Uint8ClampedArray(edge * edge * 4)
for (let y = 16; y < 112; y++) {
  for (let x = 16; x < 112; x++) rgba[4 * (edge * y + x) + 3] = 255
}

const server = await createServer({
  configFile: false, optimizeDeps: { noDiscovery: true }, appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null },
})
try {
  const { canvasFrame, setFrame } = await server.ssrLoadModule('/src/appearance/frame.ts')
  const { hotspotAt } = await server.ssrLoadModule('/src/appearance/hotspots.ts')
  const { spatialScene } = await server.ssrLoadModule('/src/appearance/three/spatial.ts')
  const { memberHit } = await server.ssrLoadModule('/src/pet/gesture.ts')
  const { readMask } = await server.ssrLoadModule('/src/pet/hitMap.ts')

  function measure(kind, input) {
    const canvas = Object.assign(new EventTarget(), {
      width: edge, height: edge, dataset: {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: edge, height: edge }),
    })
    const root = { clientWidth: edge, clientHeight: edge, querySelectorAll: () => [canvas] }
    const count = { readbacks: 0, singles: 0, hotspots: 0, rays: 0, covered: 0, queries: 0, ear: 0, body: 0, misses: 0 }
    const frame = canvasFrame(canvas, {
      getImageData(x, y, width, height) {
        if (width === edge && height === edge) {
          count.readbacks++
          return { width, height, data: rgba.slice() }
        }
        count.singles++
        const start = (y * edge + x) * 4
        return { width, height, data: rgba.slice(start, start + 4) }
      },
    }, 1, [{ id: 'body', x: 0, y: 0, width: 1, height: 1 }])
    if (kind === '3d') {
      const scene = model(spatialScene)
      frame.spatial = { pick(...args) {
        const hit = scene.pick(...args)
        if (hit?.target === 'node:Cover') count.covered++
        return hit
      } }
    } else {
      frame.hotspotAt = (u, v) => {
        count.hotspots++
        const hit = hotspotAt(spots, u, v, action, 0)
        if (hit?.id === 'cover') count.covered++
        return hit
      }
    }

    const elapsed = [], inputTime = []
    function step(record) {
      const start = performance.now()
      setFrame(canvas, frame)
      const rows = readMask(root)
      const published = performance.now()
      if (input) {
        for (let i = 0; i < batches; i++) {
          for (const x of [32, 64, 120]) {
            count.queries++
            const hit = memberHit(canvas, x, 64, 'sample', 0, 1, map, action)
            if (x === 120 && !hit) count.misses++
            else if (x === 32 && hit?.partId === 'ear-left' && hit.zone === 'head') count.ear++
            else if (x === 64 && hit?.zone === 'body' && !hit.partId) count.body++
            else throw Error('Unexpected ' + kind + ' hit at x=' + x)
          }
        }
      }
      const end = performance.now()
      assert.deepEqual(rows[64], [16, 112])
      if (record) {
        elapsed.push(end - start)
        if (input) inputTime.push(end - published)
      }
    }

    // Count rays at the camera, independently of the expected hit count.
    const cast = Raycaster.prototype.setFromCamera
    Raycaster.prototype.setFromCamera = function (...args) {
      count.rays++
      return cast.apply(this, args)
    }
    try {
      for (let i = 0; i < warmup; i++) step(false)
      for (const key of Object.keys(count)) count[key] = 0
      global.gc?.()
      const before = process.memoryUsage()
      const peakDeltaBytes = { rss: 0, heapUsed: 0, arrayBuffers: 0 }
      const start = process.cpuUsage()
      for (let i = 0; i < frames; i++) {
        step(true)
        const sample = process.memoryUsage()
        for (const key of Object.keys(peakDeltaBytes)) peakDeltaBytes[key] = Math.max(peakDeltaBytes[key], sample[key] - before[key])
      }
      const cpu = process.cpuUsage(start)
      return {
        kind, input, count, frameMs: distribution(elapsed), inputMs: input ? distribution(inputTime) : null,
        cpuMs: (cpu.user + cpu.system) / 1000, peakDeltaBytes,
      }
    } finally {
      Raycaster.prototype.setFromCamera = cast
      setFrame(canvas, null)
    }
  }

  console.log(JSON.stringify({
    platform: process.platform, arch: process.arch, node: process.version, vite: version, three: REVISION,
    gc: !!global.gc, edge, warmup, frames, batches,
    runs: ['2d', '3d'].flatMap(kind => [measure(kind, false), measure(kind, true)]),
  }))
} finally { await server.close() }
