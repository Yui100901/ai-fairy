import { layout } from './sequence'
import { contentBounds } from '../../appearance/atomic'
import { canvasFrame } from '../../appearance/frame'
import type { Art, Head, Picture, Slot } from './kit'

const MB = 1024 * 1024

async function read(file: File) {
  try {
    return await createImageBitmap(file)
  } catch {
    throw Error('无法读取 ' + file.name + '，请使用有效的 PNG 或 WebP。')
  }
}

export async function inspect(file: File): Promise<Picture> {
  if (!/\.(png|webp)$/i.test(file.name) || file.size > 32 * MB) throw Error('请选择 32 MiB 以内的 PNG 或 WebP。')
  const signature = await file.slice(0, 12).arrayBuffer()
  const head = new DataView(signature)
  const valid = signature.byteLength === 12 && (/\.png$/i.test(file.name)
    ? head.getUint32(0) === 0x89504e47 && head.getUint32(4) === 0x0d0a1a0a
    : head.getUint32(0) === 0x52494646 && head.getUint32(8) === 0x57454250)
  if (!valid) throw Error(file.name + ' · 文件头与扩展名不符')
  const image = await read(file)
  const { width, height } = image
  image.close()
  if (Math.max(width, height) > 16384 || width * height > 96 * MB) throw Error(file.name + ' · 图片尺寸或展开容量超限')
  return { file, width, height }
}

