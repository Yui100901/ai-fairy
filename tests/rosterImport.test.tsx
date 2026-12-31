// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import { autoView } from '../src/appearance/model3d'
import type { Desktop } from '../src/desktop'
import { Editor } from '../src/profiles/Editor'
import { defaults, type ProfileApi } from '../src/profiles/model'
import { studioApi } from '../src/studio/api'
import type { Pack } from '../src/wardrobe/Preview'

const native = vi.hoisted(() => ({ isTauri: vi.fn(), invoke: vi.fn() }))
const openScene = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => native)
vi.mock('../src/appearance/three', () => ({ openScene }))
vi.mock('../src/appearance/drawFairy', () => ({ drawFairy: vi.fn() }))
vi.mock('../src/voice/components', () => ({ VoiceComponents: () => null }))
vi.mock('../src/diagnostics/Diagnostics', () => ({ Diagnostics: () => null }))

function sample(type: 'glb' | 'vrm'): Pack {
  return {
    packId: type, displayName: type === 'glb' ? '飞鱼' : '月亮', attribution: '', bytes: 200,
    actions: [], counts: {}, kinds: [], regions: [], warnings: [], hasAudio: false, hasPoster: false,
    model: { type, assetId: 0, view: autoView, clips: {}, animations: [], expressions: [],
      title: type.toUpperCase(), authors: ['本地测试'], license: '不分享' },
  }
}
const glb = sample('glb'), vrm = sample('vrm')

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  native.isTauri.mockReturnValue(true)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  native.invoke.mockReset()
  openScene.mockReset()
})

function desktop(two = false) {
  let snapshot = defaults()
  snapshot.pets = two ? snapshot.pets.map(p => ({ ...p, packId: glb.packId })) : []
  const installed: Pack[] = two ? [glb] : []
  const editRoster = vi.fn<NonNullable<ProfileApi['editRoster']>>(async (_revision, edit) => {
    if (edit.type !== 'create') throw Error('unexpected edit')
    const pet = { ...defaults().pets[0]!, name: edit.name, packId: edit.packId ?? null }
    snapshot = { ...snapshot, pets: [pet], rosterRevision: snapshot.rosterRevision + 1 }
    return snapshot
  })
  const host = {
    studio: studioApi, list: async () => [], watch: async () => () => {}, show: vi.fn(async () => {}), drag: async () => {},
    profiles: { editRoster, list: async () => snapshot, visual: async () => snapshot.pets[0]!,
      watch: async () => () => {}, update: async () => snapshot, recover: async () => snapshot },
  } satisfies Desktop
  let active = 0, peak = 0
  openScene.mockImplementation(async () => {
    let live = true
    peak = Math.max(++active, peak)
    return {
      animated: false, update() {}, draw: () => document.createElement('canvas'),
      dispose() { if (live) active--; live = false },
      stats: () => ({ contexts: +live, scenes: +live, geometries: +live, animations: 0, textures: 0,
        clocks: 0, estimatedBytes: 0, cachedBytes: 0 }),
    }
  })
  native.invoke.mockImplementation(async (command, args) => {
    if (command === 'list_packs') return [...installed]
    if (command === 'preview_pack') return {
      ...(installed.length ? vrm : glb), duplicate: false, maxBytes: 1000, maxPacks: 2,
    }
    if (command === 'commit_pack') { installed.push(args.packId === 'glb' ? glb : vrm); return }
    if (command === 'cancel_pack') return
    if (command === 'resolve_pack_action') return {
      model: args.packId === 'glb' ? glb.model : vrm.model, candidates: [], regions: [], posterAvailable: false,
    }
    if (command === 'read_pack_model') return new ArrayBuffer(16)
    throw Error('unexpected IPC')
  })
  return { host, editRoster, installed, active: () => active, peak: () => peak }
}

