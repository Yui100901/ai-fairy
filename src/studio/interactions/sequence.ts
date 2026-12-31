import type { Art, Grid } from './kit'

// Source cuts use source frame numbers. Once poses are expanded the output
// starts at frame zero. Contacts and hit ranges use that playback clock.
export function order(g: Grid) {
  const text = g.sequence?.trim()
  if (!text) return
  if (text.length > 4096) throw Error('编排过长')
  const frames: number[] = []
  for (const field of text.split(/[\s,，]+/)) {
    const match = /^(\d+)(?:[x*×](\d+))?$/.exec(field)
    if (!match) throw Error('按「原画编号×停留帧数」填写，用空格分开')
    const frame = Number(match[1]), hold = Number(match[2] ?? 1)
    if (frame < g.first || frame > g.last) throw Error('原画编号超出所选帧段')
    if (hold < 1 || frames.length + hold > 4096) throw Error('播放总长须为 1–4096 帧')
    for (let n = 0; n < hold; n++) frames.push(frame)
  }
  return frames
}

export function layout({ grid, picture }: Art) {
  const width = picture.width / (grid?.columns ?? 1)
  const height = picture.height / (grid?.rows ?? 1)
  const frames = grid && order(grid)
  let columns = grid?.columns ?? 1, rows = grid?.rows ?? 1
  if (frames) {
    // Like the native exporter, minimize allocated cells including padding.
    // For ties keep the workshop's existing widest-first strip convention.
    let cells = Infinity
    for (let cols = Math.min(frames.length, Math.floor(16384 / width)); cols > 0; cols--) {
      const needed = Math.ceil(frames.length / cols)
      if (needed * height > 16384) break
      if (cols * needed >= cells) continue
      columns = cols
      rows = needed
      cells = columns * rows
      if (cells === frames.length) break
    }
    if (!Number.isFinite(cells) || width * height * cells > 96 * 1024 * 1024)
      throw Error('编排后的图集超过 16384 像素边长或 96 Mi 像素，请减少停留或缩小原图')
  }
  const first = frames ? 0 : grid?.first ?? 0
  const last = frames ? frames.length - 1 : grid?.last ?? 0
  return { width, height, columns, rows, first, last, frames,
    frameCount: frames?.length ?? columns * rows,
    bytes: columns * rows * width * height * 4,
    originals: frames ? new Set(frames).size : last - first + 1,
    ms: grid ? Math.round((last - first + 1) * 1000 / grid.fps) : 0 }
}
