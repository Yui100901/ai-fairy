// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PackFairy } from '../appearance/PackFairy'
import { Wardrobe } from './Wardrobe'

const native = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => native)
vi.mock('../appearance/Fairy', () => ({ Fairy: () => <span>内置形象</span> }))

const item = {
  packId: 'one', displayName: '月亮', attribution: '手绘样例', actions: ['idle', 'tired'],
  counts: { idle: 1, tired: 1 }, kinds: ['still'], hasPoster: false, hasAudio: false, regions: [],
  bytes: 3500, warnings: [], inUse: false, canRemove: true, protection: null, lastUsedAt: 5000,
}
const selected = {
  ...item, packId: 'two', warnings: ['已有同名角色。'],
  duplicate: true, maxPacks: 256, maxBytes: 256 * 1024 * 1024,
}
const paint = vi.fn()
const close = vi.fn()
const choose = vi.fn()

beforeEach(() => {
  native.isTauri.mockReturnValue(true)
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'list_packs') return [item]
    if (command === 'preview_pack') return selected
    if (command === 'resolve_pack_action') return {
      resolvedAction: args?.action === 'low' ? 'tired' : args?.action, regions: [], posterAvailable: false, idleStillId: 0,
      candidates: [{ kind: 'still', assetId: args?.action === 'idle' ? 0 : 1 }],
    }
    if (command === 'read_pack_still') return btoa('frame')
    return undefined
  })
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.stubGlobal('devicePixelRatio', 1.5)
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 30, height: 15, close })))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ drawImage: paint, clearRect: vi.fn() } as unknown as CanvasRenderingContext2D)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('uses no local file operations in browser preview', () => {
  native.isTauri.mockReturnValue(false)
  render(<><Wardrobe packId={null} choose={choose} />
    <PackFairy packId="one" petId="codex" pose="idle" size={50} /></>)
  expect(screen.queryByText('本地形象')).toBeNull()
  expect(screen.getByText('内置形象')).toBeTruthy()
  expect(native.invoke).not.toHaveBeenCalled()
})

it('previews one local copy, handles a name collision, and only changes the draft on commit', async () => {
  const submit = vi.fn()
  const busy = vi.fn()
  render(<form onSubmit={submit}><Wardrobe packId={null} choose={choose} onBusy={busy} /></form>)
  await screen.findByLabelText('已导入')
  expect(native.invoke).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('选择文件夹'))
  await screen.findByText('用新版换装')
  expect(native.invoke).toHaveBeenCalledWith('preview_pack', { kind: 'folder' })
  expect(screen.getByText(/同名角色/)).toBeTruthy()
  expect(choose).not.toHaveBeenCalled()
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('read_pack_still', { packId: 'two', assetId: 0 }))
  fireEvent.click(screen.getByText('低额'))
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('resolve_pack_action', { packId: 'two', action: 'low' }))
  expect(native.invoke).toHaveBeenCalledWith('read_pack_still', { packId: 'two', assetId: 1 })
  fireEvent.click(screen.getByText('用新版换装'))
  await waitFor(() => expect(choose).toHaveBeenCalledWith('two'))
  expect(native.invoke).toHaveBeenCalledWith('commit_pack', { packId: 'two' })
  expect(busy.mock.calls).toEqual([[true], [false], [true], [false]])
  expect(submit).not.toHaveBeenCalled()
})

it('surfaces native import failure, keeps the current binding and releases the staged copy', async () => {
  const { unmount } = render(<Wardrobe packId="one" choose={choose} />)
  await screen.findByLabelText('已导入')
  native.invoke.mockResolvedValueOnce({ ...selected, duplicate: false, warnings: [], displayName: '晴天' })
  fireEvent.click(screen.getByText('选择图片'))
  await screen.findByText('导入并选用')
  expect(native.invoke).toHaveBeenCalledWith('preview_pack', { kind: 'image' })
  native.invoke.mockRejectedValueOnce('本地角色空间已满')
  fireEvent.click(screen.getByText('导入并选用'))
  expect((await screen.findByRole('alert')).textContent).toBe('本地角色空间已满')
  expect(choose).not.toHaveBeenCalled()
  unmount()
  expect(native.invoke).toHaveBeenCalledWith('cancel_pack', { packId: 'two' })
})

