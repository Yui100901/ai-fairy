import { afterEach, expect, it, vi } from 'vitest'
import { download } from './archive'
import { block, describe, header, Limits, transfer, utf8, validate, type Files } from './wire'
import { Zip } from './zip'

const invoke = vi.hoisted(() => vi.fn())
const runtime = vi.hoisted(() => vi.fn(() => true))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: runtime, invoke }))
const id = 'a'.repeat(32)
function output(picture = async (): Promise<Uint8Array<ArrayBuffer> | Blob> => new Blob(['synthetic'])): Files {
  return new Map<string, Uint8Array<ArrayBuffer> | typeof picture>([
    ['manifest.json', utf8('{"schemaVersion":3}')], ['art/idle.png', picture], ['appearance.json', utf8('{}')],
  ])
}
afterEach(() => {
  invoke.mockReset()
  runtime.mockReturnValue(true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('chooses the destination before rasterizing and never starts a rejected plan', async () => {
  const render = vi.fn(async () => new Blob(['synthetic']))
  invoke.mockResolvedValueOnce(null)
  expect(await download(output(render), 'example.zip')).toBe('cancelled')
  expect(render).not.toHaveBeenCalled()
  expect(invoke).toHaveBeenCalledWith('begin_interaction_kit', { plan: { version: 1, entries: [
    { kind: 'appearance' }, { kind: 'art', key: 'idle' }, { kind: 'manifest' },
  ] } })
  await expect(download(output().set('../bad.png', utf8('bad')), 'x')).rejects.toThrow()
  expect(invoke).toHaveBeenCalledOnce()
})

it('sends one acknowledged block at a time with exact offsets and no whole archive', async () => {
  const bodies: Uint8Array[] = []
  let active = 0
  const source = new Blob([new Uint8Array(2 * block + 1)])
  const read = vi.spyOn(source, 'arrayBuffer')
  const progress = vi.fn()
  invoke.mockImplementation(async (command, packet) => {
    if (command === 'begin_interaction_kit') return id
    if (command === 'write_interaction_chunk') {
      expect(++active).toBe(1)
      expect(packet).toBeInstanceOf(Uint8Array)
      expect(packet.length).toBeLessThanOrEqual(block + header)
      expect(new TextDecoder().decode(packet.subarray(0, 36))).toBe('AFK1' + id)
      bodies.push(packet)
      await Promise.resolve()
      active--
    }
  })
  expect(await download(output(async () => source), 'example.zip', undefined, progress)).toBe('saved')
  expect(read).not.toHaveBeenCalled()
  expect(bodies.map(packet => {
    const view = new DataView(packet.buffer)
    return [view.getUint32(36, true), view.getUint32(40, true)]
  })).toEqual([[0, 0], [1, 0], [1, block], [1, 2 * block], [2, 0]])
  expect(progress).toHaveBeenLastCalledWith(3, 3)
  expect(invoke).toHaveBeenLastCalledWith('finish_interaction_kit', { id })
})

it('aborts an in-flight write once and never requests the next raster or a commit', async () => {
  const source = vi.fn(async () => new Blob(['next']))
  const controller = new AbortController()
  invoke.mockImplementation(async command => {
    if (command === 'begin_interaction_kit') return id
    if (command === 'write_interaction_chunk') controller.abort()
  })
  expect(await download(output(source), 'x', controller.signal)).toBe('cancelled')
  expect(source).not.toHaveBeenCalled()
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['begin_interaction_kit', 'write_interaction_chunk', 'cancel_interaction_kit'])
  invoke.mockResolvedValueOnce(id).mockRejectedValueOnce('保存失败')
  await expect(download(output(), 'x')).rejects.toBe('保存失败')
  expect(invoke).toHaveBeenLastCalledWith('cancel_interaction_kit', { id })
})

it('rejects oversized, duplicate, unsafe and unordered worker manifests and incomplete archives', async () => {
  const plan = describe(output())
  expect(() => validate({ ...plan, version: 2 as 1 })).toThrow()
  expect(() => validate({ ...plan, entries: [...plan.entries, ...plan.entries] })).toThrow()
  expect(() => validate(describe(output().set('art/con.png', utf8('x'))))).toThrow()
  const many = output()
  for (let n = 0; n < 1021; n++) many.set('guide/file-' + n + '.png', utf8('x'))
  expect(validate(describe(many))).toHaveLength(1024)
  expect(() => validate(describe(many.set('guide/extra.png', utf8('x'))))).toThrow()
  const zip = new Zip(plan)
  expect(() => zip.finish()).toThrow()
  expect(() => zip.write(new ArrayBuffer(header + block + 1))).toThrow()
  const limits = new Limits()
  limits.local = 256 * 1024 ** 2 - 32
  limits.add('a', 1)
  expect(() => limits.add('a', 1)).toThrow()
  for (const [size, valid] of [[32 * 1024 ** 2, true], [32 * 1024 ** 2 + 1, false]] as const) {
    const check = () => new Limits().add('art/idle.png', size)
    if (valid) expect(check).not.toThrow()
    else expect(check).toThrow()
  }
  const abort = new AbortController()
  abort.abort()
  await expect(transfer(output(), validate(plan), id, vi.fn(), abort.signal)).rejects.toThrow()
})

it('runs browser packaging in a worker, distinguishes download requests and revokes its URL', async () => {
  runtime.mockReturnValue(false)
  vi.useFakeTimers()
  const terminate = vi.fn(), click = vi.fn()
  class FakeWorker {
    zip?: Zip
    onmessage!: (event: { data: { result?: Blob } }) => void
    postMessage(data: Parameters<typeof validate>[0] | ArrayBuffer | 'finish') {
      if (data === 'finish') return this.onmessage({ data: { result: this.zip!.finish() } })
      if (data instanceof ArrayBuffer) this.zip!.write(data)
      else this.zip = new Zip(data)
      this.onmessage({ data: {} })
    }
    terminate = terminate
  }
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('document', { createElement: () => ({ click, remove() {} }), body: { append() {} } })
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  expect(await download(output(), 'x.zip')).toBe('requested')
  expect(terminate).toHaveBeenCalledOnce()
  expect(click).toHaveBeenCalledOnce()
  expect(invoke).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(revoke).toHaveBeenCalledOnce()
  vi.stubGlobal('Worker', class { postMessage() {} terminate = terminate })
  const abort = new AbortController()
  const pending = download(output(), 'x.zip', abort.signal)
  abort.abort()
  expect(await pending).toBe('cancelled')
  expect(click).toHaveBeenCalledOnce()
  expect(terminate.mock.calls.length).toBeGreaterThan(1)
})