function context(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('当前环境无法绘制图片。')
  return ctx
}
async function png(ctx: CanvasRenderingContext2D) {
  const blob = await new Promise<Blob | null>(resolve => ctx.canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw Error('生成 PNG 失败，请缩小图片后重试。')
  return new Uint8Array(await blob.arrayBuffer())
}

function frame(ctx: CanvasRenderingContext2D, art: Art, image: ImageBitmap, index: number, w: number, h: number) {
  const { columns = 1, rows = 1 } = art.grid ?? {}
  const sw = image.width / columns
  const sh = image.height / rows
  ctx.save()
  if (art.mirror) {
    ctx.translate(w, 0)
    ctx.scale(-1, 1)
  }
  ctx.drawImage(image, index % columns * sw, Math.floor(index / columns) * sh, sw, sh, 0, 0, w, h)
  ctx.restore()
}

// Re-encode only visible pixels. Original paths and file metadata never enter
// the download. Mirrors are baked per cell, preserving the authored frame order.
export async function rasterize(art: Art) {
  const image = await read(art.picture.file)
  try {
    const { width: w, height: h, columns, rows, frames, frameCount } = layout(art)
    const ctx = context(w * columns, h * rows)
    for (let i = 0; i < frameCount; i++) {
      ctx.setTransform(1, 0, 0, 1, i % columns * w, Math.floor(i / columns) * h)
      frame(ctx, art, image, frames?.[i] ?? i, w, h)
    }
    return await png(ctx)
  } finally { image.close() }
}

export type DrawFrame = (index: number) => CanvasRenderingContext2D

// The editor and gesture clock use the same source cut and mirror. A whole
// run on one sheet owns one bitmap, including while paused or stepping back.
export function openFrames(canvas: HTMLCanvasElement, art: Art, report: (message: string) => void,
  ready: (draw: DrawFrame) => void) {
  let active = true
  let bitmap: ImageBitmap | undefined
  read(art.picture.file).then(image => {
    if (!active) { image.close(); return }
    bitmap = image
    const { width: w, height: h, frames } = layout(art)
    const scale = 240 / Math.max(w, h)
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('当前环境无法绘制图片。')
    ready(index => {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      frame(ctx, art, image, frames?.[index] ?? index, canvas.width, canvas.height)
      return ctx
    })
  }).catch(error => { if (active) report(error.message) })
  return () => { active = false; bitmap?.close() }
}

export function preview(canvas: HTMLCanvasElement, art: Art, report: (message: string) => void, head?: Head, pause?: number) {
  let timer: number | undefined
  const close = openFrames(canvas, art, report, paint => {
    const { first, last } = layout(art)
    const fps = art.grid?.fps ?? 1
    const mark = pause === undefined ? art.grid?.mark : undefined
    let index = pause ?? mark?.frame ?? first
    const draw = () => {
      const ctx = paint(index)
      const bounds = mark && contentBounds(canvasFrame(canvas, ctx))
      if (head) {
        ctx.strokeStyle = '#2051bd'
        ctx.lineWidth = 2
        ctx.strokeRect(canvas.width * head.x, canvas.height * head.y, canvas.width * head.width, canvas.height * head.height)
      }
      if (mark && !bounds) report('接点帧没有可见内容。')
      for (const point of [mark, mark?.right]) {
        if (!point || !bounds) continue
        ctx.strokeStyle = '#cf401d'
        ctx.lineWidth = 2
        const x = (bounds.x + point.x * bounds.width) * canvas.width
        const y = (bounds.y + point.y * bounds.height) * canvas.height
        ctx.beginPath()
        ctx.moveTo(0, y)
        ctx.lineTo(canvas.width, y)
        ctx.moveTo(x, 0)
        ctx.lineTo(x, canvas.height)
        ctx.stroke()
      }
      index = index < last ? index + 1 : first
    }
    draw()
    if (pause === undefined && !mark && first < last && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      timer = window.setInterval(draw, 1000 / fps)
    }
  })
  return () => { close(); window.clearInterval(timer) }
}

// Original procedural test character. The feet stay on the same baseline
// during compression. A visible leaf distinguishes the two screen edges.
function sprout(ctx: CanvasRenderingContext2D, squash: number, side: number, hanging = false) {
  const oval = (x: number, y: number, w: number, h: number, fill: string) => {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.ellipse(x, y, w, h, 0, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.save()
  ctx.translate(64 + side * 21, 114)
  ctx.scale(1 + squash * .3, 1 - squash)
  const leaf = '#287c65'
  const teal = '#63c59e'
  if (side) ctx.rotate(-side * .28)
  if (!side) {
    oval(-16, -5, 11, 5, leaf)
    oval(16, -5, 11, 5, leaf)
  }
  if (side) oval(26 * side, -31, 27, 16, leaf)
  else oval(0, -29, 28, 26, leaf)
  oval(0, -60, 35, 31, teal)
  oval(-7, -93, 11, 6, leaf)
  oval(9, -98, 8, 9, leaf)
  oval(-side * 6, -57, 28, 22, '#fff4ca')
  for (const dir of [-1, 1]) {
    oval(11 * dir - side * 7, -61, 3, 5, '#263e42')
    oval(17 * dir - side * 5, -53, 5, 2.5, '#ffa688')
    if (!side) oval(27 * dir, hanging ? -83 : -29, 8, 8, teal)
    else if (dir === side) oval(24 * side, -12, 8, 8, teal)
  }
  oval(-side * 7, -52, 3, 2, leaf)
  ctx.restore()
}

export async function exampleImage(key: string) {
  if (key === 'rebound') {
    const ctx = context(384, 128)
    for (const [i, squash] of [.32, -.02, 0].entries()) {
      ctx.setTransform(1, 0, 0, 1, i * 128, 0)
      sprout(ctx, squash, 0)
    }
    return png(ctx)
  }
  const sheet = key === 'land-soft'
  const ctx = context(sheet ? 896 : 128, sheet ? 256 : 128)
  if (sheet) {
    ;[0, .12, .09, .04, .01, 0, 0, .36, .32, .18, .06, -.02, 0, 0].forEach((squash, i) => {
      ctx.setTransform(1, 0, 0, 1, i % 7 * 128, Math.floor(i / 7) * 128)
      sprout(ctx, squash, 0)
    })
  } else {
    sprout(ctx, 0, key.endsWith('-left') ? -1 : key.endsWith('-right') ? 1 : 0)
  }
  return png(ctx)
}

export async function diagram(slot: Slot) {
  const ctx = context(128, 128)
  const edge = slot.group === 'edge'
  const side = slot.side === 'right' ? 1 : -1
  ctx.fillStyle = '#f2faf8'
  ctx.fillRect(0, 0, 128, 128)
  const hanging = slot.key === 'ledge-hang'
  const sitting = slot.key === 'ledge-sit'
  sprout(ctx, slot.key === 'land-hard' ? .36 : sitting ? .24 : slot.key === 'land-soft' ? .12 : 0, edge ? side : 0, hanging)
  ctx.fillStyle = '#cc5533'
  if (edge) {
    ctx.fillRect(side < 0 ? 6 : 120, 0, 2, 128)
    ctx.strokeStyle = '#cc5533'
    ctx.strokeRect(22, 19, 84, 72)
  } else {
    ctx.fillRect(0, hanging ? 31 : sitting ? 107 : slot.group === 'duet' ? 85 : 114, 128, 2)
  }
  return png(ctx)
}