it('cleans up a late picker after the editor is closed', async () => {
  const view = render(<Wardrobe packId={null} choose={choose} />)
  await screen.findByLabelText('已导入')
  let resolve!: (value: unknown) => void
  native.invoke.mockReturnValueOnce(new Promise(done => { resolve = done }))
  fireEvent.click(screen.getByText('选择图片'))
  view.unmount()
  await act(async () => resolve(selected))
  expect(native.invoke).toHaveBeenCalledWith('cancel_pack', { packId: 'two' })
  expect(choose).not.toHaveBeenCalled()
})

it('requires confirmation to delete an unbound copy and offers no removal for one in use', async () => {
  const removed = vi.fn()
  native.invoke.mockResolvedValueOnce([item, { ...item, packId: 'other', inUse: true }])
  render(<Wardrobe packId={null} choose={choose} onRemoved={removed} />)
  const list = await screen.findByLabelText('已导入')
  fireEvent.change(list, { target: { value: 'other' } })
  expect(screen.queryByText('移除副本')).toBeNull()
  fireEvent.click(screen.getByText('选用此形象'))
  expect(choose).toHaveBeenCalledWith('other')
  fireEvent.change(list, { target: { value: 'one' } })
  fireEvent.click(screen.getByText('移除副本'))
  expect(native.invoke).not.toHaveBeenCalledWith('delete_pack', expect.anything())
  fireEvent.click(screen.getByText('确认移除'))
  await waitFor(() => expect(removed).toHaveBeenCalledWith('one'))
  expect(native.invoke).toHaveBeenCalledWith('delete_pack', { packId: 'one' })
})

it('discards superseded reads, letterboxes at physical resolution and resamples the mask', async () => {
  let resolve!: (value: string) => void
  native.invoke.mockReturnValueOnce(new Promise<string>(done => { resolve = done }))
  const view = render(<PackFairy packId="one" petId="codex" pose="idle" size={100} />)
  const ready = vi.fn()
  view.container.addEventListener('fairy-frame-ready', ready)
  view.rerender(<PackFairy packId="one" petId="codex" pose="tired" size={100} />)
  await waitFor(() => expect(ready).toHaveBeenCalledOnce())
  await act(async () => resolve(btoa('stale')))
  expect(paint).toHaveBeenCalledOnce()
  expect(paint).toHaveBeenCalledWith(expect.anything(), 0, 37.5, 150, 75)
  expect(close).toHaveBeenCalledOnce()
})

it('falls back to built-in drawing if the installed pack disappears', async () => {
  native.invoke.mockRejectedValueOnce('形象不可用')
  render(<PackFairy packId="one" petId="codex" pose="happy" size={150} />)
  await screen.findByText('内置形象')
  expect(paint).not.toHaveBeenCalled()
})

it('retries the next pose after an isolated failure in the same pack', async () => {
  native.invoke.mockRejectedValueOnce('动作不可用')
  const view = render(<PackFairy packId="one" petId="codex" pose="happy" size={150} />)
  await screen.findByText('内置形象')
  view.rerender(<PackFairy packId="one" petId="codex" pose="idle" size={150} />)
  await waitFor(() => expect(paint).toHaveBeenCalledOnce())
  expect(screen.queryByText('内置形象')).toBeNull()
})

it('selects a local species configuration and allows cancelling back to an image without changing the binding', async () => {
  const host = native.invoke.getMockImplementation()!
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'preview_pack' && args?.kind === 'dsh') return { ...selected, kinds: ['video'], hasAudio: true }
    if (command === 'resolve_pack_action' && args?.packId === selected.packId) return {
      resolvedAction: 'idle', posterAvailable: false, idleStillId: null, regions: [],
      candidates: [{ kind: 'video', assetId: 3, hasAudio: true, hasPoster: false }],
    }
    if (command === 'read_pack_media') return new Promise(() => {})
    return host(command, args)
  })
  render(<Wardrobe packId="one" choose={choose} />)
  await screen.findByLabelText('已导入')
  fireEvent.click(screen.getByText('选择视频配置'))
  const listen = await screen.findByLabelText('试听动作音轨（仅本次预览）') as HTMLInputElement
  expect(listen.checked).toBe(false)
  expect(screen.getByText(/无法播放时使用内置形象/)).toBeTruthy()
  fireEvent.click(screen.getByText('取消导入'))
  await screen.findByText('选择图片')
  expect(native.invoke).toHaveBeenCalledWith('cancel_pack', { packId: selected.packId })
  expect(choose).not.toHaveBeenCalled()
})

