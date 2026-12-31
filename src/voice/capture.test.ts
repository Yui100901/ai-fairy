import { expect, it } from 'vitest'
import { voiceProcessor, type Packet } from '../../tests/support/voiceProcessor'

const id = 'test'
const limit = 16_000 * 60
const values = [-2, -1, -0.5, -1.5 / 32768, -0.5 / 32768, 0, 0.5 / 32768, 1.5 / 32768, 0.5, 1, 2]

it.each([0, 1, 1023, 1024, 1025, 8191, limit, limit + 17])('matches old bytes on %i samples', size => {
  const input = Float32Array.from({ length: size }, (_, i) => values[i % values.length]!)
  const reference = Buffer.alloc(Math.min(size, limit) * 2)
  const view = new DataView(reference.buffer, reference.byteOffset, reference.length)
  for (let i = 0; i < reference.length / 2; i++) {
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(input[i]! * 32768))), true)
  }
  const terminal: Packet[] = []
  const chunks: Buffer[] = []
  const capture = voiceProcessor(id, (packet, transfer) => {
    const received = structuredClone(packet, { transfer })
    if (received.kind !== 'block') return void terminal.push(received)
    expect(packet.pcm!.byteLength).toBe(0)
    expect(received.seq).toBe(chunks.length)
    expect(received.id).toBe(id)
    const pcm = received.pcm!
    chunks.push(Buffer.from(new Uint8Array(pcm)))
    if (pcm.byteLength === 2048) {
      new Uint8Array(pcm).fill(0)
      capture.control(structuredClone({ kind: 'recycle', id, pcm, seq: received.seq }, { transfer: [pcm] }))
    }
  })
  expect(capture.process()).toBe(true)
  const widths = size === limit ? [128] : [13, 1, 1234, 9, 47]
  for (let start = 0, i = 0; start < size; i++) {
    const width = widths[i % widths.length]!
    capture.process(input.subarray(start, start + width))
    start += width
  }
  capture.control({ kind: 'finish', id })
  capture.control({ kind: 'finish', id })
  expect(capture.process(input)).toBe(false)
  expect(chunks.length).toBe(size >= limit ? 938 : Math.ceil(size / 1024))
  expect(chunks.at(-1)?.length ?? 0).toBe(reference.length % 2048 || Math.min(2048, reference.length))
  expect(Buffer.concat(chunks).equals(reference)).toBe(true)
  expect(terminal).toEqual([{ id, kind: 'done', seq: chunks.length, samples: reference.length / 2 }])
})

it('stops on pool exhaustion instead of overwriting in-flight PCM', () => {
  const out: Packet[] = []
  const capture = voiceProcessor(id, (packet, transfer) => out.push(structuredClone(packet, { transfer })))
  expect(capture.process(new Float32Array(8192))).toBe(true)
  expect(capture.process(new Float32Array(1))).toBe(false)
  capture.control({ kind: 'finish', id })
  expect(out.map(p => p.kind)).toEqual([...Array(8).fill('block'), 'error'])
  expect(out.at(-1)).toEqual({ kind: 'error', id, seq: 8, samples: 8192 })
})

it('discards partial data on cancel or stale control', () => {
  for (const [kind, token] of [['cancel', id], ['finish', 'stale']]) {
    const out: Packet[] = []
    const capture = voiceProcessor(id, packet => out.push(packet))
    capture.process(new Float32Array([1]))
    capture.control({ kind, id: token })
    capture.control({ kind: 'finish', id })
    expect(out.map(p => p.kind)).toEqual(kind === 'cancel' ? [] : ['error'])
  }
})
