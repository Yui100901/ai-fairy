// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { RenderSurface } from '../appearance/RenderSurface'
import { getFrame, type RenderFrame } from '../appearance/frame'
import type { Registry, RenderContext, VisualInput } from '../appearance/renderer'
import { invoke } from '@tauri-apps/api/core'
import { desktop, type Desktop } from '../desktop'
import { defaults } from '../profiles/model'
import { soloHost } from '../solo/host'
import { zoneAt } from './gesture'
import { useHitMap } from './hitMap'

vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), isTauri: () => true, invoke: vi.fn(async () => {}),
}))

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const touched = { action: 'touched', pose: 'happy', round: 1 } as const
const idle = { instanceId: 'codex', packId: 'same', target: 'desktop/0', appearance: 'codex',
  pose: 'idle', action: 'idle', purpose: 'desktop', ownerRevision: 3 } satisfies VisualInput

function setup(scale: 1 | 2 = 1, adapter?: Desktop) {
  vi.useFakeTimers()
  vi.stubGlobal('devicePixelRatio', scale)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let player!: RenderContext
  const registry: Registry = { pack: {
    capabilities: { hit: true, motion: true },
    start(ctx) { player = ctx; return { dispose() {} } },
  } }
  const write = vi.fn(async (_rows: number[][]) => {})
  const host = adapter ?? { setMask: write } as unknown as Desktop
  const failure = vi.fn()
  function Pet({ input }: { input: VisualInput }) {
    const root = useRef<HTMLElement>(null)
    useHitMap(host, root, input.action!, false, failure, 2)
    return <main ref={root}><button><RenderSurface {...input} registry={registry} size={8} /></button></main>
  }
  const view = render(<Pet input={idle} />)
  const root = view.container.querySelector('main')!
  const canvas = root.querySelector('canvas')!
  Object.defineProperties(root, { clientWidth: { value: 8 }, clientHeight: { value: 8 } })
  const box = vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 8, 8))
  const mask = vi.fn(() => {
    const data = new Uint8ClampedArray(8 * 8 * 4)
    for (let i = 0; i < 64; i++) if ([1, 2, 5, 6].includes(i % 8)) data[4 * i + 3] = 255
    return { width: 8, height: 8, data }
  })
  const paint = (patch: Partial<RenderFrame> = {}) => act(() => player.publish(() => ({
    aspect: 1, regions: [], flat: {}, rect: { x: 0, y: 0, width: 1, height: 1 },
    copyTo() {}, mask, alphaAt: () => 255, ...patch,
  })))
  const change = (patch: Partial<VisualInput>) => view.rerender(<Pet input={{ ...idle, ...patch }} />)
  const row = () => write.mock.calls.at(-1)![0][1]
  const tick = (ms = 32) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  return { paint, change, row, tick, write, mask, canvas, box, hidden, failure, current: () => player }
}

it.each([1, 2] as const)('keeps only the visible silhouette during a %dx flat handoff and retires it at expiry', async scale => {
  const app = setup(scale)
  const expected = [1, 3, 5, 7].map(value => scale * value)
  app.paint()
  await app.tick()
  expect(app.row()).toEqual(expected)
  app.change(touched)
  await app.tick()
  expect(getFrame(app.canvas)).toBeNull()
  expect(zoneAt(app.canvas, 1, 1)).toBeNull()
  expect(app.row()).toEqual(expected)
  expect(app.mask).toHaveBeenCalledOnce()
  app.change({ ...touched, round: 2 })
  await app.tick(360)
  expect(app.row()).toEqual(expected)
  await app.tick(40)
  expect(app.row()).toEqual([])
  expect(app.failure).not.toHaveBeenCalled()
})

it.each(['new paint', 'placeholder', 'failure', 'hidden', 'moved', 'scale', 'owner', 'outfit', 'unsampled'])(
  'never carries an old silhouette past %s', async reason => {
    const app = setup()
    app.paint()
    await app.tick()
    if (reason === 'unsampled') app.paint({ mask: undefined })
    app.change(touched)
    if (reason === 'moved') app.box.mockReturnValue(new DOMRect(1, 0, 8, 8))
    if (reason === 'scale') vi.stubGlobal('devicePixelRatio', 2)
    if (reason === 'hidden') {
      app.hidden.mockReturnValue(true)
      act(() => document.dispatchEvent(new Event('visibilitychange')))
    }
    if (reason === 'failure') act(() => app.current().fail('decode'))
    if (reason === 'owner') app.change({ ...touched, ownerRevision: 4 })
    if (reason === 'outfit') app.change({ ...touched, packId: 'other' })
    if (reason === 'new paint') app.paint({ mask: undefined, alphaAt: u => u < .125 ? 255 : 0 })
    if (reason === 'placeholder') app.paint({ placeholder: true })
    await app.tick()
    expect(app.row()).toEqual(reason === 'new paint' ? [0, 1] : [])
  },
)

it.each(['set_pet_hit_map', 'solo_hit_map'])('publishes no empty bridge between matching paints through %s', async command => {
  const calls = vi.mocked(invoke).mockClear()
  const app = setup(1, command === 'solo_hit_map' ? soloHost(defaults().pets[0]!) : desktop)
  app.paint()
  await app.tick()
  app.change(touched)
  await app.tick()
  app.paint()
  await app.tick()
  const rows = Array.from({ length: 8 }, () => [1, 3, 5, 7])
  expect(calls).toHaveBeenCalled()
  for (const args of calls.mock.calls) expect(args).toEqual([command, { rows }])
  app.change({})
  await app.tick(430)
  expect(calls).toHaveBeenLastCalledWith(command, { rows: Array.from({ length: 8 }, () => []) })
})
