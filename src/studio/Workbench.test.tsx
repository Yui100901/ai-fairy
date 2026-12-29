// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { defaults, type Snapshot } from '../profiles/model'
import { useSpeech } from '../voice/speech'
import { defaultTts, initialService } from '../voice/tts'
import type { ModelInfo } from '../appearance/model3d'
import { FairyStudio } from './Workbench'
import { defaultDialogue, defaultStudio, type Library, type StudioApi, type StudioEdit, type Work } from './model'

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(invoke).mockReset()
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(cleanup)

const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const set = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const click = (name: string) => fireEvent.click(screen.queryByText(name, { selector: 'button' }) ?? screen.getByLabelText(name))
const submit = (name: string) => act(async () => { click(name) })

const pack = 'pack-fox'
const original: Library = { name: '森林', id: pack, lines: [
  { id: 'a', scene: 'summon', text: '早上好', voice: 'audio', audio: 'original', priority: 0, weight: 1, cooldown: 0 },
  { id: 'b', scene: 'idle', text: '看云朵', voice: 'tts', priority: 1, weight: 2, cooldown: 30 },
] }
const work: Work = { name: '小树', appearance: 'codex', id: 'first', packId: pack, scale: 1,
  shortcuts: ['ball'], dialogue: defaultDialogue() }

