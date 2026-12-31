// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AnimationClip, DoubleSide, Group, Mesh, MeshBasicMaterial, NumberKeyframeTrack, PlaneGeometry } from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { autoView, type ModelInfo } from '../../appearance/model3d'
import { loadModel } from '../../appearance/modelPlayer'
import { stage } from '../../appearance/three/stage'
import type { SpatialZone } from '../../appearance/spatial'
import type { VisionCandidate } from '../vision/client'
import { SpatialEditor, type SpatialEditorProps, type SpatialVision } from './SpatialEditor'

vi.mock('../../appearance/modelPlayer', () => ({ loadModel: vi.fn() }))

const model: ModelInfo = { assetId: 0, type: 'glb', view: autoView, clips: {}, expressions: [],
  animations: [{ name: 'Wave', duration: 1 }] }
const hand: SpatialZone = { id: 'hand', partId: 'hand-left', target: 'node:LeftHand', priority: 80,
  base: 'body', accepts: ['touch'] }
const change = vi.fn(), hit = vi.fn(), capture = vi.fn(), pose = vi.fn()
const drawImage = vi.fn(), seek = vi.fn(), dispose = vi.fn()
const ellipse = vi.fn(), rect = vi.fn(), lineTo = vi.fn()
const drawn = vi.fn(() => document.createElement('canvas')), rotate = vi.fn()
let alpha = 255

// The only replacement is WebGL presentation and native asset loading. The
// stage, animated target, camera, offline discovery and picker are real.
beforeEach(() => {
  alpha = 255
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(), drawImage, getImageData: () => ({ data: [0, 0, 0, alpha] }),
    beginPath: vi.fn(), stroke: vi.fn(), fill: vi.fn(), setLineDash: vi.fn(),
    arc: vi.fn(), ellipse, rect, moveTo: vi.fn(), lineTo,
  } as unknown as CanvasRenderingContext2D)
  vi.mocked(loadModel).mockImplementation(async (_pack, _model, _revision, _fail, signal, opening) => {
    const palm = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ side: DoubleSide }))
    palm.name = 'LeftHand'
    const scene = new Group().add(palm)
    const animations = [new AnimationClip('Wave', 1, [new NumberKeyframeTrack('LeftHand.position[x]', [0, 1], [0, .4])])]
    const subject = stage({ scene, animations } as GLTF, model, undefined, opening === 'inspect' ? 'inspect' : opening?.()?.view)
    signal.addEventListener('abort', () => {
      subject.dispose()
      palm.geometry.dispose()
      palm.material.dispose()
      dispose()
    }, { once: true })
    return {
      ...subject, draw: drawn,
      update(...args) { rotate(args[1]?.view?.yaw); subject.update(...args) },
      seek(sample) { seek(sample); subject.seek(sample) },
      stats: () => ({ scenes: 1, contexts: 1, animations: 0, clocks: 0, geometries: 1, textures: 0,
        estimatedBytes: 32, cachedBytes: 0 }),
    }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function Host({ zones: initial = [], ...props }: Partial<SpatialEditorProps>) {
  const [zones, setZones] = useState(initial)
  return <SpatialEditor packId="demo" revision="model-r1" model={model} zones={zones} onHit={hit}
    onChange={next => { change(next); setZones(next) }} {...props} />
}

const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: string | RegExp) => fireEvent.click(button(name))
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const set = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const ready = () => act(async () => { await Promise.resolve() })

