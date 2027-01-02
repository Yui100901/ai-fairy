// This module is reachable only through the temporary Vite config. Delay
// delivery to the existing decoder, never substitute or retry media or masks.
import { allowMotion, motion } from './preference'
import { invoke as native } from '@tauri-apps/api/core'
import { getFrame, paintGeneration, observeFrameGeometry } from '../../src/appearance/frame'
import { silhouette, silhouetteChange } from '../../src/pet/hitMap'
import { canvasInverse, memberHit } from '../../src/pet/gesture'

let reads = 0, bytes = 0, delivered = 0, started = 0
let release: (() => void) | undefined
let expired = false

export async function invoke<T>(...args: Parameters<typeof native>): Promise<T> {
  const body = args[1]
  if (args[0] !== 'read_pack_media' || !body || !('audio' in body) || body.audio !== false)
    return native<T>(...args)

  const count = ++reads
  if (count === 1) started = performance.now()
  const data = await native<T>(...args)
  if (count === 1 && data instanceof ArrayBuffer) {
    bytes = data.byteLength
    await new Promise<void>(resolve => {
      const timer = window.setTimeout(() => { expired = true; resolve() }, 10_000)
      release = () => { window.clearTimeout(timer); resolve() }
    })
    release = undefined
  }
  delivered++
  return data
}

// Frame publication and silhouette projection are separate in the app.
// Time these existing events without scheduling a new animation frame.
const selector = '[data-member="0"] canvas'
let phase = '', changed = 0, projected = 0
const timeline: [string, number][] = []
function track(name: string) {
  const clock = performance.now()
  if (timeline.length < 16) timeline.push([name, clock])
  return clock
}
observeFrameGeometry(document.documentElement, () => {
  const canvas = document.querySelector<HTMLCanvasElement>(selector)
  const frame = canvas && getFrame(canvas)
  if (!frame) return
  const next = frame.placeholder ? 'pending' : frame.fallback ? 'still' : 'video'
  if (next !== phase) {
    phase = next
    changed = track(next)
  }
})
document.addEventListener(silhouetteChange, event => {
  if (event.target instanceof HTMLElement && event.target.matches('main.companion'))
    projected = track('projection')
}, true)
function offset(clock: number) { return Math.round((clock - started) * 10) / 10 }

function sample() {
  const state = { motion: motion(), reads, delivered, bytes, expired, held: !!release, hidden: document.hidden,
    elapsed: Math.round(performance.now() - started),
    width: innerWidth, height: innerHeight, dpr: devicePixelRatio }
  const canvas = document.querySelector<HTMLCanvasElement>(selector)
  if (!canvas) return state
  const frame = getFrame(canvas), box = canvas.getBoundingClientRect()
  if (!frame || !box.width || !box.height || !canvas.width || !canvas.height) return state
  const ctx = canvas.getContext('2d')
  if (!ctx) return state
  const inv = canvasInverse(canvas)
  const points = [.25, .5, .75].map(fraction => {
    const u = frame.rect.x + frame.rect.width * fraction
    const v = frame.rect.y + frame.rect.height * .5
    const det = inv ? inv.a * inv.d - inv.b * inv.c : 1
    const h = inv ? .5 + (inv.d * (u - .5) - inv.c * (v - .5)) / det : u
    const k = inv ? .5 + (inv.a * (v - .5) - inv.b * (u - .5)) / det : v
    const x = Math.floor(box.x + box.width * h), y = Math.floor(box.y + box.height * k)
    const rgba = [...ctx.getImageData(Math.floor(u * canvas.width), Math.floor(v * canvas.height), 1, 1).data]
    const hit = memberHit(canvas, x, y, 'qa', 0, 1)?.zone ?? null
    return { x, y, rgba, hit }
  })
  const root = canvas.closest<HTMLElement>('main.companion')
  const rows = root && silhouette(root)
  const projection = rows?.length ? points.map(({ x, y }) =>
    rows[y]?.some((start, i, spans) => i % 2 === 0 && start <= x && x < spans[i + 1]!) ?? false) : null
  const time = { phase, changed: offset(changed), projected: offset(projected),
    timeline: timeline.map(([label, at]) => [label, offset(at)]) }
  const notice = canvas.title.includes('减少动态') ? 'reduced'
    : canvas.title.includes('透明') ? 'alpha' : canvas.title.includes('视频') ? 'video' : 'other'
  return { ...state, ...time, notice, projection, generation: paintGeneration(frame) ?? null, placeholder: !!frame.placeholder,
    fallback: !!frame.fallback, points }
}

Object.assign(window, { qaPoster733: {
  sample,
  animate() {
    if (reads || phase !== 'still') return false
    phase = ''
    timeline.length = 0
    return allowMotion()
  },
  open() {
    if (!release || expired || reads !== 1) return false
    release()
    return true
  },
} })
