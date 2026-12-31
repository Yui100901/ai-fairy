// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { testPng } from '../../appearance/pngFixture'
import { validHotspots, type Hotspot } from '../../appearance/hotspots'
import type { Pack } from '../../wardrobe/Preview'
import type { VisionFrame } from '../vision/client'
import { InstalledFrames } from './InstalledFrames'
import type { InstalledDraft } from './installedDraft'
import { resolveMedia } from './installedMedia'

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen }))

const pack: Pack = {
  packId: 'sample', displayName: '合成原画', attribution: '', actions: ['idle'], counts: { idle: 1 },
  kinds: ['still'], hasAudio: false, hasPoster: false, bytes: 256, warnings: [], regions: [],
}
const custom = { sourceId: 'sample', kind: 'atom', actionId: 'moon:nod', name: '点头', packId: 'sample' }
const still = { kind: 'still', assetId: 1, frameCount: 1 }
const strip = { kind: 'strip', fps: 10, perStrip: 3, frameCount: 6, assetId: 2, cut: { firstFrame: 1, lastFrame: 5 } }
const limited = { ...strip, variant: 1, cut: { firstFrame: 2, lastFrame: 4 } }
const ear: Hotspot = { id: 'visor', action: 'core:idle', base: 'head', priority: 4, accepts: ['touch'],
  x: .1, y: .1, width: .3, height: .3, shape: 'rect' }
const tail = { ...ear, id: 'sway', action: 'moon:nod' }
const frames = vi.fn<(frames: VisionFrame[]) => void>()
const hit = vi.fn<(zone?: Hotspot) => void>()
const changed = vi.fn<(draft: InstalledDraft) => void>()
const drawImage = vi.fn()
const bitmap = () => ({ width: 120, height: 80, close: vi.fn() })
const decode = vi.fn(async () => bitmap())

function Editor({ source = pack, revision = 0, initial }: { source?: Pack; revision?: number; initial?: InstalledDraft }) {
  const [draft, update] = useState<InstalledDraft>(() => initial ?? { zones: [], notes: [], parts: {} })
  return <InstalledFrames pack={source} petId="codex" revision={revision} {...draft} onFrames={frames} onHit={hit}
    onChange={(zones, parts, notes) => {
      const next = { zones, parts, notes }
      changed(next)
      update(next)
    }} />
}

beforeEach(() => {
  listen.mockResolvedValue(() => {})
  invoke.mockImplementation(async (command: string, args: { action?: string }) => {
    if (command === 'query_action_catalog') return { items: [custom, { ...custom, packId: 'foreign', actionId: 'other:pose' }] }
    if (command === 'resolve_pack_action') return {
      requestedAction: args.action, resolvedAction: args.action, catalogRevision: 8, regions: [],
      candidates: args.action === 'core:idle' ? [still] : args.action === custom.actionId ? [strip, limited] : [],
    }
    if (command === 'read_pack_still') return testPng()
    if (command === 'read_pack_strip') return testPng('cells', 3)
    throw Error('unexpected ' + command)
  })
  vi.stubGlobal('createImageBitmap', decode)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
    getImageData: (x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(width * height * 4)
      if (width === 1) data[3] = x < 25 ? 255 : 0
      else {
        for (let y = 6; y < height - 6; y++)
          for (let x = 34; x < width - 34; x++) data[(y * width + x) * 4 + 3] = 255
      }
      return { width, height, data }
    },
  } as unknown as CanvasRenderingContext2D)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const click = (text: string | RegExp) => fireEvent.click(screen.getByText(text, { selector: 'button' }))
const current = () => frames.mock.calls.at(-1)?.[0] ?? []
const last = () => changed.mock.calls.at(-1)![0]
async function visible(action = 'core:idle', frame = 0) {
  await waitFor(() => expect(current()[0]).toMatchObject({ action, frame, view: 'flat' }))
  return screen.getByLabelText('当前帧段预览') as HTMLCanvasElement
}