it('reviews a local suggestion, trials without committing, locks and edits only on confirmation', async () => {
  const pending = vi.fn()
  const view = render(<Host onPendingChange={pending} />)
  await ready()
  expect(loadModel).toHaveBeenCalledWith('demo', model, 'model-r1', expect.any(Function), expect.any(AbortSignal), 'inspect')
  click('离线识别')
  click(/核对 左手/)
  expect(pending).toHaveBeenLastCalledWith(true)
  expect(field('部位编号').value).toBe('hand-left')
  click('试触三维模型')
  expect(hit).toHaveBeenLastCalledWith(expect.objectContaining({ partId: 'hand-left' }))
  expect(change).not.toHaveBeenCalled()
  fireEvent.click(field('抓取'))
  click('加入草稿')
  expect(pending).toHaveBeenLastCalledWith(false)
  expect(change).toHaveBeenLastCalledWith([{ ...hand, id: 'spatial-1', accepts: ['touch', 'grip'] }])
  expect(screen.getByText(/没有新增候选/)).toBeTruthy()
  click('锁定本条')
  expect(button('移除绑定').disabled).toBe(true)
  expect(field('部位编号').closest('fieldset')?.disabled).toBe(true)
  click('解锁本条')
  set('优先级', '256')
  expect(button('应用修改').disabled).toBe(true)
  expect(screen.getByRole('alert').textContent).toContain('优先级')
  click('放弃改动')
  expect(field('优先级').value).toBe('80')
  set('部位编号', 'hand-special')
  click('应用修改')
  expect(change).toHaveBeenCalledTimes(2)
  expect(change.mock.lastCall![0][0].partId).toBe('hand-special')
  click('移除绑定')
  expect(change).toHaveBeenLastCalledWith([])
  view.unmount()
  expect(dispose).toHaveBeenCalledOnce()
  expect(loadModel).toHaveBeenCalledOnce()
})

it('keeps generated zone IDs unique across flat and spatial bindings', async () => {
  render(<Host zones={[{ ...hand, id: 'spatial-2' }]} reservedIds={['spatial-1', 'spatial-3']} />)
  await ready()
  click('手工新增')
  click('加入草稿')
  expect(change.mock.lastCall![0].map((z: SpatialZone) => z.id)).toEqual(['spatial-2', 'spatial-4'])
})

it('discards transparent picks and binds a local capsule from a visible point', async () => {
  const view = render(<Host />)
  await ready()
  alpha = 0
  click('试触三维模型')
  expect(hit).toHaveBeenCalledWith(undefined)
  click('点选加球')
  click('点选模型表面添加球体')
  expect(screen.getByRole('status').textContent).toContain('没有选中')
  alpha = 255
  click('点选模型表面添加球体')
  expect(field('绑定目标').value).toBe('node:LeftHand')
  expect(field('偏移 X').value).toBe('0')
  set('匹配方式', 'capsule')
  set('半径', '0')
  expect(button('加入草稿').disabled).toBe(true)
  set('半径', '0.1')
  set('圆柱半高', '0.3')
  set('旋转 Z (°)', '-45')
  set('部位编号', 'hand-left')
  lineTo.mockClear()
  fireEvent.click(field('显示骨架'))
  expect(view.container.querySelectorAll('canvas')).toHaveLength(2)
  expect(lineTo.mock.calls.length).toBeGreaterThanOrEqual(4 * 32)
  click('试触三维模型')
  expect(screen.getByRole('status').textContent).toContain('局部体积')
  click('加入草稿')
  expect(change.mock.lastCall![0][0]).toMatchObject({ target: 'node:LeftHand', partId: 'hand-left',
    volume: { shape: 'capsule', size: [.1, .3, expect.any(Number)], rotation: [0, 0, -45] } })
})

it('copies a clean paused cardinal view and displays AI projections only at the matching pose', async () => {
  const view = render(<Host onCapture={capture} onPoseChange={pose} hints={[{
    view: 'left', partId: 'hand-left', clip: 0, elapsedMs: 420, shape: 'ellipse',
    x: .3, y: .1, width: .2, height: .4,
  }]} />)
  await ready()
  fireEvent.click(field('显示骨架'))
  expect(ellipse).not.toHaveBeenCalled()
  set('旋转视角', '21')
  expect(button('选择正侧背面后截取').disabled).toBe(true)
  fireEvent.click(screen.getByText(/核对视角候选/))
  click(/左手 .*左侧 .*420 ms/)
  expect(ellipse).toHaveBeenCalled()
  expect(pose).toHaveBeenCalledWith(0, 420)
  expect(seek).toHaveBeenLastCalledWith({ elapsedMs: 420 })
  expect(capture).not.toHaveBeenCalled()
  click('截取左侧干净视图')
  expect(capture).toHaveBeenCalledWith({ canvas: expect.any(HTMLCanvasElement), view: 'left', clip: 0, elapsedMs: 420 })
  const canvas = view.container.querySelector('canvas')
  expect(drawImage).toHaveBeenLastCalledWith(canvas, 0, 0)
  expect(capture.mock.lastCall![0].canvas).not.toBe(canvas)
  expect(drawImage).not.toHaveBeenCalledWith(view.container.querySelector('canvas[aria-hidden]'), 0, 0)
  ellipse.mockClear()
  set('动画进度（毫秒）', '421')
  expect(ellipse).not.toHaveBeenCalled()
  expect(change).not.toHaveBeenCalled()
  expect(loadModel).toHaveBeenCalledOnce()
})

