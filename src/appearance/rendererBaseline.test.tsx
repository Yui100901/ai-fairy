// @vitest-environment jsdom
import { testPng } from './pngFixture'
import { Blob as NodeBlob } from 'node:buffer'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { zoneAt } from '../pet/gesture'
import { useGroupFrames } from '../pet/groupFrames'
import { defaults } from '../profiles/model'
import { FairyStudio } from '../studio/Workbench'
import { defaultDialogue, defaultStudio, type Work } from '../studio/model'
import { useSpeech } from '../voice/speech'
import { defaultTts } from '../voice/tts'
import { Preview, type Pack } from '../wardrobe/Preview'
import { Fairy } from './Fairy'
import type { Plan } from './pack'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  vi.stubGlobal('devicePixelRatio', 2)
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    disconnect() {}
    takeRecords() { return [] }
  })
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  invoke.mockReset()
})

// Freeze drawing commands from f984b44, without depending on a platform's rasterizer.
it.each([
  ['codex', [[56, 51], [53, 46], [42, 52], [60, 64], [56, 53]]],
  ['antigravity', [[54, 44], [52, 38], [41, 44], [59, 58], [55, 47]]],
  ['dsh', [[17, 9], [19, 10], [8, 11], [17, 9], [12, 12]]],
] as const)('draws one reduced-motion first frame per built-in pose for %s', async (petId, expected) => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  const fill = vi.fn()
  const stroke = vi.fn()
  const gradient = () => ({ addColorStop() {} })
  const context = new Proxy({ fill, stroke, createLinearGradient: gradient, createRadialGradient: gradient }, {
    get: (target, key) => Reflect.get(target, key) ?? (() => {}),
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D)
  const painted = vi.fn()
  const view = render(<></>)
  const poses = ['idle', 'happy', 'sleep', 'listening', 'tired'] as const
  const actual = poses.map(pose => {
    fill.mockClear()
    stroke.mockClear()
    view.rerender(<Fairy target="builtin" appearance={petId} pose={pose} size={100} onPaint={painted} />)
    return [fill.mock.calls.length, stroke.mock.calls.length]
  })
  await advance(5000)
  expect(actual).toEqual(expected)
  expect(painted).toHaveBeenCalledTimes(5)
  expect(view.container.querySelector('canvas')?.width).toBe(200)
})

const plan: Plan = {
  resolvedAction: 'idle', posterAvailable: false, idleStillId: 4,
  regions: [
    { id: 'body', x: 0, y: 0, width: 1, height: 1 },
    { id: 'head', x: .2, y: 0, width: .6, height: .45 },
  ],
  candidates: [4, 8].map(assetId => ({
    assetId, kind: 'still', frameCount: 1, perStrip: 1, fps: 1, hasAudio: true, hasPoster: false,
  })),
}
const pack: Pack = {
  packId: 'shared', displayName: '测试', bytes: 1024, attribution: '', warnings: [],
  actions: ['idle'], counts: { idle: 2 }, regions: plan.regions, kinds: ['still'], hasAudio: true, hasPoster: false,
}

