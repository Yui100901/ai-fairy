// @vitest-environment jsdom
import { testPng } from '../appearance/pngFixture'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Fairy } from '../appearance/Fairy'
import { Wardrobe } from './Wardrobe'
import psychology from '../../schemas/psychology/slow-warmup.json'

const native = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => native)
const builtin = vi.hoisted(() => vi.fn())
vi.mock('../appearance/drawFairy', () => ({ drawFairy: builtin }))

const item = {
  packId: 'one', displayName: '月亮', attribution: '手绘样例', actions: ['idle', 'tired'],
  counts: { idle: 1, tired: 1 }, kinds: ['still'], hasPoster: false, hasAudio: false, regions: [],
  bytes: 3500, warnings: [], inUse: false, canRemove: true, protection: null, lastUsedAt: 5000,
}
const selected = {
  ...item, psychology, packId: 'two', lineCount: 7, lineAudioCount: 1, warnings: ['已有同名角色。'],
  duplicate: true, maxPacks: 256, maxBytes: 256 * 1024 * 1024,
}
const paint = vi.fn()
const close = vi.fn()
const choose = vi.fn()

beforeEach(() => {
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  native.isTauri.mockReturnValue(true)
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'list_packs') return [item]
    if (command === 'preview_pack') return selected
    if (command === 'resolve_pack_action') return {
      resolvedAction: args?.action === 'low' ? 'tired' : args?.action, regions: [], posterAvailable: false, idleStillId: 0,
      candidates: [{ kind: 'still', assetId: args?.action === 'idle' ? 0 : 1 }],
    }
    if (command === 'read_pack_still') return testPng('frame')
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
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  native.isTauri.mockReturnValue(false)
  render(<><Wardrobe packId={null} choose={choose} />
    <Fairy target="test" packId="one" appearance="codex" pose="idle" size={50} /></>)
  expect(screen.queryByText('本地形象')).toBeNull()
  expect(builtin).toHaveBeenCalledOnce()
  expect(native.invoke).not.toHaveBeenCalled()
})

it('previews one local copy, handles a name collision, and only changes the draft on commit', async () => {
  const submit = vi.fn()
  const status = vi.fn()
  render(<form onSubmit={submit}><Wardrobe packId={null} choose={choose} onStatus={status} /></form>)
  await screen.findByLabelText('已导入')
  expect(native.invoke).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('选择文件夹'))
  await screen.findByText('用新版换装')
  expect(screen.getByText('7 句原配台词 · 1 段语音')).toBeTruthy()
  fireEvent.click(screen.getByText('心理配方 · slow-warmup · 修订 1'))
  expect(screen.getByText('builtin v1 · core:thinking、core:playing')).toBeTruthy()
  expect(screen.getByText(/换装不会替换本只性格/)).toBeTruthy()
  expect(native.invoke).toHaveBeenCalledWith('preview_pack', { kind: 'folder' })
  expect(screen.getByText(/同名角色/)).toBeTruthy()
  expect(choose).not.toHaveBeenCalled()
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('read_pack_still', { packId: 'two', assetId: 0 }))
  fireEvent.click(screen.getByText('低额'))
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('resolve_pack_action', { packId: 'two', action: 'low' }))
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('read_pack_still', { packId: 'two', assetId: 1 }))
  fireEvent.click(screen.getByText('用新版换装'))
  await waitFor(() => expect(choose).toHaveBeenCalledWith('two'))
  expect(native.invoke).toHaveBeenCalledWith('commit_pack', { packId: 'two' })
  expect(status.mock.calls).toEqual([
    ['正在选择或检查本地形象，当前形象尚未更换。'], [''],
    ['正在安装并选用形象，保存设置后生效。'], ['正在刷新本地形象…'], [''],
  ])
  expect(submit).not.toHaveBeenCalled()
})