const projection: VisionCandidate = {
  action: 'idle', frame: 0, view: 'left', partId: 'hand-left', shape: 'ellipse', base: 'body',
  x: .2, y: .3, width: .25, height: .1, confidence: .9, uncertain: false,
  suggestion: { action: 'happy', emotion: 'joy', line: '击个掌吧' },
}

it('lazily captures clean cardinal views from the active stage and restores its pose even on a copy error', async () => {
  const notify = vi.fn<(session?: SpatialVision) => void>()
  const view = render(<Host zones={[hand]} onVisionChange={notify} />)
  await ready()
  const idle = notify.mock.lastCall![0]!
  expect(idle.frames.map(({ view, action, frame }) => [view, action, frame])).toEqual(
    ['front', 'left', 'right', 'back'].map(side => [side, 'idle', 0]))
  expect(drawn).toHaveBeenCalledOnce()
  set('检查姿势', '0')
  set('动画进度（毫秒）', '420')
  const active = notify.mock.lastCall![0]!
  expect(active.revision).toBeGreaterThan(idle.revision)
  expect(active.frames.every(f => f.action === 'clip-0' && f.frame === 420)).toBe(true)
  set('旋转视角', '31')
  fireEvent.click(field('显示骨架'))
  expect(notify.mock.lastCall![0]).toBe(active)
  rotate.mockClear()
  drawImage.mockClear()
  drawn.mockClear()
  seek.mockClear()
  const copies = await Promise.all(active.frames.map(f => f.capture()))
  expect(new Set(copies).size).toBe(4)
  expect(copies.every(c => c.width === 512 && c.height === 512 && !view.container.contains(c))).toBe(true)
  expect(rotate.mock.calls.flat()).toEqual([0, 31, -90, 31, 90, 31, 180, 31])
  expect(seek.mock.calls.flat()).toEqual(Array(8).fill({ elapsedMs: 420 }))
  expect(drawImage).toHaveBeenCalledTimes(4)
  copies.forEach((_, i) => expect(drawImage).toHaveBeenNthCalledWith(i + 1, drawn.mock.results[i * 2]!.value, 0, 0))
  drawImage.mockImplementationOnce(() => { throw Error('copy failed') })
  expect(active.frames[1]!.capture).toThrow('copy failed')
  expect(rotate).toHaveBeenLastCalledWith(31)
  expect(field('旋转视角').value).toBe('31')
  click('试触三维模型')
  expect(hit).toHaveBeenLastCalledWith(hand)
  expect(loadModel).toHaveBeenCalledOnce()
  expect(change).not.toHaveBeenCalled()
})