function fixture(data = plan) {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const draws: [target: string, source: number | string, ...rect: number[]][] = []
  const sample = vi.fn(() => ({ data: [0, 0, 0, 24] }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    const target = this.closest<HTMLElement>('[data-target]')!.dataset.target!
    return {
      clearRect() {}, getImageData: sample,
      drawImage(image: { id: number } | HTMLCanvasElement, ...rect: number[]) {
        if (image instanceof HTMLCanvasElement) {
          const source = image.dataset.aspect ? image.parentElement!.dataset.target! : 'blank'
          draws.push([target, source, ...rect])
        } else draws.push([target, image.id, ...rect])
      },
    } as unknown as CanvasRenderingContext2D
  })
  // One byte names the synthetic image. Carry it through the real decode boundary
  // so interleaved requests are attributed to the drawing target, not request order.
  vi.stubGlobal('Blob', NodeBlob)
  const closes: ReturnType<typeof vi.fn>[] = []
  const decode = vi.fn(async (blob: NodeBlob) => {
    const close = vi.fn()
    closes.push(close)
    return { id: (await blob.bytes())[8]!, width: data.candidates[0]!.frameCount * 80, height: 40, close }
  })
  vi.stubGlobal('createImageBitmap', decode)
  invoke.mockImplementation(async (command, args) => {
    if (command === 'resolve_pack_action') return data
    const tag = String.fromCharCode(args.assetId)
    if (command === 'read_pack_still') return testPng(tag)
    if (command === 'read_pack_strip') return testPng(tag, 2)
    if (command === 'read_pack_media') throw new Error('synthetic audio unavailable')
    throw new Error(command)
  })
  return {
    draws, sample, closes, decode,
    hide(value: boolean) {
      hidden.mockReturnValue(value)
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

it('keeps two originals independent of one another and a pinned wardrobe preview of the same pack', async () => {
  const { draws, sample, closes, hide } = fixture()
  const scene = (a: string, b: string, size = 100) => <>
    <div data-target="A">
      <Fairy purpose="desktop" instanceId="codex" target="desktop" packId="shared"
        appearance="codex" pose="idle" action={a} size={size} />
    </div>
    <div data-target="B">
      <Fairy purpose="desktop" instanceId="dsh" target="desktop" packId="shared"
        appearance="dsh" pose="idle" action={b} size={80} />
    </div>
    <div data-target="W"><Preview pack={pack} size="1 KiB" /></div>
  </>
  const view = render(scene('idle', 'idle'))
  await advance()
  expect(draws.slice().sort(([a], [b]) => a.localeCompare(b))).toEqual([
    ['A', 4, 0, 50, 200, 100], ['B', 4, 0, 40, 160, 80], ['W', 4, 0, 50, 200, 100],
  ])
  fireEvent.click(screen.getByLabelText(/显示热区/))
  const outlines = view.container.querySelector<HTMLElement>('.wardrobe-outlines')!
  expect([outlines.style.width, outlines.style.height]).toEqual(['100px', '50px'])
  const canvas = view.container.querySelector<HTMLCanvasElement>('[data-target="A"] canvas')!
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 100, 100))
  expect(zoneAt(canvas, 60, 40)).toBeNull()
  expect(sample).not.toHaveBeenCalled()
  sample.mockReturnValueOnce({ data: [0, 0, 0, 23] })
  expect(zoneAt(canvas, 60, 65)).toBeNull()
  expect(zoneAt(canvas, 60, 65)).toBe('head')
  expect(zoneAt(canvas, 60, 75)).toBe('body')
  expect(sample.mock.calls).toEqual([[100, 90, 1, 1], [100, 90, 1, 1], [100, 110, 1, 1]])

  const media = () => invoke.mock.calls.filter(([name]) => name === 'read_pack_media')
  expect(media()).toEqual([])
  fireEvent.click(screen.getByLabelText(/试听动作音轨/))
  await advance()
  expect(media()).toEqual([['read_pack_media', { packId: 'shared', assetId: 4, audio: true }]])
  expect(screen.getByRole('status').textContent).toMatch(/静音/)
  expect(draws).toHaveLength(3)
  fireEvent.change(screen.getByLabelText('候选素材'), { target: { value: '1' } })
  await advance()
  expect((screen.getByLabelText(/试听动作音轨/) as HTMLInputElement).checked).toBe(false)
  const change = async (a: string, b: string, size = 100) => {
    view.rerender(scene(a, b, size))
    await advance()
  }
  await change('touched', 'idle')
  await change('touched', 'low')
  await change('touched', 'low', 120)
  expect(draws.slice(3)).toEqual([
    ['W', 8, 0, 50, 200, 100], ['A', 8, 0, 50, 200, 100], ['B', 8, 0, 40, 160, 80], ['A', 8, 0, 60, 240, 120],
  ])
  hide(true)
  await advance(15000)
  expect(draws).toHaveLength(7)
  hide(false)
  await advance()
  await change('idle', 'low', 120)
  // Restored players are concurrent. Only order within each target matters.
  const restored = (name: string) => draws.slice(7).filter(([target]) => target === name).map(([, id]) => id)
  expect([restored('A'), restored('B'), restored('W')]).toEqual([[8, 4], [8], [8]])
  expect(media()).toHaveLength(1)
  view.unmount()
  await advance()
  expect(draws).toHaveLength(11)
  expect(closes).toHaveLength(11)
  for (const close of closes) expect(close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

function Pair() {
  const visual = { ...defaults().pets[0]!, packId: 'shared' }
  const frames = useGroupFrames(visual, [80, 120].map(size => ({ size, action: 'idle', pose: 'idle' })))
  return <div className="fairy-stage">{frames.map((frame, i) =>
    <div key={i} data-member={i} data-target={i}>{frame}</div>)}</div>
}

it('shares one strip clock, closes on hide and discards a late decode after both members leave', async () => {
  const { draws, closes, decode, hide } = fixture({
    ...plan, candidates: [{ ...plan.candidates[0]!, kind: 'strip', frameCount: 2, perStrip: 2, fps: 10 }],
  })
  const view = render(<Pair />)
  await advance(100)
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['resolve_pack_action', 'read_pack_strip'])
  expect(draws).toEqual([
    // f984b44 copied an empty canvas here. #133 only copies published frames.
    ['1', 4, 0, 0, 80, 40, 0, 60, 240, 120], ['0', '1', 0, 0, 160, 160],
    ['1', 4, 80, 0, 80, 40, 0, 60, 240, 120], ['0', '1', 0, 0, 160, 160],
  ])
  const copy = view.container.querySelector('canvas')!
  expect(copy.dataset.aspect).toBe('2')
  expect(JSON.parse(copy.dataset.regions!)).toEqual(plan.regions)
  hide(true)
  await advance(5000)
  expect(closes[0]).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  await advance(10000)
  expect(draws).toHaveLength(4)
  hide(false)
  await advance()
  expect(draws.slice(4)).toEqual(draws.slice(0, 2))
  hide(true)
  await advance()
  expect(closes[1]).toHaveBeenCalledOnce()
  let finish!: () => void
  const close = vi.fn()
  decode.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ id: 4, width: 160, height: 40, close })
  }))
  hide(false)
  await advance()
  view.unmount()
  finish()
  await advance(1000)
  expect(decode).toHaveBeenCalledTimes(3)
  expect(close).toHaveBeenCalledOnce()
  expect(draws).toHaveLength(6)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps a studio draft and a wardrobe audition independent of two desktop targets', async () => {
  const { draws, closes } = fixture()
  const edit = vi.fn()
  const summon = vi.fn()
  const close = vi.fn()
  const pets = defaults().pets.map(pet => ({ ...pet, name: '同名', packId: 'shared' }))
  const work: Work = { name: '预览', id: 'draft', appearance: 'codex', packId: 'shared',
    scale: 1, shortcuts: [], dialogue: defaultDialogue() }
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  function Studio() {
    const speech = useSpeech(false)
    return <div data-target="studio"><FairyStudio pets={pets} studio={{ ...defaultStudio(), works: [work] }}
      tts={defaultTts()} speech={speech} edit={edit} summon={summon} close={close} /></div>
  }
  const scene = (open: boolean) => <>
    {pets.map(pet => <div data-target={pet.id} key={pet.id}>
      <Fairy purpose="desktop" target="desktop" instanceId={pet.id} appearance="codex"
        packId={pet.packId} pose="idle" action={open ? 'idle' : 'touched'} size={90} />
    </div>)}
    <div data-target="wardrobe"><Preview pack={pack} size="1 KiB" /></div>
    {open && <Studio />}
  </>
  const view = render(scene(true))
  await advance()
  expect(draws.map(([target]) => target).sort()).toEqual(['antigravity', 'codex', 'studio', 'wardrobe'])
  fireEvent.click(screen.getByLabelText(/试听动作音轨/))
  await advance()
  fireEvent.change(screen.getByLabelText('候选素材'), { target: { value: '1' } })
  await advance()
  fireEvent.click(screen.getByLabelText('关闭工作台'))
  expect(close).toHaveBeenCalledOnce()
  expect(edit).not.toHaveBeenCalled()
  expect(summon).not.toHaveBeenCalled()
  view.rerender(scene(false))
  await advance()
  for (const pet of pets) {
    expect(draws.filter(([target]) => target === pet.id).map(([, id]) => id)).toEqual([4, 8])
  }
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'read_pack_media')).toEqual([
    ['read_pack_media', { packId: 'shared', assetId: 4, audio: true }],
  ])
  expect(invoke.mock.calls.every(([cmd]) =>
    ['resolve_pack_action', 'read_pack_still', 'read_pack_media'].includes(cmd))).toBe(true)
  view.unmount()
  for (const release of closes) expect(release).toHaveBeenCalledOnce()
})

it('shares one authorized read across three original renderers, each owning its bitmap', async () => {
  const { closes, draws } = fixture({ ...plan, candidates: [plan.candidates[0]!] })
  const view = render(<>{['a', 'b', 'c'].map(id => <div key={id} data-target={id}>
    <Fairy target={id} appearance="codex" packId="shared" pose="idle" size={100} />
  </div>)}</>)
  await advance()
  expect(invoke.mock.calls.filter(([name]) => name === 'read_pack_still')).toHaveLength(1)
  expect(draws.map(([id]) => id).sort()).toEqual(['a', 'b', 'c'])
  view.unmount()
  expect(closes).toHaveLength(3)
  for (const close of closes) expect(close).toHaveBeenCalledOnce()
})
