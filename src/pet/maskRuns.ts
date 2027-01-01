// Charge encoded values and the metadata required for their representation.
export const maxEndpoints = 1_048_576
export const maxPhysicalWords = 65_000
export type RowRuns = { rows: number[][]; rowCounts: number[]; columnHeight?: never; bitmapWidth?: never }

export function sameRow(a: number[], b: number[]) {
  return a === b || a.length === b.length && a.every((x, i) => x === b[i])
}

// Only used for an oversized 2x projection. Keep references to immutable rows,
// including empty ones. Never merge across a gap or split a frame across IPCs.
export function packRows(full: number[][]): RowRuns | undefined {
  const rows: number[][] = [], rowCounts: number[] = []
  let words = 0
  for (const row of full) {
    const last = rows.at(-1)
    if (last && sameRow(last, row)) {
      const index = rowCounts.length - 1
      rowCounts[index] = rowCounts[index]! + 1
    } else {
      words += row.length + 1
      if (words > maxPhysicalWords) return
      rows.push(row)
      rowCounts.push(1)
    }
  }
  return { rows, rowCounts }
}

export type ColumnMask = { rows: number[][]; columnHeight: number; rowCounts?: never; bitmapWidth?: never }
export type BitmapMask = { rows: number[][]; bitmapWidth: number; rowCounts?: never; columnHeight?: never }
export type PackedMask = RowRuns | ColumnMask | BitmapMask

// Only after both physical rows and identical-row runs exceed the wire limit.
// Along an edge between two rows, each x where coverage changes needs exactly
// one y endpoint in that column. Scan sorted boundaries, never a pixel grid.
export function packColumns(full: number[][], width: number): ColumnMask | undefined {
  const height = full.length
  if (!width || !height || width % 2 || height % 2 || width > 16_384 || height > 16_384 ||
    width * height > maxEndpoints) return
  const rows = Array.from({ length: width }, (): number[] => [])
  let remaining = maxPhysicalWords - width - 1 // include empty columns and the height
  let previous: number[] = []
  for (let y = 0; y <= height; y++) {
    const current = full[y] ?? [] // close any spans reaching the last row
    let i = 0, j = 0, start = -1
    while (i < previous.length || j < current.length) {
      const a = previous[i] ?? Infinity, b = current[j] ?? Infinity
      // Equal boundaries change both rows together. The remaining endpoints
      // pair up as the spans where exactly one of the rows is covered.
      if (a === b) { i++; j++; continue }
      const edge = a < b ? previous[i++]! : current[j++]!
      if (start < 0) { start = edge; continue }
      remaining -= edge - start
      if (remaining < 0) return
      for (let x = start; x < edge; x++) rows[x]!.push(y)
      start = -1
    }
    previous = current
  }
  return { rows, columnHeight: height }
}

// Last lossless option for dense 2x masks. Charge all row vectors, the width
// and even the final partial word. Cap the decoded mask at 65,000 rectangles.
export function packBitmap(full: number[][], width: number, endpoints: number): BitmapMask | undefined {
  const height = full.length, stride = Math.ceil(width / 16)
  if (width <= 0 || !height || width % 2 || height % 2 || width > 16_384 || height > 16_384 ||
    endpoints <= maxPhysicalWords || endpoints > maxPhysicalWords * 2 ||
    (stride + 1) * height + 1 > maxPhysicalWords) return
  // The leftmost pixel is the low bit. Work directly from each interval,
  // setting up to 16 adjacent pixels at a time. All padding stays transparent.
  const rows = full.map(spans => {
    const words = new Array<number>(stride).fill(0)
    for (let i = 0; i < spans.length; i += 2) {
      const end = spans[i + 1]!
      for (let x = spans[i]!; x < end;) {
        const index = x >> 4, next = Math.min(end, (index + 1) * 16)
        words[index] = words[index]! | (((1 << (next - x)) - 1) << (x % 16))
        x = next
      }
    }
    return words
  })
  return { rows, bitmapWidth: width }
}
