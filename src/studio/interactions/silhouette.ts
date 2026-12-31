import { hitThreshold } from '../../appearance/frame'

export type FramePixels = Pick<ImageData, 'width' | 'height' | 'data'>
export interface Bounds { x: number; y: number; width: number; height: number }

// The kit paints at most 240x240. Keep the same cost when the profile editor
// hands us a larger image. Sample the centre of each cell, including padding.
const edge = 240
const unavailable = (warning: string) => ({ warning })

export function silhouette(pixels: FramePixels) {
  const { width, height, data } = pixels
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      width * height * 4 !== data.length) return unavailable('无法读取完整画面，请重新选择图片。')
  const scale = Math.min(1, edge / Math.max(width, height))
  const w = Math.round(width * scale), h = Math.round(height * scale)
  if (Math.min(w, h) < 8) return unavailable('图片过窄，请改为手动标定。')
  const labels = new Int32Array(w * h)
  let total = 0
  for (let y = 0; y < h; y++) {
    const row = Math.floor((y + .5) * height / h) * width
    for (let x = 0; x < w; x++) {
      const column = Math.floor((x + .5) * width / w)
      if (data[(row + column) * 4 + 3]! < hitThreshold) continue
      labels[y * w + x] = -1
      total++
    }
  }
  if (!total) return unavailable('本帧没有可见像素，请选择其他播放帧。')
  if (total > .97 * w * h) return unavailable('缺少透明背景，无法区分主体边界。请裁出角色或手动标定。')

  // Eight-way connected components. Use a bounded queue rather than recursion.
  // A tiny disconnected shadow, star or watermark must not move the origin.
  const queue = new Int32Array(w * h)
  let largest = 0, runnerUp = 0, primary = 0
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== -1) continue
    const id = i + 1
    labels[i] = id
    queue[0] = i
    let count = 1
    for (let offset = 0; offset < count; offset++) {
      const index = queue[offset]!
      const x = index % w, y = Math.floor(index / w)
      for (let v = Math.max(y - 1, 0); v <= Math.min(y + 1, h - 1); v++) {
        for (let u = Math.max(x - 1, 0); u <= Math.min(x + 1, w - 1); u++) {
          const next = v * w + u
          if (labels[next] !== -1) continue
          labels[next] = id
          queue[count++] = next
        }
      }
    }
    if (count > largest) {
      runnerUp = largest
      largest = count
      primary = id
    } else runnerUp = Math.max(runnerUp, count)
  }
  if (runnerUp >= largest * .22 || largest < total * .68)
    return unavailable('有多个分离主体，可能是多人或分层素材。请只保留一只角色，或手动标定。')

  // Internal bounds are half-open pixel boxes. Normalize only at the boundary.
  const ink = (x: number, y: number) => labels[y * w + x] === primary
  function crop(left: number, top: number, right: number, bottom: number) {
    let x = right, y = bottom, lastX = -1, lastY = -1, count = 0
    for (let v = top; v < bottom; v++) {
      for (let u = left; u < right; u++) {
        if (!ink(u, v)) continue
        count++
        x = Math.min(x, u)
        y = Math.min(y, v)
        lastX = Math.max(lastX, u)
        lastY = Math.max(lastY, v)
      }
    }
    return { x, y, width: lastX + 1 - x, height: lastY + 1 - y, count }
  }
  const box = crop(0, 0, w, h)
  if (box.width < 10 || box.height < 16 || box.count < 80)
    return unavailable('有效轮廓太小，请放大原画或改为手动标定。')
  const span = (u: number) => box.x + Math.round(u * box.width)
  const level = (v: number) => box.y + Math.round(v * box.height)
  const right = span(1), bottom = level(1)
  let reflected = 0
  const widths: number[] = []
  for (let y = box.y; y < bottom; y++) {
    let row = 0
    for (let x = box.x; x < right; x++) {
      if (!ink(x, y)) continue
      row++
      if (ink(right - 1 - (x - box.x), y)) reflected++
    }
    widths.push(row)
  }
  function normalized(left: number, top: number, right: number, bottom: number) {
    const b = crop(left, top, right, bottom)
    if (b.width < 2 || b.height < 2 || b.count < Math.max(5, b.width * b.height * .14)) return
    return { x: b.x / w, y: b.y / h, width: b.width / w, height: b.height / h }
  }
  return { box, span, level, right, bottom, widths, ink, normalized, symmetry: reflected / box.count }
}

export type Silhouette = Exclude<ReturnType<typeof silhouette>, { warning: string }>