it('accepts only captured views of this pose as temporary overlays, with no binding or rule changes', async () => {
  const notify = vi.fn<(session?: SpatialVision) => void>()
  render(<Host onVisionChange={notify} onPoseChange={pose} />)
  await ready()
  const active = notify.mock.lastCall![0]!
  await active.frames[1]!.capture()
  act(() => active.onApply([projection, { ...projection, view: 'front' }, { ...projection, view: 'flat' },
    { ...projection, frame: 1 }, { ...projection, action: 'clip-0' }, { ...projection, x: .85 },
    { ...projection, y: NaN }, { ...projection, width: .001 }, { ...projection, partId: 'node:LeftHand' }]))
  expect(screen.getByText('核对视角候选 · 1')).toBeTruthy()
  expect(ellipse).not.toHaveBeenCalled()
  click(/左手 .*左侧 .*击个掌吧/)
  expect(ellipse).toHaveBeenCalledWith(.325 * 512, .35 * 512, .125 * 512, .05 * 512, 0, 0, Math.PI * 2)
  expect(pose).not.toHaveBeenCalled()
  expect(notify).toHaveBeenCalledOnce()
  act(() => active.onApply([projection, { ...projection, partId: 'body', shape: 'rect' }]))
  expect(screen.getByText('核对视角候选 · 2')).toBeTruthy()
  rect.mockClear()
  ellipse.mockClear()
  click(/身体 .*左侧/)
  expect(rect).toHaveBeenCalled()
  expect(ellipse).not.toHaveBeenCalled()
  click(/身体 .*左侧/)
  expect(ellipse).toHaveBeenCalled()
  click('清除临时投影')
  expect(screen.queryByText(/核对视角候选/)).toBeNull()
  expect(screen.getByText(/还没有绑定/)).toBeTruthy()
  expect(change).not.toHaveBeenCalled()
  expect(hit).not.toHaveBeenCalled()
})

it('keeps all reviewed views of the same parts, including uncertain areas, outside the 64 binding limit', async () => {
  const notify = vi.fn<(session?: SpatialVision) => void>()
  render(<Host onVisionChange={notify} />)
  await ready()
  const active = notify.mock.lastCall![0]!
  await Promise.all(active.frames.map(f => f.capture()))
  const parts = ['head', 'crown', 'ear-left', 'ear-right', 'body', 'chest', 'arm-left', 'arm-right',
    'hand-left', 'hand-right', 'leg-left', 'leg-right', 'foot-left', 'foot-right', 'tail', 'bag', 'prop']
  act(() => active.onApply(active.frames.flatMap(({ view }) => parts.map(partId => ({
    ...projection, view, partId, uncertain: partId === 'tail', suggestion: undefined,
  })))))
  expect(screen.getByText('核对视角候选 · 68')).toBeTruthy()
  expect(screen.getAllByText(/不确定/)).toHaveLength(4)
  expect(change).not.toHaveBeenCalled()
})

it('revokes stale frame access and replies on draft, owner, time, playback, read-only and unmount changes', async () => {
  const notify = vi.fn<(session?: SpatialVision) => void>()
  const editor = (owner: string, revision: number, disabled = false) =>
    <Host onVisionChange={s => notify(s)} visionOwner={owner} visionRevision={revision} disabled={disabled} />
  const view = render(editor('first', 1))
  await ready()
  const session = () => notify.mock.lastCall![0]!
  const first = session()
  await first.frames[1]!.capture()
  act(() => first.onApply([projection]))
  expect(screen.getByText(/核对视角候选/)).toBeTruthy()
  view.rerender(editor('first', 1))
  expect(session()).toBe(first)
  view.rerender(editor('first', 2))
  const updated = session()
  expect(updated.revision).toBeGreaterThan(first.revision)
  expect(first.frames[1]!.capture).toThrow(/重新预览/)
  expect(loadModel).toHaveBeenCalledOnce()
  expect(screen.queryByText(/核对视角候选/)).toBeNull()
  await updated.frames[1]!.capture()
  view.rerender(editor('second', 2))
  expect(updated.frames[1]!.capture).toThrow(/重新预览/)
  await ready()
  expect(loadModel).toHaveBeenCalledTimes(2)
  expect(session().revision).toBeGreaterThan(updated.revision)
  act(() => updated.onApply([projection]))
  expect(screen.queryByText(/核对视角候选/)).toBeNull()
  set('检查姿势', '0')
  const start = session()
  set('动画进度（毫秒）', '84')
  expect(start.frames[0]!.capture).toThrow(/重新预览/)
  const moved = session()
  click('播放')
  expect(session()).toBeUndefined()
  expect(moved.frames[0]!.capture).toThrow(/重新预览/)
  click('暂停')
  const paused = session()
  view.rerender(editor('second', 2, true))
  expect(session()).toBeUndefined()
  expect(paused.frames[0]!.capture).toThrow(/重新预览/)
  view.rerender(editor('second', 2))
  const last = session()
  view.unmount()
  expect(session()).toBeUndefined()
  expect(last.frames[0]!.capture).toThrow(/重新预览/)
  expect(change).not.toHaveBeenCalled()
})