it.each([null, item.packId])('reveals each picker error next to retry without replacing %s', async packId => {
  const scroll = vi.fn()
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
  try {
    const invoke = native.invoke.getMockImplementation()!
    let attempt = 0
    native.invoke.mockImplementation(async (command, args) => {
      if (command === 'list_packs' && !packId) return []
      if (command !== 'preview_pack') return invoke(command, args)
      if (++attempt <= 2) throw '缺少图片'
      return attempt === 3 ? null : selected
    })
    render(<Wardrobe packId={packId} choose={choose} />)
    const pick = screen.getByText('选择 manifest.json')
    const retry = pick.closest('.wardrobe-import')!
    pick.focus()
    for (const n of [1, 2]) {
      fireEvent.click(pick)
      const message = await screen.findByRole('alert')
      expect(message.textContent).toBe('缺少图片')
      expect(retry.parentElement?.nextElementSibling).toBe(message)
      // The alert can be mounted before the effect has scrolled it into view.
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(n))
      expect(scroll.mock.contexts.at(-1)).toBe(message)
      expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ block: 'nearest' }))
      expect(document.activeElement).toBe(pick)
    }
    await act(async () => { fireEvent.click(pick) })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByText('取消导入')).toBeNull()
    fireEvent.click(pick)
    await screen.findByText('取消导入')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(scroll).toHaveBeenCalledTimes(2)
    expect(attempt).toBe(4)
    expect(choose).not.toHaveBeenCalled()
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  }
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
  expect(screen.getByText(/部位标定和规则会保留/)).toBeTruthy()
  fireEvent.click(screen.getByText('确认移除'))
  expect(screen.getByText('正在移除本地副本…').getAttribute('role')).toBe('status')
  await waitFor(() => expect(removed).toHaveBeenCalledWith('one'))
  expect(native.invoke).toHaveBeenCalledWith('delete_pack', { packId: 'one' })
})

it('discards superseded reads, letterboxes at physical resolution and resamples the mask', async () => {
  let resolve!: (value: string) => void
  native.invoke.mockReturnValueOnce(new Promise<string>(done => { resolve = done }))
  const view = render(<Fairy target="test" packId="one" appearance="codex" pose="idle" size={100} />)
  const ready = vi.fn()
  view.container.addEventListener('fairy-frame-ready', ready)
  view.rerender(<Fairy target="test" packId="one" appearance="codex" pose="tired" size={100} />)
  await waitFor(() => expect(ready).toHaveBeenCalledOnce())
  await act(async () => resolve('stale'))
  expect(paint).toHaveBeenCalledOnce()
  expect(paint).toHaveBeenCalledWith(expect.anything(), 0, 37.5, 150, 75)
  expect(close).toHaveBeenCalledOnce()
})

it('falls back to built-in drawing if the installed pack disappears', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  native.invoke.mockRejectedValueOnce('形象不可用')
  render(<Fairy target="test" packId="one" appearance="codex" pose="happy" size={150} />)
  await waitFor(() => expect(builtin).toHaveBeenCalledOnce())
  expect(paint).not.toHaveBeenCalled()
})

it('retries the next pose after an isolated failure in the same pack', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  native.invoke.mockRejectedValueOnce('动作不可用')
  const view = render(<Fairy target="test" packId="one" appearance="codex" pose="happy" size={150} />)
  await waitFor(() => expect(builtin).toHaveBeenCalledOnce())
  view.rerender(<Fairy target="test" packId="one" appearance="codex" pose="idle" size={150} />)
  await waitFor(() => expect(paint).toHaveBeenCalledOnce())
  expect(builtin).toHaveBeenCalledOnce()
  expect(view.container.querySelector('canvas')?.dataset.aspect).toBe('2')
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
  expect(screen.getByText('正在安装本地副本，当前选择保持不变。')).toBeTruthy()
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
  expect(screen.getByText(/部位标定和规则会保留/)).toBeTruthy()
  fireEvent.click(screen.getByText('不清理'))
  expect(native.invoke).not.toHaveBeenCalledWith('delete_pack', expect.anything())
  fireEvent.click(screen.getByRole('button', { name: '清理 白云 old' }))
  fireEvent.click(screen.getByText('确认清理此副本'))
  expect(screen.getByText('正在清理本地副本…')).toBeTruthy()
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
    if (name === 'read_pack_strip') return testPng('strip', 2)
    if (name === 'read_pack_media') return new Promise(() => {})
    return host(name, args)
  })
  const { container } = render(<Wardrobe packId={null} choose={choose} />)
  await screen.findByLabelText('已导入')
  fireEvent.click(screen.getByText('选择 manifest.json'))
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
  await screen.findByText('选择 manifest.json')
  expect(choose).not.toHaveBeenCalled()
})