async function mount(saved?: Work, initialBooks: Library[] = [], model?: ModelInfo) {
  let snapshot: Snapshot = { ...defaults(), studio: { ...defaultStudio(), works: saved ? [saved] : [] } }
  const config = defaultTts()
  config.services.push({ ...initialService('openai'), serviceId: 'demo', enabled: true, revision: 7,
    model: 'fake', defaults: { voice: 'mock' }, url: 'https://voice.example.test/v1' })
  config.global.serviceId = 'demo'
  snapshot.pets[0]!.tts = { serviceId: 'system' }
  const books = new Map(initialBooks.map(book => [book.id, book]))
  const api = {
    listPacks: async () => [{ packId: pack, model, displayName: '小狐狸', attribution: '', bytes: 64, actions: [],
      counts: {}, warnings: [], regions: [], kinds: [], hasAudio: false, hasPoster: false }],
    listBooks: async () => [...books.values()].map(book =>
      ({ id: book.id, name: book.name, count: book.lines.length, audioCount: 1 })),
    loadBook: vi.fn<StudioApi['loadBook']>(async id => books.get(id) ?? null),
    saveBook: vi.fn<StudioApi['saveBook']>(async value => {
      const result = { ...value, id: 'lib-' + books.size, lines: value.lines.map(line => ({
        ...line, audio: line.audio ? 'saved-' + line.id : undefined,
      })) }
      books.set(result.id, result)
      return result
    }),
    importBook: vi.fn<StudioApi['importBook']>(async () => null),
    deleteBook: vi.fn<StudioApi['deleteBook']>(async id => { books.delete(id) }),
    pickAudio: vi.fn<StudioApi['pickAudio']>(async () => 'temporary'),
    readAudio: vi.fn(async () => new ArrayBuffer(16)),
    exportAudio: vi.fn(async () => true),
    discardAudio: vi.fn(async () => {}),
    generate: vi.fn<StudioApi['generate']>(async () => 'generated'),
    exportPack: vi.fn(async () => 'pack'),
    exportBook: vi.fn(async () => 'book'),
  } satisfies StudioApi
  const ttsApi = { synthesize: vi.fn(), status: vi.fn(), cancel: vi.fn(async () => {}) }
  const create = vi.fn(async () => ({ ...snapshot.pets[0]!, id: 'pet-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }))
  const patch = vi.fn(async () => {})
  const close = vi.fn()
  const summon = vi.fn(async () => {})
  const preview = vi.fn()
  const sample = vi.fn((load: () => Promise<ArrayBuffer>) => { void load() })
  const edit = vi.fn(async (change: StudioEdit) => {
    const studio = snapshot.studio!
    const next = { ...studio, revision: studio.revision + 1 }
    if (change.type === 'save') next.works = [...studio.works.filter(w => w.id !== change.work.id), change.work]
    if (change.type === 'delete') next.works = studio.works.filter(w => w.id !== change.id)
    if (change.type === 'default') next.defaults = change.libraryId ? { [change.key]: change.libraryId } : {}
    if (change.type === 'apply' || change.type === 'revoke') {
      snapshot.pets = snapshot.pets.map(p => p.id === change.petId ? { ...p, revision: p.revision + 1,
        grant: change.type === 'apply' ? change.grant : undefined } : p)
    }
    snapshot = { ...snapshot, studio: next }
    return snapshot
  })

  function Main({ turn }: { turn: number }) {
    const speech = useSpeech(true, config, snapshot.pets, ttsApi)
    return <FairyStudio key={turn} create={create} patch={patch} api={api} pets={snapshot.pets} studio={snapshot.studio!} edit={async change => {
      const result = await edit(change)
      view.rerender(<Main turn={turn} />)
      return result
    }} tts={config} ttsApi={ttsApi} speech={{ ...speech, preview, sample }} close={close} summon={summon} />
  }
  const view = render(<Main turn={0} />)
  await act(async () => {})
  const refresh = () => view.rerender(<Main turn={0} />)
  let turn = 0
  const reopen = async () => act(async () => { view.rerender(<Main turn={++turn} />) })
  return { api, ttsApi, create, patch, edit, preview, sample, close, summon, books, reopen, state: () => snapshot, refresh, view }
}

it('keeps camera edits local to a work until save and clears them on replacement', async () => {
  const { api, edit, reopen, state, summon, sample, preview } = await mount(work)
  const [source] = await api.listPacks()
  Object.assign(api, { listPacks: async () => [{ ...source, model: {
    assetId: 0, type: 'glb', view: { yaw: 90, zoom: 1, x: 0, y: 0 },
    animations: [], expressions: [], clips: {},
  } }] })
  await reopen()
  click('调整三维取景')
  set('水平朝向', '-45')
  expect(state().studio?.works[0]?.modelSettings).toBeUndefined()
  expect(edit).not.toHaveBeenCalled()
  await reopen()
  click('调整三维取景')
  expect(field('水平朝向').value).toBe('90')
  set('水平朝向', '180')
  await submit('保存作品')
  expect(state().studio?.works[0]?.modelSettings).toEqual({
    packId: pack, view: { yaw: 180, zoom: 1, x: 0, y: 0 },
  })
  await reopen()
  click('调整三维取景')
  expect(field('水平朝向').value).toBe('180')
  set('形象', 'codex')
  await submit('保存作品')
  expect(state().studio?.works[0]?.modelSettings).toBeUndefined()
  for (const fn of [summon, sample, preview, api.generate]) expect(fn).not.toHaveBeenCalled()
})

it('creates a voiced line, saves a work separately, applies a snapshot with scoped consent and exports after reopening', async () => {
  const { api, edit, ttsApi, preview, sample, state, reopen, close, summon } = await mount()
  set('作品名称', '星月')
  await act(async () => { set('形象', pack) })
  click('台词与语音')
  click('新建台词库')
  set('台词正文', '回来啦！')
  set('对应动作', 'happy')
  set('优先级', '3')
  set('随机权重', '5')
  set('冷却秒数', '20')
  set('目标精灵', 'codex')
  expect(screen.queryByText('生成语音文件')).toBeNull()
  expect(screen.getByText(/系统语音仅可直接朗读/)).toBeTruthy()
  set('目标精灵', 'antigravity')
  click('试听 TTS')
  expect(preview).not.toHaveBeenCalled()
  click('确认发送试听')
  expect(preview).toHaveBeenCalledWith(expect.objectContaining({
    text: '回来啦！', change: { serviceId: 'demo', confirmed: true },
  }))
  click('生成语音文件')
  expect(api.generate).not.toHaveBeenCalled()
  await submit('确认生成并绑定')
  expect(api.generate).toHaveBeenCalledTimes(1)
  expect(api.generate.mock.calls[0]![0]).toMatchObject({
    serviceId: 'demo', revision: 7, petId: 'antigravity', generation: 1,
    text: '回来啦！', params: { voice: 'mock' },
  })
  expect(field('本句语音').value).toBe('audio')
  click('试听原音')
  expect(sample).toHaveBeenCalledOnce()
  expect(api.readAudio).toHaveBeenCalledWith('generated')
  await submit('另存音频')
  expect(api.exportAudio).toHaveBeenCalledWith('generated')
  click('添加一句')
  set('台词正文', '夜色很美。')
  set('触发场景', 'idle')
  set('本句语音', 'tts')
  await submit('另存台词库')
  expect(api.saveBook.mock.calls[0]![0].lines[0]).toMatchObject({
    scene: 'summon', priority: 3, weight: 5, cooldown: 20, voice: 'audio', audio: 'generated', action: 'happy',
  })
  expect(api.discardAudio).toHaveBeenCalledWith('generated')
  expect(edit).not.toHaveBeenCalled()
  await submit('保存作品')
  expect(edit).toHaveBeenCalledTimes(1)
  const first = state().studio!.works[0]!
  expect(first).toMatchObject({ name: '星月', packId: pack, dialogue: { libraryId: 'lib-0' } })
  expect(JSON.stringify(first)).not.toContain('demo')
  click('应用与导出')
  fireEvent.click(screen.getByLabelText(/同时应用台词与语音/))
  fireEvent.click(field('允许此精灵自动联网朗读该库'))
  set('目标精灵', 'codex')
  set('目标精灵', 'antigravity')
  fireEvent.click(screen.getByLabelText(/同时应用台词与语音/))
  expect(field('允许此精灵自动联网朗读该库').checked).toBe(false)
  fireEvent.click(field('允许此精灵自动联网朗读该库'))
  await submit('仅应用')
  expect(edit).toHaveBeenLastCalledWith({ type: 'apply', id: first.id, petId: 'antigravity', revision: 0,
    dialogue: true, grant: { serviceId: 'demo', revision: 7, libraryId: 'lib-0' } })
  await submit('撤销当前授权')
  expect(edit).toHaveBeenLastCalledWith({ type: 'revoke', petId: 'antigravity', revision: 1 })
  expect(summon).not.toHaveBeenCalled()
  await reopen()
  expect(field('作品名称').value).toBe('星月')
  click('应用与导出')
  await submit('导出作品形象包')
  expect(api.exportPack).toHaveBeenCalledWith(pack, 'lib-0', {})
  await submit('导出台词库')
  expect(api.exportBook).toHaveBeenCalledWith('lib-0')
  set('目标精灵', 'antigravity')
  await submit('应用并召唤')
  expect(close).toHaveBeenCalledBefore(summon)
  expect(summon).toHaveBeenCalledWith('antigravity')
  expect(edit).toHaveBeenLastCalledWith({ type: 'apply', id: first.id, petId: 'antigravity', revision: 2 })
  expect(ttsApi.synthesize).not.toHaveBeenCalled()
  expect(api.generate).toHaveBeenCalledTimes(1)
})

it('cancels a stale confirmation and pending synthesis, discards late audio and keeps errors recoverable', async () => {
  const { api, ttsApi, close } = await mount()
  click('台词与语音')
  click('新建台词库')
  set('目标精灵', 'antigravity')
  set('台词正文', '第一句')
  click('生成语音文件')
  set('台词正文', '已更改')
  expect(screen.queryByText('确认生成并绑定')).toBeNull()
  expect(api.generate).not.toHaveBeenCalled()
  let finish!: (token: string) => void
  api.generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  click('生成语音文件')
  click('确认生成并绑定')
  set('目标精灵', 'codex')
  expect(ttsApi.cancel).toHaveBeenCalledWith(api.generate.mock.calls[0]![0].requestId)
  await act(async () => finish('late'))
  expect(api.discardAudio).toHaveBeenCalledWith('late')
  expect(field('本句语音').value).toBe('silent')
  set('目标精灵', 'antigravity')
  api.generate.mockRejectedValueOnce('ttsAuth')
  click('生成语音文件')
  await submit('确认生成并绑定')
  expect(screen.getByRole('alert').textContent).toContain('认证失败')
  await submit('选择 WAV / MP3')
  click('复制')
  click('清除原音')
  expect(api.discardAudio).not.toHaveBeenCalledWith('temporary')
  click('关闭工作台')
  click('取消')
  expect(close).not.toHaveBeenCalled()
  click('放弃草稿')
  click('放弃修改')
  expect(api.discardAudio).toHaveBeenCalledWith('temporary')
})

it('edits a pack library as a copy, filters scenes and protects default mappings and references', async () => {
  const { api, edit, books } = await mount(work, [original])
  click('台词与语音')
  set('筛选场景', 'head')
  click('添加一句')
  expect(field('触发场景').value).toBe('head')
  set('台词正文', '再来一下')
  set('本句语音', 'preferTts')
  set('触发场景', 'play')
  expect(field('筛选场景').value).toBe('play')
  set('随机权重', '101')
  expect(screen.getByText('另存台词库').matches(':disabled')).toBe(true)
  set('随机权重', '8')
  await submit('另存台词库')
  expect(books.get(pack)?.lines).toHaveLength(2)
  expect(books.get('lib-1')?.lines[2]).toMatchObject({ text: '再来一下', scene: 'play', weight: 8 })
  click('形象搭配')
  click('设为形象默认库')
  await submit('确认设为默认')
  expect(edit).toHaveBeenLastCalledWith({ type: 'default', key: pack, libraryId: 'lib-1' })
  click('恢复形象原配')
  await submit('确认恢复原配')
  expect(edit).toHaveBeenLastCalledWith({ type: 'default', key: pack, libraryId: undefined })
  click('台词与语音')
  api.deleteBook.mockRejectedValueOnce('仍在被作品引用')
  click('删除独立库')
  await submit('删除台词库')
  expect(screen.getByRole('alert').textContent).toContain('被作品引用')
  expect(field('台词来源').value).toBe('lib-1')
  await submit('导入台词库')
  expect(field('台词来源').value).toBe('lib-1')
  set('台词正文', '新句')
  click('新建作品')
  click('取消')
  expect(field('台词正文').value).toBe('新句')
  click('新建作品')
  click('放弃修改')
  expect(field('作品名称').value).toBe('')
})

it('handles missing sources, stale writes, duplicate names, rename and deletion without applying', async () => {
  const { edit, state, api } = await mount({ ...work, dialogue: { ...work.dialogue, libraryId: 'lib-missing' } })
  expect(screen.getByRole('alert').textContent).toContain('找不到指定台词库')
  set('台词来源', 'none')
  edit.mockRejectedValueOnce('档案已更新，请重试')
  await submit('保存作品')
  expect(screen.getByRole('alert').textContent).toContain('档案已更新')
  expect(field('台词来源').value).toBe('none')
  await submit('保存作品')
  await submit('另存为新作品')
  expect(state().studio!.works).toHaveLength(2)
  expect(field('我的作品').value).not.toBe(work.id)
  set('作品名称', '新昵称')
  await submit('保存作品')
  click('应用与导出')
  await submit('导出作品形象包')
  expect(api.exportPack).toHaveBeenCalledWith(pack, 'none', {})
  click('删除作品')
  await submit('确认删除')
  expect(state().studio!.works).toHaveLength(1)
  expect(state().studio!.works[0]?.name).toBe('小树')
  expect(edit.mock.calls.some(([op]) => op.type === 'apply')).toBe(false)
})

it('prevents a concurrent deletion from recreating the old ID and allows an explicit new copy', async () => {
  const { state, refresh } = await mount(work)
  set('作品名称', '我的修改')
  state().studio = { ...defaultStudio(), revision: 4 }
  refresh()
  expect(screen.getByRole('alert').textContent).toContain('原作品已删除')
  expect(screen.getByText('保存作品').matches(':disabled')).toBe(true)
  await submit('另存为新作品')
  expect(state().studio!.works[0]?.name).toBe('我的修改')
  expect(state().studio!.works[0]?.id).not.toBe(work.id)
})

it('stops generation on request, releases unused media and counts shared audio once on import', async () => {
  const { api, books, view } = await mount()
  const shared = { ...original, id: 'lib-demo',
    lines: original.lines.map(line => ({ ...line, audio: 'shared' })) }
  api.importBook.mockImplementationOnce(async () => { books.set(shared.id, shared); return shared })
  click('台词与语音')
  await submit('导入台词库')
  expect(screen.getByText(/森林 · b-demo · 2 句 \/ 1 原音/)).toBeTruthy()
  set('目标精灵', 'antigravity')
  let finish!: (value: string) => void
  api.generate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  click('生成语音文件')
  click('确认生成并绑定')
  click('停止生成')
  await act(async () => finish('stopped'))
  expect(api.discardAudio).toHaveBeenCalledWith('stopped')
  await submit('更换文件')
  view.unmount()
  expect(api.discardAudio).toHaveBeenCalledWith('temporary')
  expect(api.discardAudio).not.toHaveBeenCalledWith('shared')
})

it('shares only the public template and copies chosen fields after a separate target-specific review', async () => {
  const { api, create, edit, patch } = await mount(work, [original])
  click('人设与行为')
  click('添加公开人设')
  expect(screen.getByText('保存作品').matches(':disabled')).toBe(true)
  set('公开风格', '温和')
  set('公开称呼', '朋友')
  click('添加行为预设')
  set('行为空闲间隔', '9')
  expect(screen.getByText('保存作品').matches(':disabled')).toBe(true)
  set('行为空闲间隔', '20')
  set('摸头动作', 'happy')
  await submit('保存作品')
  click('应用与导出')
  await submit('从作品新建独立精灵')
  expect(create).toHaveBeenCalledWith({ workId: work.id, studioRevision: 1, name: work.name,
    packId: pack, appearance: work.appearance })
  set('目标精灵', 'codex')
  expect(invoke).not.toHaveBeenCalled()
  const persona = { address: '私下称呼', style: '安静', personality: '私下性格' }
  vi.mocked(invoke).mockResolvedValue({ petId: 'codex', sessionOnly: false, revision: 17, spaceId: 'local', persona })
  await submit('预览人设差异')
  expect(invoke).toHaveBeenCalledWith('private_profile', { petId: 'codex', sessionOnly: false, personaOnly: true })
  expect(screen.getByText('确认写入所选人设').matches(':disabled')).toBe(true)
  click('取消预览')
  await submit('预览人设差异')
  set('目标精灵', 'antigravity')
  expect(screen.queryByText(/私下称呼/)).toBeNull()
  set('目标精灵', 'codex')
  await submit('预览人设差异')
  fireEvent.click(screen.getByLabelText(/风格 · 安静/))
  await submit('确认写入所选人设')
  expect(invoke).toHaveBeenLastCalledWith('edit_private', {
    petId: 'codex', revision: 17, spaceId: 'local', personaOnly: true, sessionOnly: false,
    edit: { type: 'persona', persona: { ...persona, style: '温和' } },
  })
  set('行为空闲间隔', '75')
  await submit('保存单宠行为')
  expect(patch).toHaveBeenCalledWith('codex', 0, { behavior: { idleSeconds: 75 } })
  click('全部恢复继承')
  await submit('保存单宠行为')
  expect(patch).toHaveBeenLastCalledWith('codex', 0, { behavior: {} })
  await submit('导出作品形象包')
  expect(api.exportPack).toHaveBeenCalledWith(pack, pack, {
    persona: { address: '朋友', style: '温和' }, behavior: { idleSeconds: 20, events: { head: { action: 'happy' } } },
  })
  expect(JSON.stringify([edit.mock.calls, api.exportPack.mock.calls])).not.toContain('私下')
})

it('locates stale line references and permits explicit repair before exporting', async () => {
  const { api } = await mount({ ...work, behavior: { events: { head: { lineIds: ['a'] } } } }, [original])
  click('应用与导出')
  expect(screen.getByText('导出作品形象包').matches(':disabled')).toBe(true)
  expect(screen.getByText(/摸头 \/ a/)).toBeTruthy()
  click('人设与行为')
  click('清除候选限制')
  await submit('保存作品')
  click('应用与导出')
  await submit('导出作品形象包')
  expect(api.exportPack).toHaveBeenCalledOnce()
})

it('keeps a local model out of sharing while allowing the selected dialogue library to be exported', async () => {
  const { api } = await mount(work, [original], {
    assetId: 0, type: 'glb', view: { yaw: 0, zoom: 1, x: 0, y: 0 },
    animations: [], expressions: [], clips: {},
  })
  click('应用与导出')
  expect(screen.queryByText('导出作品形象包')).toBeNull()
  expect(screen.getByText(/含三维模型的形象包不自动分享/)).toBeTruthy()
  await submit('导出台词库')
  expect(api.exportBook).toHaveBeenCalledWith(pack)
  expect(api.exportPack).not.toHaveBeenCalled()
})

it('keeps auditions transient and saves indexed overrides only on the selected work', async () => {
  const { api, edit, state, summon, preview, sample, ttsApi, reopen } = await mount(work, [], {
    assetId: 0, type: 'glb', view: { yaw: 0, zoom: 1, x: 0, y: 0 },
    clips: {}, expressions: [], animations: ['Drift', 'Hop', 'Hop', ''].map((name, i) => ({ name, duration: i + 1 })),
  })
  click('编辑模型动作')
  set('动画片段', '3')
  click('点播片段')
  click('停止播放')
  expect(edit).not.toHaveBeenCalled()
  set('对应片段', '0')
  set('标准动作', 'touched')
  set('对应片段', '2')
  click('预览标准动作')
  expect(edit).not.toHaveBeenCalled()
  await submit('保存作品')
  expect(state().studio?.works[0]?.modelSettings).toEqual({ packId: pack, clips: { idle: 0, touched: 2 } })
  expect(JSON.stringify(edit.mock.calls)).not.toContain('previewClip')
  await reopen()
  click('编辑模型动作')
  set('标准动作', 'touched')
  expect(field('对应片段').value).toBe('2')
  for (const fn of [summon, preview, sample, api.generate, api.readAudio, ttsApi.synthesize]) expect(fn).not.toHaveBeenCalled()
})


it('asks before dropping mappings and never reuses an index on a different model', async () => {
  const { edit, state } = await mount({ ...work, modelSettings: { packId: pack, clips: { touched: 0 } } }, [], {
    assetId: 0, type: 'glb', view: { yaw: 0, zoom: 1, x: 0, y: 0 },
    clips: {}, expressions: [], animations: [{ name: 'Hop', duration: 1 }],
  })
  click('编辑模型动作')
  set('标准动作', 'touched')
  set('形象', 'codex')
  expect(screen.getByText(/清除当前作品的动画映射/)).toBeTruthy()
  click('取消')
  expect(field('形象').value).toBe(pack)
  expect(field('对应片段').value).toBe('0')
  expect(edit).not.toHaveBeenCalled()
  set('形象', 'codex')
  click('切换形象')
  expect(screen.queryByLabelText('对应片段')).toBeNull()
  await submit('保存作品')
  expect(state().studio?.works[0]?.modelSettings).toBeUndefined()
})

it('blocks a stale mapping until repaired without losing the camera', async () => {
  const view = { yaw: 45, zoom: 1, x: 0, y: 0 }
  const { state } = await mount({ ...work, modelSettings: { packId: pack, view, clips: { touched: 1 } } }, [], {
    assetId: 0, type: 'glb', view, clips: {}, expressions: [], animations: [],
  })
  expect(screen.getByText(/摸头引用的动画已失效/)).toBeTruthy()
  expect((screen.getByText('保存作品') as HTMLButtonElement).disabled).toBe(true)
  click('恢复全部默认映射')
  await submit('保存作品')
  expect(state().studio?.works[0]?.modelSettings).toEqual({ packId: pack, view })
})

it('saves display choices only on request and keeps temporary 3D previews out of mixed works', async () => {
  const { api, edit, state, reopen, summon, sample, preview } = await mount(work)
  const [initial] = await api.listPacks()
  Object.assign(api, { listPacks: async () => [{ ...initial, kinds: ['still'], preferred: '3d',
    model: { assetId: 0, type: 'glb', view: { yaw: 0, zoom: 1, x: 0, y: 0 }, animations: [], expressions: [], clips: {} },
  }] })
  await reopen()
  set('显示方式', '2d')
  click('轻量显示')
  await reopen()
  expect(field('显示方式').value).toBe('auto')
  expect(field('轻量显示').checked).toBe(false)
  expect(edit).not.toHaveBeenCalled()
  set('显示方式', '2d')
  click('调整三维取景')
  set('水平朝向', '60')
  click('轻量显示')
  click('编辑模型动作')
  await submit('保存作品')
  const view = { yaw: 60, x: 0, y: 0, zoom: 1 }
  expect(state().studio?.works[0]?.modelSettings).toEqual({ packId: pack, mode: '2d', lightweight: true, view })
  await reopen()
  expect(field('显示方式').value).toBe('2d')
  set('显示方式', 'auto')
  click('轻量显示')
  await submit('保存作品')
  expect(state().studio?.works[0]?.modelSettings).toEqual({ packId: pack, view })
  set('形象', 'codex')
  expect(screen.getByText(/按新形象重新选择/)).toBeTruthy()
  expect(screen.queryByLabelText('轻量显示')).toBeNull()
  for (const fn of [summon, sample, preview, api.generate, api.readAudio]) expect(fn).not.toHaveBeenCalled()
})