it('opens a single unmarked PNG, captures a separate clean image and only writes approved geometry', async () => {
  const view = render(<Editor />)
  const canvas = await visible()
  expect([canvas.width, canvas.height]).toEqual([120, 80])
  expect(invoke).toHaveBeenCalledWith('read_pack_still', { packId: 'sample', assetId: 1, catalogRevision: 8 })
  expect(invoke.mock.calls.filter(([name]) => name === 'resolve_pack_action')).toHaveLength(1)
  expect(screen.queryByText(/other:pose/)).toBeNull()
  click('识别当前帧')
  expect(changed).not.toHaveBeenCalled()
  expect(canvas.parentElement?.querySelectorAll('i').length).toBeGreaterThan(0)
  const photo = current()[0]!
  expect(photo).toMatchObject({ frameScoped: false })
  const capture = await photo.capture()
  expect(capture).not.toBe(canvas)
  expect([capture.width, capture.height, capture.isConnected]).toEqual([120, 80, false])
  expect(drawImage.mock.calls.at(-1)?.[0]).toBe(await decode.mock.results[0]!.value)
  click('全选候选')
  click('确认所选（2）')
  expect(last().parts).toEqual({ head: 'head', body: 'body' })
  expect(validHotspots(last().zones)).toBe(true)
  expect(last().zones[0]?.firstFrame).toBeUndefined()
  expect(decode).toHaveBeenCalledOnce()
  view.unmount()
  expect(current()).toEqual([])
  await expect(photo.capture()).rejects.toThrow('已失效')
})

it('uses original strip coordinates and cut intersections, reuses a strip and releases it on candidate changes', async () => {
  render(<Editor />)
  await visible()
  change('标定姿势', custom.actionId)
  const canvas = await visible('moon:nod', 2)
  expect([canvas.width, canvas.height]).toEqual([40, 80])
  expect(invoke).toHaveBeenCalledWith('resolve_pack_action', expect.objectContaining({
    action: 'moon:nod', packId: 'sample', petId: undefined, sourceId: 'sample',
  }))
  expect(invoke).toHaveBeenCalledWith('read_pack_strip', { packId: 'sample', catalogRevision: 8, assetId: 2, index: 0 })
  expect(drawImage.mock.calls.at(-1)?.slice(1)).toEqual([80, 0, 40, 80, 0, 0, 40, 80])
  expect(current().map(f => f.frame)).toEqual([2, 3, 4])
  expect(current()[0]).toMatchObject({ frameScoped: true })
  const remote = current()[2]!
  await remote.capture()
  expect(drawImage.mock.calls.at(-1)?.slice(1)).toEqual([40, 0, 40, 80, 0, 0, 40, 80])
  expect((await decode.mock.results.at(-1)!.value).close).toHaveBeenCalledOnce()
  click('后一帧')
  await visible('moon:nod', 3)
  await expect(remote.capture()).rejects.toThrow('已失效')
  const before = decode.mock.calls.length
  click('后一帧')
  await visible('moon:nod', 4)
  expect(decode).toHaveBeenCalledTimes(before)
  const source = await decode.mock.results.at(-1)!.value
  const old = current()[0]!
  change('候选素材', '1')
  await visible('moon:nod', 4)
  await expect(old.capture()).rejects.toThrow('已失效')
  expect(source.close).toHaveBeenCalledOnce()
  click('新增热区')
  expect(last().zones[0]).toMatchObject({ action: 'moon:nod', firstFrame: 4, lastFrame: 4 })
  change('热区末帧', '5')
  expect(screen.getByText(/帧段须在 2–4/)).toBeTruthy()
})

it('keeps untouched poses, locks and logical bindings through renames, copies and deletion', async () => {
  const initial: InstalledDraft = {
    zones: [ear, tail], parts: { visor: 'ear-left', sway: 'tail' },
    notes: [{ source: 'author', locked: false }, { source: 'author', locked: true, partId: 'tail' }],
  }
  render(<Editor initial={initial} />)
  const canvas = await visible()
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 120, 80))
  const tap = (x: number) => {
    for (const type of ['pointerdown','pointerup']) fireEvent(canvas,
      Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 18 }), { isPrimary: true, pointerId: 1 }))
  }
  click('试触')
  tap(18)
  expect(hit).toHaveBeenLastCalledWith(ear)
  tap(30)
  expect(hit).toHaveBeenLastCalledWith(undefined)
  expect(changed).not.toHaveBeenCalled()
  change('热区编号', 'sway')
  expect(last().parts.sway).toBe('tail')
  change('热区编号', 'point')
  expect(last().parts).toEqual({ point: 'ear-left', sway: 'tail' })
  expect(last().zones[1]).toBe(tail)
  expect(last().notes[1]).toBe(initial.notes[1])
  change('复制到其他姿势', 'moon:nod')
  fireEvent.click(screen.getByLabelText('复制到其他姿势时水平镜像'))
  click('复制到该姿势的首帧')
  await waitFor(() => expect(last().zones).toHaveLength(3))
  expect(last().zones[2]).toMatchObject({ id: 'point-2', x: .6, action: 'moon:nod', firstFrame: 2, lastFrame: 2 })
  expect(last().parts['point-2']).toBe('ear-left')
  click('移除此热区')
  expect(last().zones[0]).toBe(tail)
  expect(last().parts).toEqual({ sway: 'tail', 'point-2': 'ear-left' })
  change('标定姿势', custom.actionId)
  await visible('moon:nod', 2)
  expect((screen.getByLabelText('锁定热区') as HTMLInputElement).checked).toBe(true)
})