it('renames an active copy by id, survives a reordered list and keeps namesakes and the profile separate', async () => {
  const host = native.invoke.getMockImplementation()!
  const current = { ...item, packId: 'first-123456', inUse: true, protection: 'active', canRemove: false }
  const other = { ...item, packId: 'other-123456', displayName: '晴天' }
  const status = vi.fn()
  const submit = vi.fn()
  let renamed = false
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'list_packs') return renamed
      ? [other, { ...current, displayName: '晴天' }] : [current, other]
    if (command === 'rename_pack') {
      renamed = true
      return
    }
    return host(command, args)
  })
  render(<form onSubmit={submit}>
    <label>昵称<input defaultValue="小白" /></label>
    <Wardrobe packId={current.packId} choose={choose} onStatus={status} />
  </form>)
  const list = await screen.findByLabelText('已导入') as HTMLSelectElement
  fireEvent.click(screen.getByText('重命名'))
  const input = screen.getByLabelText('形象名称') as HTMLInputElement
  expect(input.value).toBe('月亮')
  expect((screen.getByText('保存名称') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(input, { target: { value: '  晴天  ' } })
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false)
  await screen.findByText('形象已重命名为“晴天”。')
  expect(native.invoke).toHaveBeenCalledWith('rename_pack', { packId: current.packId, name: '晴天' })
  expect(Array.from(list.options, o => o.text).slice(1)).toEqual(['other-123456 · 晴天', 'first-123456 · 晴天'])
  expect(list.value).toBe(current.packId)
  expect(screen.getByRole('group', { name: '晴天预览' })).toBeTruthy()
  expect(screen.getByText(/已选 first-123456 · 晴天/)).toBeTruthy()
  expect((screen.getByLabelText('昵称') as HTMLInputElement).value).toBe('小白')
  expect(status.mock.calls).toEqual([['正在重命名本地形象…'], ['正在刷新本地形象…'], ['']])
  expect(submit).not.toHaveBeenCalled()
  expect(choose).not.toHaveBeenCalled()
  expect(screen.queryByText('移除副本')).toBeNull()
})

it('validates Unicode names, cancels without a write and preserves the draft after a failed rename', async () => {
  const host = native.invoke.getMockImplementation()!
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'rename_pack') throw '本地副本暂不可写。'
    return host(command, args)
  })
  render(<Wardrobe packId={null} choose={choose} />)
  const list = await screen.findByLabelText('已导入') as HTMLSelectElement
  fireEvent.change(list, { target: { value: item.packId } })
  fireEvent.click(screen.getByText('重命名'))
  const input = screen.getByLabelText('形象名称')
  for (const value of ['  ', '\u200b', 'a\u0001b', '🌙'.repeat(97)]) {
    fireEvent.change(input, { target: { value } })
    expect((screen.getByText('保存名称') as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('1–96')
    fireEvent.keyDown(input, { key: 'Enter' })
  }
  fireEvent.change(input, { target: { value: '🌙'.repeat(96) } })
  expect((screen.getByText('保存名称') as HTMLButtonElement).disabled).toBe(false)
  expect(fireEvent.keyDown(input, { key: 'Escape' })).toBe(false)
  expect(native.invoke).not.toHaveBeenCalledWith('rename_pack', expect.anything())
  fireEvent.click(screen.getByText('重命名'))
  fireEvent.change(screen.getByLabelText('形象名称'), { target: { value: '新名字' } })
  fireEvent.click(screen.getByText('保存名称'))
  expect((await screen.findByRole('alert')).textContent).toBe('本地副本暂不可写。')
  expect((screen.getByLabelText('形象名称') as HTMLInputElement).value).toBe('新名字')
  expect(list.selectedOptions[0]?.text).toContain('月亮')
  fireEvent.click(screen.getByText('取消重命名'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(choose).not.toHaveBeenCalled()
})

it('exports a protected previous copy, releases the picker lock on cancel or failure and keeps the selection', async () => {
  const host = native.invoke.getMockImplementation()!
  const previous = { ...item, packId: 'prior', inUse: true, protection: 'previous', canRemove: false }
  let cancel!: () => void
  const picker = vi.fn().mockImplementationOnce(() => new Promise(done => { cancel = () => done(null) }))
    .mockRejectedValueOnce('导出目录不可写。').mockResolvedValueOnce('AI-Fairy-2')
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'list_packs') return [item, previous]
    if (command === 'export_pack') return picker(args)
    return host(command, args)
  })
  const status = vi.fn()
  render(<Wardrobe packId={item.packId} choose={choose} onStatus={status} />)
  const list = await screen.findByLabelText('已导入') as HTMLSelectElement
  fireEvent.change(list, { target: { value: previous.packId } })
  await screen.findByRole('group', { name: '月亮预览' })
  expect(screen.getByText(/子文件夹.*manifest.json.*本地副本/)).toBeTruthy()
  const button = screen.getByText('导出角色包')
  fireEvent.click(button)
  expect(button.matches(':disabled')).toBe(true)
  expect(screen.getByText('重命名').matches(':disabled')).toBe(true)
  expect(list.matches(':disabled')).toBe(true)
  expect(picker).toHaveBeenCalledExactlyOnceWith({ packId: 'prior', libraryId: 'none', modules: {} })
  await act(async () => cancel())
  expect(screen.getByText('已取消导出。')).toBeTruthy()
  expect(native.invoke.mock.calls.map(([cmd]) => cmd).filter(cmd => ![
    'list_packs', 'resolve_pack_action', 'read_pack_still',
  ].includes(cmd))).toEqual(['export_pack'])
  fireEvent.click(button)
  expect((await screen.findByRole('alert')).textContent).toBe('导出目录不可写。')
  expect(button.matches(':disabled')).toBe(false)
  fireEvent.click(button)
  await screen.findByText('已导出到新文件夹“AI-Fairy-2”。')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(picker).toHaveBeenCalledTimes(3)
  expect(list.value).toBe('prior')
  expect(screen.getByText(/已选 one · 月亮/)).toBeTruthy()
  expect(choose).not.toHaveBeenCalled()
  expect(status.mock.calls).toEqual(Array(3).fill([['正在选择导出位置或导出角色包…'], ['']]).flat())
})

