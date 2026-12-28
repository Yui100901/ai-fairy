// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { withSamplePack } from './support/pack-fixtures'

function readSample(dir: string) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  return { manifest, png: readFileSync(join(dir, manifest.file)) }
}

describe('F04 temporary animation samples', () => {
  it('creates two distinct, independently compressed frames and removes them afterwards', async () => {
    const path = await withSamplePack('valid', dir => {
      const { manifest, png } = readSample(dir)
      expect(manifest).toMatchObject({ frames: [0, 1], idle: 0 })
      expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      const names: string[] = []
      const frames: Buffer[] = []
      const sequences: number[] = []
      for (let start = 8; start < png.length;) {
        const end = start + 8 + png.readUInt32BE(start)
        const name = png.toString('ascii', start + 4, start + 8)
        const data = png.subarray(start + 8, end)
        names.push(name)
        expect(crc32(png.subarray(start + 4, end))).toBe(png.readUInt32BE(end))
        if (name === 'IHDR') expect([data.readUInt32BE(0), data.readUInt32BE(4)]).toEqual([2, 1])
        if (name === 'acTL') expect(data.readUInt32BE(0)).toBe(2)
        if (name === 'fcTL' || name === 'fdAT') sequences.push(data.readUInt32BE(0))
        if (name === 'IDAT') frames.push(inflateSync(data))
        if (name === 'fdAT') frames.push(inflateSync(data.subarray(4)))
        start = end + 4
      }
      expect(names).toEqual(['IHDR', 'acTL', 'fcTL', 'IDAT', 'fcTL', 'fdAT', 'IEND'])
      expect(sequences).toEqual([0, 1, 2])
      expect(frames.map(row => [row[4], row[8]])).toEqual([[255, 0], [0, 255]])
      return dir
    })
    expect(existsSync(path)).toBe(false)
  })

  it('changes only the intended condition for each malformed sample', async () => {
    const original = await withSamplePack('valid', readSample)
    const corrupt = await withSamplePack('corrupt-header', readSample)
    expect(corrupt.manifest).toEqual(original.manifest)
    expect(corrupt.png[0]).not.toBe(original.png[0])
    expect(corrupt.png.subarray(1)).toEqual(original.png.subarray(1))
    const outside = await withSamplePack('out-of-bounds', readSample)
    expect(outside.png).toEqual(original.png)
    expect(outside.manifest).toEqual({ ...original.manifest, frames: [0, 2] })
    const missing = await withSamplePack('missing-idle', readSample)
    expect(missing.png).toEqual(original.png)
    expect(missing.manifest).not.toHaveProperty('idle')
  })

  it('removes the temporary directory if an asynchronous consumer fails', async () => {
    let path = ''
    await expect(withSamplePack('valid', async dir => {
      path = dir
      await Promise.resolve()
      expect(existsSync(dir)).toBe(true)
      throw new Error('simulated import failure')
    })).rejects.toThrow('simulated import failure')
    expect(existsSync(path)).toBe(false)
  })
})