it('rejects a late decoder and retires captures when the pack revision or catalog changes', async () => {
  const retired = bitmap()
  let finish!: (value: ReturnType<typeof bitmap>) => void
  decode.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const view = render(<Editor />)
  await waitFor(() => expect(decode).toHaveBeenCalledOnce())
  view.rerender(<Editor revision={2} />)
  await visible()
  const photo = current()[0]!
  await act(async () => finish(retired))
  expect(retired.close).toHaveBeenCalledOnce()
  expect(drawImage.mock.calls.some(([image]) => image === retired)).toBe(false)
  act(() => listen.mock.calls[0]![1]({ payload: { revision: 9 } }))
  await expect(photo.capture()).rejects.toThrow('已失效')
  await visible()
  expect(decode).toHaveBeenCalledTimes(3)
  expect(changed).not.toHaveBeenCalled()
})

it('does not silently edit a substitute, video, untrusted cut or a disjoint set of variants', async () => {
  const resolve = (patch: object) => {
    invoke.mockResolvedValueOnce({ resolvedAction: custom.actionId, candidates: [still], ...patch })
    return resolveMedia(pack.packId, { id: custom.actionId, sourceId: custom.sourceId })
  }
  await expect(resolve({ resolvedAction: 'idle' })).rejects.toThrow('替代画面')
  await expect(resolve({ reason: 'missing' })).rejects.toThrow('替代画面')
  await expect(resolve({ candidates: [still, { ...still, kind: 'video' }] })).rejects.toThrow('全部候选')
  await expect(resolve({ candidates: [{ ...strip, cut: { firstFrame: 1, lastFrame: 6 } }] })).rejects.toThrow('范围无效')
  await expect(resolve({ candidates: [still, limited] })).rejects.toThrow('没有共同播放帧')
  await expect(resolveMedia(pack.packId, { id: custom.actionId, sourceId: 'other' })).rejects.toThrow('作者原画')
  expect(decode).not.toHaveBeenCalled()
})

it('keeps the wearer out of direct views, discovery and copy targets, including exact-action remaps', async () => {
  const base = invoke.getMockImplementation()!
  invoke.mockImplementation(async (command, args) => {
    if (command === 'resolve_pack_action' && args.petId) {
      return { requestedAction: args.action, resolvedAction: args.action, candidates: [{ ...still, assetId: 99 }] }
    }
    return base(command, args)
  })
  render(<Editor initial={{ zones: [ear], notes: [], parts: {} }} />)
  await visible()
  expect(invoke).toHaveBeenCalledWith('read_pack_still', expect.objectContaining({ assetId: 1 }))
  change('复制到其他姿势', 'moon:nod')
  click('复制到该姿势的首帧')
  await waitFor(() => expect(last().zones.at(-1)).toMatchObject({ action: 'moon:nod', firstFrame: 2 }))
  click('查找更多绑定动作')
  await screen.findByText(/额外找到/)
  const plans = invoke.mock.calls.filter(([name]) => name === 'resolve_pack_action').map(([, args]) => args)
  expect(plans.length).toBeGreaterThan(2)
  expect(plans.every(args => !args.petId && !args.localPose)).toBe(true)
})

it('refuses an asynchronous copy when the source was changed while checking the target', async () => {
  render(<Editor initial={{ zones: [ear], parts: { visor: 'ear-left' }, notes: [] }} />)
  await visible()
  let finish!: () => void
  invoke.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ resolvedAction: custom.actionId, candidates: [strip] })
  }))
  change('复制到其他姿势', 'moon:nod')
  click('复制到该姿势的首帧')
  change('热区编号', 'ear')
  await act(async () => finish())
  expect(last().zones).toHaveLength(1)
  expect(last().parts).toEqual({ ear: 'ear-left' })
  expect(screen.getByText(/草稿已更新/)).toBeTruthy()
})

it('discovers bindings-only poses on request without eagerly reading their pixels', async () => {
  render(<Editor />)
  await visible()
  invoke.mockImplementation(async (command: string, args: { action: string }) => {
    if (command !== 'resolve_pack_action') throw Error('unexpected media read')
    return { resolvedAction: args.action === 'interaction:land-soft' ? args.action : 'idle', candidates: [strip] }
  })
  click('查找更多绑定动作')
  expect(await screen.findByText(/额外找到 1 个/)).toBeTruthy()
  expect(screen.getByText(/interaction:land-soft/)).toBeTruthy()
  expect(decode).toHaveBeenCalledOnce()
  expect(changed).not.toHaveBeenCalled()
})
