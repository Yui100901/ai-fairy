// Count both the interval endpoints and any repetition metadata on the wire.
export const maxPhysicalWords = 65_000
export type RowRuns = { rows: number[][]; rowCounts: number[] }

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
