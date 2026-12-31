// @vitest-environment jsdom
import { testPng } from '../appearance/pngFixture'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { autoView, type ModelInfo, type PlaybackSettings } from '../appearance/model3d'
import { ClipAudition, clipLabel } from '../appearance/ClipAudition'
import { Preview, type Pack } from './Preview'

const invoke = vi.hoisted(() => vi.fn())
const openScene = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
vi.mock('../appearance/three', () => ({ openScene }))

const model: ModelInfo = {
  type: 'vrm', assetId: 7, view: autoView, clips: { idle: 0, happy: 1 }, expressions: ['happy', 'aa'],
  animations: [{ name: 'Hop', duration: 1 }, { name: 'Hop', duration: 1 }, { name: '', duration: 1.23456 }],
}
const pack: Pack = {
  packId: 'one', displayName: '月亮', attribution: '', actions: ['idle'], counts: { idle: 1 },
  kinds: ['still'], preferred: '3d', model, bytes: 400, warnings: [], regions: [], hasAudio: false, hasPoster: false,
}
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await vi.dynamicImportSettled() })

function localScene() {
  let active = false
  return {
    get animated() { return active },
    update: vi.fn((_action: string, settings?: PlaybackSettings) => { active = typeof settings?.previewClip === 'number' }),
    draw: vi.fn(() => document.createElement('canvas')), dispose: vi.fn(),
    stats: () => ({ contexts: 1, scenes: 1, geometries: 1, textures: 0, animations: +active, clocks: +active,
      estimatedBytes: 512, cachedBytes: 0 }),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.stubGlobal('createImageBitmap', async () => ({ width: 8, height: 8, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  invoke.mockImplementation(async (name, args) => {
    if (name === 'resolve_pack_action') return {
      model, preferred: '3d', candidates: [{ assetId: 0, kind: 'still' }],
      regions: [], posterAvailable: false, resolvedAction: args.action,
    }
    if (name === 'read_pack_model') return new ArrayBuffer(16)
    if (name === 'read_pack_still') return testPng('image')
    throw Error('unexpected call')
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  openScene.mockReset()
  invoke.mockReset()
})

it('auditions unassigned and duplicate clips, stops and resumes standard actions on one preview scene', async () => {
  const first = localScene()
  openScene.mockResolvedValue(first)
  const submit = vi.fn()
  const view = render(<form onSubmit={submit}><Preview pack={pack} size="1 KiB" /></form>)
  await settle()
  const list = screen.getByLabelText('动画片段') as HTMLSelectElement
  expect(Array.from(list.options, option => option.text)).toEqual([
    '#0 · Hop · 1 秒', '#1 · Hop · 1 秒', '#2 · 未命名 · 1.235 秒',
  ])
  expect(screen.getByText('表情 · happy、aa')).toBeTruthy()
  expect(clipLabel(model, 3)).toBe('#3 · 片段不可用')
  fireEvent.change(list, { target: { value: '2' } })
  expect(first.update).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText('点播片段'))
  expect(screen.getByText('VRM · #2 未命名')).toBeTruthy()
  expect(first.update).toHaveBeenLastCalledWith('idle', { packId: 'one', mode: '3d', previewClip: 2 }, false)
  await settle(500)
  expect(first.draw.mock.calls.length).toBeGreaterThan(3)
  fireEvent.click(screen.getByText('停止播放'))
  expect(first.update).toHaveBeenLastCalledWith('idle', expect.objectContaining({ previewClip: null }), false)
  expect(screen.getByText('VRM · 基础姿态')).toBeTruthy()
  const count = first.draw.mock.calls.length
  await settle(1000)
  expect(first.draw).toHaveBeenCalledTimes(count)
  fireEvent.click(screen.getByText('恢复标准动作'))
  expect(screen.getByText('VRM · #0 Hop')).toBeTruthy()
  fireEvent.change(list, { target: { value: '1' } })
  fireEvent.click(screen.getByText('点播片段'))
  expect(screen.getByText('VRM · #1 Hop')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('预览动作'), { target: { value: 'touched' } })
  expect(first.update).toHaveBeenLastCalledWith('touched', expect.objectContaining({ previewClip: undefined }), false)
  expect(openScene).toHaveBeenCalledOnce()
  expect(first.dispose).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(invoke.mock.calls).toEqual([
    ['resolve_pack_action', { packId: 'one', action: 'idle' }],
    ['read_pack_model', { packId: 'one', assetId: 7 }],
  ])
  view.unmount()
  expect(first.dispose).toHaveBeenCalledOnce()
})

it('forgets the audition on mode or pack changes and leaves no clock on close', async () => {
  const [one, two, three] = [localScene(), localScene(), localScene()] as const
  openScene.mockResolvedValueOnce(one).mockResolvedValueOnce(two).mockResolvedValueOnce(three)
  const view = render(<Preview pack={pack} size="1 KiB" />)
  await settle()
  fireEvent.click(screen.getByText('点播片段'))
  fireEvent.click(screen.getByText('预览 2D'))
  await settle()
  expect(screen.queryByText('点播片段')).toBeNull()
  expect(one.dispose).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText('预览 3D'))
  await settle()
  expect(two.update.mock.calls[0]?.[1]?.previewClip).toBeUndefined()
  fireEvent.change(screen.getByLabelText('动画片段'), { target: { value: '2' } })
  fireEvent.click(screen.getByText('点播片段'))
  view.rerender(<Preview pack={{ ...pack, packId: 'two' }} size="1 KiB" />)
  await settle()
  expect(two.dispose).toHaveBeenCalledOnce()
  expect(three.update).toHaveBeenCalledWith('idle', { packId: 'two', mode: '3d', previewClip: undefined }, false)
  expect((screen.getByLabelText('动画片段') as HTMLSelectElement).value).toBe('0')
  fireEvent.click(screen.getByText('点播片段'))
  view.unmount()
  expect(three.dispose).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('offers no nonexistent clips or expression actions', () => {
  render(<ClipAudition model={{ ...model, animations: [] }} value={undefined} onChange={vi.fn()} />)
  expect(screen.getByText('无内嵌动画，可直接显示模型。')).toBeTruthy()
  expect(screen.getByText('表情 · happy、aa')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
})

it('isolates persistent display preferences from mode auditions and reuses the camera and mapping', async () => {
  const scene = localScene()
  openScene.mockResolvedValue(scene)
  const display = { packId: 'one', mode: '2d' as const, lightweight: true,
    view: { ...autoView, yaw: 45 }, clips: { idle: 2 } }
  const mounted = render(<Preview pack={pack} size="1 KiB" display={display} />)
  await settle()
  expect(openScene).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('预览 3D'))
  await settle()
  expect(scene.update).toHaveBeenLastCalledWith('idle', { ...display, mode: '3d' }, false)
  expect(screen.getByText('VRM · #2 未命名')).toBeTruthy()
  expect(display.mode).toBe('2d')
  mounted.rerender(<Preview pack={pack} size="1 KiB" display={{ ...display, packId: 'other' }} />)
  await settle()
  expect(scene.update).toHaveBeenLastCalledWith('idle', { packId: 'one', mode: '3d' }, false)
})