it('pauses a silent clip when hidden and releases the model on a revision change', async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const view = render(<Host onCapture={capture} zones={[hand]} />)
  await ready()
  set('检查姿势', '0')
  click('播放')
  expect(button('暂停后截取').disabled).toBe(true)
  act(() => vi.advanceTimersByTime(83))
  expect(field('动画进度（毫秒）').value).toBe('83')
  hidden.mockReturnValue(true)
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  act(() => vi.advanceTimersByTime(5000))
  expect(field('动画进度（毫秒）').value).toBe('83')
  hidden.mockReturnValue(false)
  set('部位编号', 'draft')
  view.rerender(<Host revision="model-r2" zones={[hand]} />)
  await ready()
  expect(dispose).toHaveBeenCalledOnce()
  expect(loadModel).toHaveBeenCalledTimes(2)
  expect(field('部位编号').value).toBe('hand-left')
  expect(capture).not.toHaveBeenCalled()
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('marks stale references, makes root volume mandatory and enforces the 64 binding limit', async () => {
  const zones = Array.from({ length: 64 }, (_, i) => ({ ...hand, id: 'id-' + i, target: 'node:missing' }))
  render(<Host zones={zones} />)
  await ready()
  expect(button('手工新增').disabled).toBe(true)
  expect(button('点选加球').disabled).toBe(true)
  expect(screen.getByText(/原节点已失效/)).toBeTruthy()
  set('绑定目标', 'root')
  expect(field('匹配方式').value).toBe('sphere')
  expect((screen.getByRole('option', { name: '可见表面' }) as HTMLOptionElement).disabled).toBe(true)
  expect(change).not.toHaveBeenCalled()
  click('应用修改')
  expect(change.mock.lastCall![0]).toHaveLength(64)
  expect(change.mock.lastCall![0][0].target).toBe('root')
})

it('distinguishes a rejected native model handle from WebGL failures', async () => {
  vi.mocked(loadModel).mockRejectedValueOnce('模型已更换，请重新预检。')
  render(<Host />)
  await ready()
  expect(screen.getByRole('alert').textContent).toContain('模型已更换')
  expect(screen.getByRole('alert').textContent).not.toContain('WebGL')
  expect(change).not.toHaveBeenCalled()
})

it('sanitizes load errors, waits for explicit retry and keeps read-only configuration intact', async () => {
  vi.mocked(loadModel).mockRejectedValueOnce(Error('private-model-path'))
  render(<Host zones={[hand]} disabled />)
  await ready()
  expect(screen.getByRole('alert').textContent).not.toContain('private-model-path')
  expect(loadModel).toHaveBeenCalledOnce()
  click('重试加载模型')
  await ready()
  expect(button('手工新增').disabled).toBe(true)
  expect(button('移除绑定').disabled).toBe(true)
  expect(field('部位编号').closest('fieldset')?.disabled).toBe(true)
  expect(change).not.toHaveBeenCalled()
})

it('drops an unconfirmed local edit when its parent undoes or restores author data', async () => {
  const saved = [hand]
  const edit = (zones: SpatialZone[]) =>
    <SpatialEditor packId="demo" model={model} zones={zones} onChange={change} />
  const view = render(edit(saved))
  await ready()
  set('部位编号', 'pending')
  view.rerender(edit([{ ...hand, partId: 'arm-left' }]))
  expect(field('部位编号').value).toBe('arm-left')
  view.rerender(edit(saved))
  expect(field('部位编号').value).toBe('hand-left')
  expect(screen.queryByText('应用修改')).toBeNull()
  expect(change).not.toHaveBeenCalled()
})