const entry = '导入 GLB / VRM 或角色包'
const click = async (label: string) => {
  const button = await screen.findByText(label)
  await act(async () => { fireEvent.click(button) })
}
const initial = () => (screen.getByLabelText('初始形象') as HTMLSelectElement).value

function pause() {
  let resume!: () => void
  const ready = new Promise<void>(done => { resume = done })
  return { ready, resume }
}

it('keeps picker and install feedback in the editor footer until only a manual save writes the profile', async () => {
  vi.stubGlobal('innerWidth', 360)
  vi.stubGlobal('innerHeight', 440)
  const { installed } = desktop()
  const pick = pause(), commit = pause(), refresh = pause(), save = pause()
  const invoke = native.invoke.getMockImplementation()!
  native.invoke.mockImplementation(async (name, args) => {
    if (name === 'preview_pack') await pick.ready
    if (name === 'commit_pack') await commit.ready
    if (name === 'list_packs' && installed.length) await refresh.ready
    return invoke(name, args)
  })
  const original = defaults().pets[0]!
  const onSave = vi.fn(() => save.ready), close = vi.fn()
  render(<Editor original={original} persistent onSave={onSave} onClose={close} />)
  await click('形象')
  const submit = screen.getByText('保存')
  const footer = submit.closest('footer')!
  const status = () => footer.querySelector('[role=status]')?.textContent
  await click('选择 manifest.json')
  expect(status()).toBe('正在选择或检查本地形象，当前形象尚未更换。')
  expect(screen.queryByText('保存中…')).toBeNull()
  expect(submit.matches(':disabled')).toBe(true)
  expect(screen.getByLabelText('关闭设置').matches(':disabled')).toBe(true)
  expect(screen.getByText('选择图片').matches(':disabled')).toBe(true)
  fireEvent.submit(submit.closest('form')!)
  fireEvent.click(screen.getByText('选择图片'))
  await click('基础设置')
  expect(status()).toContain('尚未更换')
  expect(close).not.toHaveBeenCalled()
  expect(native.invoke.mock.calls.filter(([name]) => name === 'preview_pack')).toHaveLength(1)
  await act(async () => pick.resume())
  expect(submit.matches(':disabled')).toBe(false)
  await click('形象')
  await click('导入并选用')
  expect(status()).toBe('正在安装并选用形象，保存设置后生效。')
  expect(screen.getByText('取消导入').matches(':disabled')).toBe(true)
  await act(async () => commit.resume())
  expect(status()).toBe('正在刷新本地形象…')
  expect(submit.matches(':disabled')).toBe(true)
  await act(async () => refresh.resume())
  expect(status()).toBe('仅保存在这台设备')
  expect(submit.matches(':disabled')).toBe(false)
  expect(onSave).not.toHaveBeenCalled()
  await click('保存')
  expect(screen.getByText('保存中…').matches(':disabled')).toBe(true)
  expect(onSave).toHaveBeenCalledExactlyOnceWith(original, expect.objectContaining({ packId: glb.packId }))
  await act(async () => save.resume())
  expect(close).toHaveBeenCalledOnce()
})

