import type { Visual } from '../profiles/model'

// The native window picks the smallest grid that will fit the work area.
// Refit from its actual CSS viewport so rounding, DPI and a compositor's
// size constraints cannot push a member beyond the window.
export function groupLayout(visual: Visual, width = 1024, height = 856) {
  const sizes = [visual.scale, ...(visual.group?.copies ?? [])].map(scale => Math.round(164 * scale))
  const edge = Math.max(...sizes)
  const available = Math.max(1, height - 36)
  if (sizes.length === 1) {
    // Use the actual WebView bounds, which can be smaller than the saved
    // scale on a high-DPI display or while the window is being resized.
    const frame = Math.max(1, Math.min(Math.floor(width), Math.max(160, Math.round(176 * visual.scale))))
    const size = Math.min(edge, frame, Math.floor(available))
    return { width: frame, height: size + 36, members: [{ left: Math.floor((frame - size) / 2), top: 0, size }] }
  }
  let columns = 1
  let cell = 0
  let cost = Infinity
  for (let n = 1; n <= sizes.length; n++) {
    const rows = Math.ceil(sizes.length / n)
    const side = Math.floor(Math.min(edge + 8, width / n, available / rows))
    // Prefer full-size characters, then compact rows in a landscape window.
    const score = n * rows + Math.abs(n - rows * 1.5) / sizes.length
    if (side > cell || (side === cell && score < cost)) {
      columns = n
      cell = side
      cost = score
    }
  }
  cell = Math.max(1, cell)
  const rows = Math.ceil(sizes.length / columns)
  const members = sizes.map((natural, i) => {
    const row = Math.floor(i / columns)
    const length = Math.min(columns, sizes.length - row * columns)
    const size = Math.max(1, Math.round(natural * cell / (edge + 8)))
    const inset = Math.floor((cell - size) / 2)
    return {
      left: Math.floor((columns - length) * cell / 2) + i % columns * cell + inset,
      top: row * cell + inset,
      size,
    }
  })
  return { width: columns * cell, height: rows * cell + 36, members }
}