it('distinguishes namesakes with the same short id during cleanup and confirmation', async () => {
  const packs = ['one-123456', 'two-123456'].map(packId => ({ ...item, packId, displayName: '小雨' }))
  native.invoke.mockResolvedValueOnce(packs)
  render(<Wardrobe packId={null} choose={choose} />)
  await screen.findByLabelText('已导入')
  native.invoke.mockResolvedValueOnce({ ...selected, maxPacks: 2 })
  fireEvent.click(screen.getByText('选择图片'))
  const first = await screen.findByRole('button', { name: '清理 小雨 one-123456' })
  expect(screen.getByRole('button', { name: '清理 小雨 two-123456' })).toBeTruthy()
  fireEvent.click(first)
  expect(screen.getByText(/移除“小雨 · one-123456”/)).toBeTruthy()
})

it('installs without changing a binding and prevents sharing dangling behavior references', async () => {
  const host = native.invoke.getMockImplementation()!
  const pack = {
    ...selected, duplicate: false, warnings: [], persona: { style: '轻声' },
    behavior: { events: { head: { action: 'happy', lineIds: ['hello'] } } },
  }
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'preview_pack') return pack
    if (command === 'list_packs') return [item, pack]
    if (command === 'export_pack') return 'AI-Fairy-3'
    return host(command, args)
  })
  render(<Wardrobe packId="one" choose={choose} />)
  await screen.findByLabelText('已导入')
  fireEvent.click(screen.getByText('选择 manifest.json'))
  await screen.findByText('仅安装')
  expect(screen.getByText(/公开人设模板 · 1 项/)).toBeTruthy()
  expect(screen.getByText(/轻声/)).toBeTruthy()
  expect(screen.getByText(/hello · 冷却 0 秒/)).toBeTruthy()
  fireEvent.click(screen.getByText('仅安装'))
  await screen.findByLabelText('分享台词与语音')
  expect(native.invoke).toHaveBeenCalledWith('commit_pack', { packId: 'two' })
  expect(choose).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('分享台词与语音'), { target: { value: 'none' } })
  expect(screen.getByText('导出角色包').matches(':disabled')).toBe(true)
  expect(screen.getByRole('alert').textContent).toContain('引用了台词')
  fireEvent.click(screen.getByLabelText('作者行为'))
  fireEvent.click(screen.getByText('导出角色包'))
  await screen.findByText(/已导出到新文件夹/)
  expect(native.invoke).toHaveBeenCalledWith('export_pack', {
    packId: 'two', libraryId: 'none', modules: { persona: pack.persona },
  })
})

const importedModel = {
  assetId: 4, title: 'Block Pilot', authors: ['离线样例作者'], license: '仅本机预览',
  type: 'vrm', version: '1.0', view: { yaw: 0, zoom: 1, x: 0, y: 0 },
  clips: { touched: 0 }, animations: [{ name: 'Hop', duration: 1.5 }], expressions: ['happy'],
}