it('keeps the creation wizard locked during preflight and recovers from dismissal, rejection and a full library', async () => {
  vi.stubGlobal('innerWidth', 360)
  vi.stubGlobal('innerHeight', 440)
  const { host, editRoster, installed } = desktop()
  render(<Workbench host={host} />)
  await click(entry)
  const back = screen.getByText('返回创建')
  const dialog = back.closest('dialog')!
  const pending = pause()
  native.invoke.mockReturnValueOnce(pending.ready.then(() => null))
  await click('选择 manifest.json')
  const status = dialog.querySelector('[role=status]')!
  expect(status.textContent).toBe('正在选择或检查本地形象，初始形象尚未更换。')
  expect(status.closest('.wardrobe, [aria-busy=true], fieldset')).toBeNull()
  expect(back.matches(':disabled')).toBe(true)
  expect(screen.getByText('选择图片').matches(':disabled')).toBe(true)
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  expect(screen.queryByLabelText('新昵称')).toBeNull()
  await act(async () => pending.resume())
  expect(status.textContent).toBe('')
  expect(back.matches(':disabled')).toBe(false)
  native.invoke.mockRejectedValueOnce('形象校验失败')
  await click('选择图片')
  expect(screen.getByRole('alert').textContent).toBe('形象校验失败')
  expect(status.textContent).toBe('')
  native.invoke.mockResolvedValueOnce({ ...glb, maxBytes: 1, maxPacks: 2 })
  await click('选择文件夹')
  expect(screen.getByText('本地形象空间不足')).toBeTruthy()
  expect(status.textContent).toBe('')
  expect(screen.getByText('导入并选用').matches(':disabled')).toBe(true)
  const cancel = pause()
  native.invoke.mockReturnValueOnce(cancel.ready)
  await click('取消导入')
  expect(status.textContent).toBe('正在取消导入…')
  await act(async () => cancel.resume())
  await click('返回创建')
  expect(initial()).toBe('codex')
  expect(installed).toEqual([])
  expect(editRoster).not.toHaveBeenCalled()
})

it('opens a manual picker in an empty room, distinguishes install and cancel, and requires explicit creation', async () => {
  const { host, editRoster, installed } = desktop()
  render(<Workbench host={host} />)
  await click(entry)
  expect(native.invoke.mock.calls.map(call => call[0])).toEqual(['list_packs'])
  expect(screen.queryByLabelText('新昵称')).toBeNull()
  await click('选择 GLB / VRM')
  expect(native.invoke).toHaveBeenCalledWith('preview_pack', { kind: 'model' })
  expect(screen.getByText('GLB · GLB')).toBeTruthy()
  await click('仅安装')
  expect(await screen.findByText('已安装本地副本，初始形象保持不变。')).toBeTruthy()
  await click('返回创建')
  await screen.findByText('飞鱼 · glb')
  expect(initial()).toBe('codex')
  fireEvent.change(screen.getByLabelText('新昵称'), { target: { value: '小星' } })
  await click(entry)
  await click('选择 manifest.json')
  expect(native.invoke).toHaveBeenCalledWith('preview_pack', { kind: 'native' })
  expect(screen.getByText('VRM 1.0 · VRM')).toBeTruthy()
  await click('取消导入')
  expect(native.invoke).toHaveBeenCalledWith('cancel_pack', { packId: 'vrm' })
  expect(installed).toEqual([glb])
  await click('选择 GLB / VRM')
  await click('导入并选用')
  await screen.findByText('月亮 · vrm')
  expect(initial()).toBe('pack:vrm')
  expect(installed).toEqual([glb, vrm])
  const name = screen.getByLabelText('新昵称') as HTMLInputElement
  expect(name.value).toBe('小星')
  expect(fireEvent.keyDown(name, { key: 'Enter' })).toBe(false)
  expect(editRoster).not.toHaveBeenCalled()
  await click('确认创建')
  expect(editRoster).toHaveBeenCalledExactlyOnceWith(0, {
    type: 'create', name: '小星', appearance: 'codex', packId: 'vrm',
  })
  expect(host.show).not.toHaveBeenCalled()
  expect(native.invoke.mock.calls.every(([id]) => [
    'list_packs', 'preview_pack', 'commit_pack', 'cancel_pack', 'resolve_pack_action', 'read_pack_model',
  ].includes(id))).toBe(true)
})