it('keeps both namesakes without changing the chosen look or deleting anything', async () => {
  render(<Wardrobe packId="one" choose={choose} />)
  await screen.findByLabelText('已导入')
  fireEvent.click(screen.getByText('选择图片'))
  fireEvent.click(await screen.findByText('保留两份'))
  await screen.findByText('选择图片')
  expect(native.invoke).toHaveBeenCalledWith('commit_pack', { packId: 'two' })
  expect(native.invoke).not.toHaveBeenCalledWith('delete_pack', expect.anything())
  expect(choose).not.toHaveBeenCalled()
})

it('shows protected previous looks with a way to release them later', async () => {
  native.invoke.mockResolvedValueOnce([{ ...item, inUse: true, canRemove: false, protection: 'previous' }])
  render(<Wardrobe packId={null} choose={choose} />)
  fireEvent.change(await screen.findByLabelText('已导入'), { target: { value: item.packId } })
  expect(screen.getByText(/保留用于撤销.*另一款内置形象/)).toBeTruthy()
  expect(screen.queryByText('移除副本')).toBeNull()
  expect(screen.getByText('选用此形象')).toBeTruthy()
})

it('sorts eligible copies by last use, protects active, previous and draft selections and keeps the pending import', async () => {
  const packs = [
    { ...item, packId: 'recent', displayName: '小雨' },
    { ...item, packId: 'draft', displayName: '尚未保存' },
    { ...item, packId: 'same' },
    { ...item, packId: 'active', displayName: '使用中', inUse: true, protection: 'active' },
    { ...item, packId: 'extra', displayName: '额外文件', canRemove: false },
    { ...item, packId: 'prior', displayName: '上次形象', inUse: true, protection: 'previous' },
    { ...item, packId: 'old', displayName: '白云', lastUsedAt: 1000 },
  ]
  const host = native.invoke.getMockImplementation()!
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'list_packs') return packs
    if (command === 'preview_pack') return { ...selected, maxBytes: packs.length * item.bytes }
    return host(command, args)
  })
  render(<Wardrobe packId="draft" choose={choose} />)
  await screen.findByLabelText('已导入')
  fireEvent.click(screen.getByText('选择图片'))
  await screen.findByText('本地形象空间不足')
  const choices = screen.getAllByRole('button', { name: /^清理 / })
  expect(choices.map(b => b.getAttribute('aria-label'))).toEqual(['清理 白云 old', '清理 小雨 recent'])
  expect((screen.getByText('用新版换装') as HTMLButtonElement).disabled).toBe(true)
  expect((screen.getByText('保留两份') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: '清理 白云 old' }))
  fireEvent.click(screen.getByText('不清理'))
  expect(native.invoke).not.toHaveBeenCalledWith('delete_pack', expect.anything())
  fireEvent.click(screen.getByRole('button', { name: '清理 白云 old' }))
  fireEvent.click(screen.getByText('确认清理此副本'))
  await waitFor(() => expect(screen.queryByText('本地形象空间不足')).toBeNull())
  expect(native.invoke).toHaveBeenCalledWith('delete_pack', { packId: 'old' })
  expect(native.invoke).not.toHaveBeenCalledWith('cancel_pack', expect.anything())
  expect(choose).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('用新版换装'))
  await waitFor(() => expect(choose).toHaveBeenCalledWith('two'))
  expect(native.invoke.mock.calls.filter(([key]) => key === 'preview_pack')).toHaveLength(1)
})