it('previews a model with no 2D candidates, shows its terms and leaves the binding alone on install', async () => {
  const pack = { ...selected, duplicate: false, model: importedModel, kinds: [], actions: [], counts: {} }
  let installed = false
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'list_packs') return installed ? [item, pack] : [item]
    if (command === 'preview_pack') return pack
    if (command === 'resolve_pack_action') return {
      resolvedAction: args?.action, regions: [], posterAvailable: false, candidates: [], model: importedModel,
    }
    if (command === 'read_pack_model') throw Error('/private/blocked.vrm')
    if (command === 'commit_pack') installed = true
  })
  render(<Wardrobe packId="one" choose={choose} />)
  fireEvent.click(await screen.findByText('选择 GLB / VRM'))
  expect(await screen.findByText(/VRM 1.0 · Block Pilot/)).toBeTruthy()
  expect(native.invoke).toHaveBeenCalledWith('preview_pack', { kind: 'model' })
  expect(screen.getByText('仅本机预览')).toBeTruthy()
  expect(screen.getByText(/模型作者 · 离线样例作者/)).toBeTruthy()
  expect(screen.getByText(/表情 · happy/)).toBeTruthy()
  expect(screen.getByText(/Hop · 1.5 秒/)).toBeTruthy()
  fireEvent.click(await screen.findByText('重试三维预览'))
  await waitFor(() => expect(native.invoke.mock.calls.filter(([name]) => name === 'read_pack_model')).toHaveLength(2))
  expect(screen.queryByText(/private/)).toBeNull()
  expect(screen.queryByText(/试听动作音轨/)).toBeNull()
  fireEvent.click(screen.getByText('仅安装'))
  await screen.findByText('选用此形象')
  expect(native.invoke).toHaveBeenCalledWith('commit_pack', { packId: pack.packId })
  expect(choose).not.toHaveBeenCalled()
  expect(screen.queryByText(/导出形象包/)).toBeNull()
  expect(native.invoke.mock.calls.every(([name]) => [
    'list_packs', 'preview_pack', 'resolve_pack_action', 'read_pack_model', 'commit_pack',
  ].includes(name))).toBe(true)
})

it('previews a mixed pack in its preferred mode and switches locally without changing the pet', async () => {
  const pack = { ...selected, model: importedModel, preferred: '2d', hasPoster: true }
  native.invoke.mockImplementation(async command => {
    if (command === 'list_packs') return [item]
    if (command === 'preview_pack') return pack
    if (command === 'resolve_pack_action') return {
      resolvedAction: 'idle', regions: [], posterAvailable: true, model: importedModel, preferred: '2d',
      candidates: [{ kind: 'still', assetId: 0 }],
    }
    if (command === 'read_pack_still') return testPng('frame')
  })
  render(<Wardrobe packId="one" choose={choose} />)
  fireEvent.click(await screen.findByText('选择文件夹'))
  await waitFor(() => expect(paint).toHaveBeenCalled())
  expect(native.invoke.mock.calls.some(([name]) => name === 'read_pack_model')).toBe(false)
  fireEvent.click(screen.getByText('预览 3D'))
  await waitFor(() => expect(native.invoke).toHaveBeenCalledWith('read_pack_model', { packId: 'two', assetId: 4 }))
  fireEvent.click(screen.getByText('预览 2D'))
  expect(await screen.findByText('静图')).toBeTruthy()
  fireEvent.click(screen.getByText('取消导入'))
  await screen.findByText('选择文件夹')
  expect(choose).not.toHaveBeenCalled()
  expect(native.invoke.mock.calls.some(([name]) => name === 'commit_pack')).toBe(false)
})

it('separates duet slots from standard action counts and previews exact material', async () => {
  native.invoke.mockResolvedValueOnce([{
    ...item, actions: ['idle', 'duet-snack'], counts: { idle: 1, 'duet-snack': 1 },
  }])
  render(<Wardrobe packId="one" choose={choose} />)
  const picker = await screen.findByLabelText('预览动作') as HTMLSelectElement
  expect(screen.getByText(/1 \/ 15 个动作 · 双宠动作 1 项/)).toBeTruthy()
  expect(picker.options).toHaveLength(16)
  fireEvent.change(picker, { target: { value: 'duet-snack' } })
  await screen.findByLabelText('偷吃零食被抓住预览')
  expect(native.invoke).toHaveBeenCalledWith('resolve_pack_action', { packId: 'one', action: 'duet-snack' })
  expect(native.invoke).not.toHaveBeenCalledWith('read_pack_media', expect.anything())
})