it('releases both room scenes, discards a draft on return, then restores the same two cards', async () => {
  const { host, editRoster, active, peak } = desktop(true)
  const view = render(<Workbench host={host} />)
  await waitFor(() => expect(active()).toBe(2))
  await click('新建与管理精灵')
  await click('创建独立精灵')
  expect(active()).toBe(0)
  await screen.findByText('飞鱼 · glb')
  fireEvent.change(screen.getByLabelText('初始形象'), { target: { value: 'pack:glb' } })
  await waitFor(() => expect(active()).toBe(1))
  await click(entry)
  await click('选择文件夹')
  expect(native.invoke).toHaveBeenCalledWith('preview_pack', { kind: 'folder' })
  await waitFor(() => expect(active()).toBe(1))
  expect(openScene.mock.calls.at(-1)?.[1]?.type).toBe('vrm')
  await click('返回创建')
  expect(native.invoke).toHaveBeenCalledWith('cancel_pack', { packId: 'vrm' })
  await screen.findByText('飞鱼 · glb')
  expect(initial()).toBe('pack:glb')
  await click('取消')
  await waitFor(() => expect(active()).toBe(2))
  expect(peak()).toBe(2)
  expect(editRoster).not.toHaveBeenCalled()
  expect(host.show).not.toHaveBeenCalled()
  view.unmount()
  expect(active()).toBe(0)
})

it('never silently falls back to a builtin if the installed pack cannot be verified', async () => {
  const { host, editRoster } = desktop()
  const listPacks = vi.fn(async () => [])
  render(<Workbench host={{ ...host, studio: { ...studioApi, listPacks } }} />)
  await click(entry)
  await click('选择 GLB / VRM')
  await click('导入并选用')
  await screen.findByText('未找到所选形象，请重新选择。')
  fireEvent.change(screen.getByLabelText('新昵称'), { target: { value: '小星' } })
  expect((screen.getByText('确认创建') as HTMLButtonElement).disabled).toBe(true)
  expect(initial()).toBe('pack:glb')
  expect(editRoster).not.toHaveBeenCalled()
})

it('keeps the mixed display choice through a cancelled import and writes it only on creation', async () => {
  const { host, editRoster, installed } = desktop()
  installed.push({ ...glb, kinds: ['still'], preferred: '3d' })
  render(<Workbench host={host} />)
  await click('新建与管理精灵')
  await screen.findByText('飞鱼 · glb')
  fireEvent.change(screen.getByLabelText('初始形象'), { target: { value: 'pack:glb' } })
  fireEvent.change(screen.getByLabelText('新昵称'), { target: { value: '小鱼' } })
  expect(screen.getByText('跟随形象包（3D）')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('显示方式'), { target: { value: '2d' } })
  fireEvent.click(screen.getByLabelText('轻量显示'))
  await click(entry)
  await click('返回创建')
  await screen.findByText('飞鱼 · glb')
  expect((screen.getByLabelText('显示方式') as HTMLSelectElement).value).toBe('2d')
  expect(editRoster).not.toHaveBeenCalled()
  await click('确认创建')
  expect(editRoster).toHaveBeenCalledExactlyOnceWith(0, {
    type: 'create', name: '小鱼', appearance: 'codex', packId: 'glb',
    modelSettings: { packId: 'glb', mode: '2d', lightweight: true },
  })
  expect(host.show).not.toHaveBeenCalled()
})

it('retries only the failed room card without changing the roster or invoking chat', async () => {
  const { host, editRoster, active } = desktop(true)
  openScene.mockRejectedValueOnce(Error('/private/failed.glb'))
  render(<Workbench host={host} />)
  const button = await screen.findByText('重试三维显示')
  expect(screen.getByText(/请检查模型或 WebGL 2/)).toBeTruthy()
  expect(screen.queryByText(/private/)).toBeNull()
  await waitFor(() => expect(active()).toBe(1))
  fireEvent.click(button)
  await waitFor(() => expect(active()).toBe(2))
  expect(screen.queryByText('重试三维显示')).toBeNull()
  expect(openScene).toHaveBeenCalledTimes(3)
  expect(editRoster).not.toHaveBeenCalled()
  expect([...new Set(native.invoke.mock.calls.map(([id]) => id))].sort()).toEqual(['list_packs', 'read_pack_model', 'resolve_pack_action'])
})