it('keeps cancellation available when a full library only contains protected items', async () => {
  native.invoke.mockResolvedValueOnce([{ ...item, inUse: true, canRemove: false }])
  render(<Wardrobe packId={null} choose={choose} />)
  await screen.findByLabelText('已导入')
  native.invoke.mockResolvedValueOnce({ ...selected, maxPacks: 1 })
  fireEvent.click(screen.getByText('选择图片'))
  await screen.findByText(/已达到数量上限/)
  expect(screen.getByText(/没有可直接清理的副本/)).toBeTruthy()
  fireEvent.click(screen.getByText('取消导入'))
  await screen.findByText('选择图片')
  expect(native.invoke).not.toHaveBeenCalledWith('delete_pack', expect.anything())
  expect(native.invoke).not.toHaveBeenCalledWith('commit_pack', expect.anything())
})

it('previews a native mixed action one candidate at a time and resets listening when switching', async () => {
  const regions = [{ id: 'head', x: .2, y: .1, width: .6, height: .3 }]
  const candidates = [
    { kind: 'still', assetId: 3, hasAudio: true },
    { kind: 'strip', assetId: 4, hasAudio: true, frameCount: 2, perStrip: 6, fps: 12 },
    { kind: 'video', assetId: 5, hasPoster: true, hasAudio: true },
  ]
  const host = native.invoke.getMockImplementation()!
  native.invoke.mockImplementation(async (name, args) => {
    if (name === 'preview_pack' && args?.kind === 'native') return {
      ...selected, regions, actions: ['idle', 'playing'], counts: { idle: 1, playing: 3 },
      kinds: ['still', 'strip', 'video'], hasAudio: true, hasPoster: true, warnings: ['已跳过未使用的素材。'],
    }
    if (name === 'resolve_pack_action') {
      const playing = args?.action === 'playing'
      return { resolvedAction: playing ? 'playing' : 'idle', regions, posterAvailable: true,
        idleStillId: 3, candidates: playing ? candidates : candidates.slice(0, 1) }
    }
    if (name === 'read_pack_strip') return { png: btoa('strip'), frames: 2 }
    if (name === 'read_pack_media') return new Promise(() => {})
    return host(name, args)
  })
  const { container } = render(<Wardrobe packId={null} choose={choose} />)
  await screen.findByLabelText('已导入')
  fireEvent.click(screen.getByText('选择 fairy.json'))
  const action = await screen.findByLabelText('预览动作') as HTMLSelectElement
  expect(native.invoke).toHaveBeenCalledWith('preview_pack', { kind: 'native' })
  expect(screen.getByText(/静图、精灵图、透明视频/)).toBeTruthy()
  expect(screen.getByText('已跳过未使用的素材。')).toBeTruthy()
  expect(action.options).toHaveLength(15)
  fireEvent.change(action, { target: { value: 'thinking' } })
  await screen.findByText(/没有专属动作，使用“待机”/)
  fireEvent.change(action, { target: { value: 'playing' } })
  const picker = await screen.findByLabelText('候选素材') as HTMLSelectElement
  expect(picker.options).toHaveLength(3)
  const listen = () => screen.getByLabelText(/试听动作音轨/) as HTMLInputElement
  expect(listen().checked).toBe(false)
  fireEvent.click(screen.getByLabelText(/显示热区/))
  await waitFor(() => expect(container.querySelector('[data-region="head"]')).toBeTruthy())
  const outline = container.querySelector('.wardrobe-outlines') as HTMLDivElement
  expect(outline.style.width).toBe('100px')
  expect(outline.style.height).toBe('50px')
  expect(native.invoke).not.toHaveBeenCalledWith('read_pack_media', expect.anything())
  fireEvent.click(listen())
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('read_pack_media', {
    packId: 'two', assetId: 3, audio: true,
  }))
  fireEvent.change(picker, { target: { value: '1' } })
  expect(listen().checked).toBe(false)
  expect(native.invoke).toHaveBeenCalledWith('read_pack_strip', { packId: 'two', assetId: 4, index: 0 })
  fireEvent.change(picker, { target: { value: '2' } })
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('read_pack_media', {
    packId: 'two', assetId: 5, audio: false,
  }))
  expect(listen().checked).toBe(false)
  expect(native.invoke.mock.calls.filter(([cmd, args]) =>
    cmd === 'resolve_pack_action' && args?.action === 'playing')).toHaveLength(1)
  fireEvent.click(screen.getByText('取消导入'))
  await screen.findByText('选择 fairy.json')
  expect(choose).not.toHaveBeenCalled()
})
