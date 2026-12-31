import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'

type Variant = 'valid' | 'corrupt-header' | 'out-of-bounds' | 'missing-idle'

export function words(...values: number[]) {
  const bytes = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => bytes.writeUInt32BE(value, index * 4))
  return bytes
}

export function chunk(name: string, payload = Buffer.alloc(0)) {
  const body = Buffer.concat([Buffer.from(name, 'ascii'), payload])
  return Buffer.concat([words(payload.length), body, words(crc32(body))])
}

// Animated PNG. A single solid pixel moves right on a transparent 2 × 1 canvas.
// Both frames cover the whole canvas and last one tenth of a second.
function motion() {
  const frame = (sequence: number) => chunk('fcTL', Buffer.concat([
    words(sequence, 2, 1, 0, 0), Buffer.from([0, 1, 0, 10, 0, 0]),
  ]))
  const row = (x: number) => {
    const pixels = Buffer.alloc(1 + 2 * 4) // No filter, followed by two RGBA pixels.
    pixels.fill(255, 1 + 4 * x, 1 + 4 * (x + 1))
    return deflateSync(pixels)
  }
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', Buffer.concat([words(2, 1), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('acTL', words(2, 0)),
    frame(0), chunk('IDAT', row(0)),
    frame(1), chunk('fdAT', Buffer.concat([words(2), row(1)])),
    chunk('IEND'),
  ])
}

// Metadata is local to the fixture, independent of any future importer schema.
export async function withSamplePack<T>(variant: Variant, run: (dir: string) => T | Promise<T>) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-fairy-pack-'))
  try {
    const png = motion()
    if (variant === 'corrupt-header') png[0] = 0
    const metadata = {
      file: 'motion.png',
      frames: [0, variant === 'out-of-bounds' ? 2 : 1],
      idle: variant === 'missing-idle' ? undefined : 0,
    }
    writeFileSync(join(dir, metadata.file), png)
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(metadata))
    return await run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
