// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { useState, type ComponentProps } from 'react'
import type { PartStudio } from './interactions/PartStudio'
import type { AffinitySettings } from './affinity/AffinitySettings'
import { defaults, type Snapshot } from '../profiles/model'
import { useSpeech } from '../voice/speech'
import { defaultTts, initialService } from '../voice/tts'
import { builtinLibrary } from '../appearance/builtinLibrary'
import type { ModelInfo } from '../appearance/model3d'
import { FairyStudio } from './Workbench'
import { studioApi } from './api'
import { mockAuthor } from './actions/fixture.test-helper'
import { defaultDialogue, defaultStudio, type Library, type StudioApi, type StudioEdit, type Work } from './model'

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: vi.fn(),
}))

vi.mock('./interactions/PartStudio', () => ({
  PartStudio({ pet, pack, lines, chat, onSave, onDirty }: ComponentProps<typeof PartStudio>) {
    const [draft, setDraft] = useState('')
    const [error, setError] = useState('')
    return <div>
      <p>{pet.id + '/' + pack.packId + '/' + pet.revision}</p>
      <p>{JSON.stringify(lines)}</p>
      <p>{chat ? '已传对话设置' : ''}</p>
      <input aria-label="部位草稿" value={draft}
        onChange={event => { setDraft(event.target.value); onDirty?.(!!event.target.value) }} />
      <button onClick={() => void onSave({ packId: pack.packId, interactions: {} })
        .catch(reason => setError(String(reason)))}>保存部位</button>
      <button onClick={() => void onSave(null)}>恢复部位</button>
      <p>{error}</p>
    </div>
  },
}))
vi.mock('./affinity/AffinitySettings', () => ({
  AffinitySettings({ pet, onDirty, onBusy }: ComponentProps<typeof AffinitySettings>) {
    return <>
      <span>{pet.id + ' 的好感度'}</span>
      <button onClick={() => onDirty?.(true)}>修改好感度设置</button>
      <button onClick={() => onBusy?.(true)}>写入好感度</button>
    </>
  },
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

async function mount(saved?: Work, initialBooks: Library[] = [], model?: ModelInfo,
  initialPartPet?: ComponentProps<typeof FairyStudio>['initialPartPet']) {
  let snapshot: Snapshot = { ...defaults(), studio: { ...defaultStudio(), works: saved ? [saved] : [] } }
  const config = defaultTts()
  config.services.push({ ...initialService('openai'), serviceId: 'demo', enabled: true, revision: 7, speed: true,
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
    reviewParts: vi.fn<NonNullable<StudioApi['reviewParts']>>(),
    exportPack: vi.fn(async () => 'pack'),
    exportBook: vi.fn(async () => 'book'),
  } satisfies StudioApi
  const ttsApi = { synthesize: vi.fn(), status: vi.fn(), cancel: vi.fn(async () => {}) }
  const create = vi.fn(async () => ({ ...snapshot.pets[0]!, id: 'pet-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }))
  const close = vi.fn()
  const saveProfile = vi.fn<NonNullable<ComponentProps<typeof FairyStudio>['saveProfile']>>(async () => {})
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
    return <FairyStudio key={turn} create={create} api={api} pets={snapshot.pets} studio={snapshot.studio!}
      initialPartPet={initialPartPet} chat={snapshot.chat} saveProfile={saveProfile} edit={async change => {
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
  return { api, ttsApi, create, edit, preview, sample, close, summon, books, reopen, state: () => snapshot, refresh, view, saveProfile }
}

async function authoring() {
  const workspace = await mount(work)
  const fixture = mockAuthor()
  const [first] = await workspace.api.listPacks()
  Object.assign(workspace.api, { author: fixture.api,
    listPacks: async () => [first, { ...first, packId: 'pack-moon', displayName: '月兔' }] })
  await workspace.reopen()
  await submit('动作库')
  await screen.findByText('只读内置 · v' + builtinLibrary.revision, {}, { timeout: 10000 })
  await submit('新建动作库')
  await submit('咬一口')
  return { ...workspace, ...fixture }
}

it('creates a strip and a clip-zero binding, rehearses both branches and publishes a reopened draft', async () => {
  const { api, draft, edit, reopen, summon, close, archive, preview } = await authoring()
  set('动作库名称', '茶话会')
  expect(field('映射形象').value).toBe('pack-fox')
  set('映射方式', 'replace')
  expect(field('候选素材 1').value).toBe('asset/cookie')
  set('首帧', '1')
  set('末帧', '20')
  await act(async () => { set('映射形象', 'pack-moon') })
  set('映射方式', 'replace')
  expect(field('候选素材 1').value).toBe('clip/0')
  set('入点（毫秒）', '100')
  click('单宠点心')
  click('双宠偷吃')
  await submit('形象搭配')
  click('关闭工作台')
  click('取消')
  expect(close).not.toHaveBeenCalled()
  await submit('动作库')
  await submit('保存草稿')
  const id = draft().library.id
  expect(draft().bindings).toMatchObject([
    { actionId: id + ':bite', appearanceId: 'pack-fox', candidates: [{ asset: 'cookie', firstFrame: 1, lastFrame: 20 }] },
    { actionId: id + ':bite', appearanceId: 'pack-moon', candidates: [{ clip: 0, inMs: 100, outMs: 900 }] },
  ])
  expect(draft().library.composites.map(c => c.name)).toEqual(['单宠点心', '双宠偷吃'])
  await reopen()
  await submit('动作库')
  expect(field('动作库名称').value).toBe('茶话会')
  fireEvent.click(screen.getByText(id + ':duet'))
  for (const line of ['一人一半！', '被发现啦！']) {
    if (line === '被发现啦！') click('模拟指针靠近')
    await submit('试演草稿')
    await submit('使用替代试演')
    set('预演进度', '1500')
    expect(screen.getByText(line)).toBeTruthy()
    click('关闭预演')
  }
  expect(api.rehearse).toHaveBeenCalledTimes(2)
  expect(api.publish).not.toHaveBeenCalled()
  expect(preview).not.toHaveBeenCalled()
  expect(edit).not.toHaveBeenCalled()
  expect(summon).not.toHaveBeenCalled()
  await submit('检查并发布')
  expect(screen.getByText(/精灵 · pet-codex/)).toBeTruthy()
  expect(api.validate).toHaveBeenCalledWith(id, 'saved')
  await submit('确认发布')
  expect(api.publish).toHaveBeenCalledWith('approval')
  expect(archive[0]).toEqual(draft())
  expect(screen.getByText('已发布 · v1')).toBeTruthy()
  await submit('继续编辑')
  set('动作名称', '咬两口')
  await submit('检查并发布')
  await submit('确认发布')
  expect(archive[1]!.library.atoms[0]!.name).toBe('咬两口')
  await submit('切换到 v1')
  expect(api.users).toHaveBeenCalledWith(id)
  await submit('确认切换版本')
  expect(api.switch).toHaveBeenCalledWith(id, 1, 9)
  expect(screen.getByText('已发布 · v1')).toBeTruthy()
  await submit('导出独立动作库')
  expect(api.export).toHaveBeenCalledWith(id, 10)
  await submit('下架')
  expect(screen.getByText(/精灵 · pet-codex/)).toBeTruthy()
  await submit('确认下架')
  expect(api.switch).toHaveBeenCalledWith(id, null, 10)
})

it('keeps unfinished drafts, locates an invalid marker and requires new approval after a conflict', async () => {
  const { api, draft } = await authoring()
  click('添加动作标记')
  set('标记时间 1（毫秒）', '1201')
  await submit('保存草稿')
  expect(draft().library.atoms[0]!.markers[0]!.atMs).toBe(1201)
  await submit('检查并发布')
  expect(screen.getByRole('alert').textContent).toContain('markers[0]')
  expect(api.validate).not.toHaveBeenCalled()
  set('标记时间 1（毫秒）', '600')
  await submit('检查并发布')
  api.publish.mockRejectedValueOnce(new Error('草稿已变更，请重新检查'))
  await submit('确认发布')
  expect(screen.getByRole('alert').textContent).toContain('草稿已变更')
  expect(field('标记时间 1（毫秒）').value).toBe('600')
  expect(screen.queryByText('确认发布')).toBeNull()
  expect(api.validate).toHaveBeenCalledOnce()
})

it('invalidates open consent on a directory event and refreshes a missed revision before a new review', async () => {
  const { api, index } = await authoring()
  await submit('检查并发布')
  const changed = api.changes.mock.calls.at(-1)![0]
  index.revision++
  await act(async () => changed({ revision: index.revision }))
  expect((screen.getByText('确认发布') as HTMLButtonElement).disabled).toBe(true)
  click('返回编辑')
  index.revision++
  await submit('检查并发布')
  expect((screen.getByText('确认发布') as HTMLButtonElement).disabled).toBe(false)
  expect(api.validate).toHaveBeenCalledTimes(2)
  expect(api.publish).not.toHaveBeenCalled()
})

it('keeps the browser catalog read-only and never displays desktop import controls', async () => {
  await mount()
  await submit('动作库')
  expect(await screen.findByText(/浏览器仅预览内置动作/, {}, { timeout: 10000 })).toBeTruthy()
  expect(screen.queryByText('新建动作库')).toBeNull()
  expect(screen.queryByText('导入动作库')).toBeNull()
  expect(vi.mocked(invoke)).not.toHaveBeenCalled()
})

it('does not overwrite new work with a slow initial catalog response', async () => {
  const workspace = await mount(work)
  const fixture = mockAuthor()
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  fixture.api.list.mockImplementationOnce(async () => { await hold; return fixture.index })
  Object.assign(workspace.api, { author: fixture.api })
  await workspace.reopen()
  await submit('动作库')
  await screen.findByText('新建动作库', {}, { timeout: 10000 })
  await submit('新建动作库')
  set('动作库名称', '下午茶')
  await act(async () => { release() })
  expect(field('动作库名称').value).toBe('下午茶')
})

it('saves a private copy with fresh keys and preserves the original when writing fails', async () => {
  const { api, draft } = await authoring()
  click('单宠点心')
  await submit('保存草稿')
  const original = draft()
  set('动作库名称', '晚间点心')
  api.save.mockRejectedValueOnce('写入失败')
  await submit('另存为新库')
  expect(field('动作库名称').value).toBe('晚间点心')
  expect(draft()).toBe(original)
  await submit('另存为新库')
  const { library } = draft()
  expect(library.id).not.toBe(original.library.id)
  expect(library.name).toBe('晚间点心 副本')
  expect(library.composites[0]!.segments[0]!.steps[0]!.action).toBe(library.atoms[0]!.id)
  expect(api.save.mock.calls.at(-1)).toHaveLength(1)
  expect(api.publish).not.toHaveBeenCalled()
})

it('navigates native diagnostics to the cue or appearance and exposes out-of-range roles for repair', async () => {
  const { api } = await authoring()
  await act(async () => { set('映射形象', 'pack-moon') })
  set('映射方式', 'replace')
  await act(async () => { set('映射形象', 'pack-fox') })
  set('映射方式', 'replace')
  click('双宠偷吃')
  api.validate.mockRejectedValueOnce('$.composites[0].segments[2].steps[1] · 检查对白')
  await submit('检查并发布')
  expect(screen.getByRole('alert').textContent).toMatch(/双宠偷吃.*第 3 段.*caught.*检查对白/)
  expect(field('对白文字').value).toBe('被发现啦！')
  set('角色人数', '1')
  const owner = screen.getByLabelText('出场角色') as HTMLSelectElement
  expect(owner.selectedOptions[0]!.text).toMatch(/请重新选择/)
  set('出场角色', '0')
  expect(owner.value).toBe('0')
  set('角色人数', '2')
  api.validate.mockRejectedValueOnce('$.bindings[0].candidates[0] · 片段已变化')
  await submit('检查并发布')
  expect(field('映射形象').value).toBe('pack-moon')
  expect(screen.getByRole('alert').textContent).toMatch(/咬一口.*pack-moon.*片段已变化/)
})

it('uses focusable controls to build tracks, flag overlaps and cycles, and try a disabled rule', async () => {
  const { api, draft } = await authoring()
  function activate(label: string) {
    const button = screen.getByText(label, { selector: 'button' }) as HTMLButtonElement
    button.focus()
    expect(document.activeElement).toBe(button)
    act(() => button.click())
  }
  activate('新建组合')
  set('角色人数', '2')
  set('插入到', '1')
  activate('＋咬一口')
  set('起点（毫秒）', '100')
  set('持续（毫秒）', '1100')
  activate('＋对白')
  set('对白文字', '来一块？')
  activate('＋道具')
  set('飞行路线', 'line')
  set('道具样式', 'cookie')
  activate('＋咬一口')
  set('起点（毫秒）', '800')
  await submit('检查并发布')
  expect(screen.getByRole('alert').textContent).toMatch(/steps.*重叠/)
  expect(api.save).not.toHaveBeenCalled()
  activate('删除步骤')
  activate('添加分段')
  activate('＋咬一口')
  set('默认下一段', 'start')
  await submit('检查并发布')
  expect(screen.getByRole('alert').textContent).toMatch(/segments.*循环/)
  expect(api.validate).not.toHaveBeenCalled()
  set('默认下一段', '')
  activate('新建规则')
  set('触发事件', 'pet.head')
  set('附加条件', 'near')
  expect(await screen.findByText(/请在桌面工作台试算规则/)).toBeTruthy()
  click('靠近')
  set('规则权重', '0')
  expect(await screen.findByText(/请在桌面工作台试算规则/)).toBeTruthy()
  await submit('检查并发布')
  expect(api.validate).toHaveBeenCalledOnce()
  expect(draft().library.rules[0]).toMatchObject({ event: 'pet.head', condition: 'near', weight: 0 })
  expect(draft().library.composites[0]!.segments[0]!.steps).toMatchObject([
    { slot: 0 }, { slot: 1, atMs: 100 }, { text: '来一块？' }, { prop: 'cookie', route: 'line' },
  ])
})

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
  expect(screen.getByText(/核对服务版本 7/)).toBeTruthy()
  expect(screen.getByText('夜色很美。',{selector:'li'})).toBeTruthy()
  fireEvent.click(screen.getByLabelText(/同时允许心理表现调整/))
  set('目标精灵', 'codex')
  set('目标精灵', 'antigravity')
  fireEvent.click(screen.getByLabelText(/同时应用台词与语音/))
  expect(field('允许此精灵自动联网朗读该库').checked).toBe(false)
  fireEvent.click(field('允许此精灵自动联网朗读该库'))
  expect((screen.getByLabelText(/同时允许心理表现调整/) as HTMLInputElement).checked).toBe(false)
  await submit('仅应用')
  expect(edit).toHaveBeenLastCalledWith({ type: 'apply', id: first.id, petId: 'antigravity', revision: 0,
    dialogue: true, grant: { serviceId: 'demo', revision: 7, libraryId: 'lib-0' } })
  expect(screen.queryByText('撤销当前授权')).toBeNull()
  expect(screen.getByText(/精灵卡片的「设置 → 对话设置」撤销授权/)).toBeTruthy()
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
  expect(edit).toHaveBeenLastCalledWith({ type: 'apply', id: first.id, petId: 'antigravity', revision: 1 })
  expect(ttsApi.synthesize).not.toHaveBeenCalled()
  expect(api.generate).toHaveBeenCalledTimes(1)
})

it('keeps the worn pack and saved lines separate from work drafts and guards switching and closing', async () => {
  const other = { ...original, id: 'worn-library', lines: [{ ...original.lines[0]!, text: '本只台词' }] }
  const { state, api, saveProfile, close, refresh } = await mount(work, [original, other])
  const [first, second] = state().pets
  Object.assign(first!, { packId: pack, dialogue: { ...defaultDialogue(), libraryId: other.id } })
  refresh()
  set('目标精灵', first!.id)
  set('形象', 'codex')
  set('作品名称', '工作台草稿')
  click('部位互动')
  await screen.findByText(first!.id + '/' + pack + '/0', {}, { timeout: 10000 })
  expect(await screen.findByText('[{"id":"a","name":"本只台词"}]')).toBeTruthy()
  expect(screen.getByText('已传对话设置')).toBeTruthy()
  expect(api.readAudio).not.toHaveBeenCalled()
  set('部位草稿', '未保存')
  set('部位互动精灵', second!.id)
  click('取消')
  expect(field('部位草稿').value).toBe('未保存')
  expect(field('部位互动精灵').value).toBe(first!.id)
  click('关闭工作台')
  click('取消')
  expect(close).not.toHaveBeenCalled()
  saveProfile.mockRejectedValueOnce('写入失败')
  await submit('保存部位')
  expect(screen.getByText('写入失败')).toBeTruthy()
  click('形象搭配')
  click('取消')
  expect(field('部位草稿').value).toBe('未保存')
  await submit('保存部位')
  expect(saveProfile).toHaveBeenLastCalledWith(first, { partDesign: { packId: pack, interactions: {} } })
  first!.revision++
  refresh()
  expect(field('部位草稿').value).toBe('')
  await submit('恢复部位')
  expect(saveProfile).toHaveBeenLastCalledWith(first, { partDesign: null })
  click('形象搭配')
  expect(field('作品名称').value).toBe('工作台草稿')
  expect(field('形象').value).toBe('codex')
  click('部位互动')
  click('修改好感度设置')
  set('部位互动精灵', second!.id)
  click('放弃修改')
  expect(screen.getByText(second!.id + ' 的好感度')).toBeTruthy()
  expect(screen.getByText(/内置形象使用默认互动/)).toBeTruthy()
  expect(screen.queryByLabelText('部位草稿')).toBeNull()
  click('形象搭配')
  expect(field('目标精灵').value).toBe(second!.id)
})

it('preselects the settings original, ignores stale book replies and blocks Escape during writes', async () => {
  const { api, refresh, state, close } = await mount(work, [original], undefined, 'antigravity')
  const [first, second] = state().pets
  expect((await screen.findByLabelText('部位互动精灵') as HTMLSelectElement).value).toBe('antigravity')
  Object.assign(first!, { packId: pack })
  Object.assign(second!, { packId: pack, dialogue: { ...defaultDialogue(), libraryId: 'past' } })
  let finish!: (book: Library) => void
  api.loadBook.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  refresh()
  expect(api.loadBook).toHaveBeenLastCalledWith('past')
  set('部位互动精灵', first!.id)
  await act(async () => finish({ ...original, id: 'past', lines: [{ ...original.lines[0]!, text: '旧回复' }] }))
  expect(screen.queryByText(/旧回复/)).toBeNull()
  expect(screen.getByText(/早上好/)).toBeTruthy()
  click('写入好感度')
  const dialog = screen.getByRole('dialog', { name: '精灵工作台' })
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  expect(close).not.toHaveBeenCalled()
  expect(screen.getByLabelText('关闭工作台').matches(':disabled')).toBe(true)
})

it('only merges saved part bindings on explicit opt-in for the exact wearer and outfit', async () => {
  const { api, state, refresh } = await mount(work, [original])
  const [first, second] = state().pets
  const design = { packId: pack, interactions: { rules: [
    { id: 'tap', partId: 'head', gesture: 'tap' as const, line: '小树' },
    { id: 'tap-body', partId: 'body', gesture: 'tap' as const, lineId: 'my-line' },
  ] } }
  Object.assign(first!, { packId: pack, partDesigns: { [pack]: design } })
  Object.assign(second!, { packId: 'other', partDesigns: { [pack]: design } })
  api.reviewParts.mockResolvedValue({ fingerprint: 'a'.repeat(64), changed: false, targetId: pack,
    target: '森林', interactions: design.interactions, hotspots: [],
    references: { 'tap-body': { before: null, text: null, changed: false } } })
  const input = { petId: first!.id, revision: first!.revision, studioRevision: 0, workId: work.id }
  const approval = { input, fingerprint: 'a'.repeat(64), confirmed: false }
  refresh()
  click('应用与导出')
  set('目标精灵', second!.id)
  expect(screen.queryByLabelText('合并当前精灵的部位互动')).toBeNull()
  set('目标精灵', first!.id)
  expect(field('合并当前精灵的部位互动').checked).toBe(false)
  expect(screen.getByText(/2 条规则 · 1 句自定义短句/)).toBeTruthy()
  expect(screen.queryByText(/额外附带本只台词库/)).toBeNull()
  await submit('导出作品形象包')
  expect(api.exportPack).toHaveBeenLastCalledWith(pack, pack, {})
  await submit('合并当前精灵的部位互动')
  expect(screen.getByText(/分享清单.*本只部位互动/)).toBeTruthy()
  expect(screen.getByText(/1 条规则引用了作品台词库中没有的台词/)).toBeTruthy()
  await submit('导出作品形象包')
  expect(api.exportPack).toHaveBeenLastCalledWith(pack, pack, {}, approval)
  first!.revision++
  refresh()
  expect(field('合并当前精灵的部位互动').checked).toBe(false)
  await submit('合并当前精灵的部位互动')
  set('目标精灵', second!.id)
  set('目标精灵', first!.id)
  expect(field('合并当前精灵的部位互动').checked).toBe(false)
  await studioApi.reviewParts!(input)
  expect(invoke).toHaveBeenLastCalledWith('review_part_export', { input })
  await studioApi.exportPack(pack, pack, {}, approval)
  expect(invoke).toHaveBeenLastCalledWith('export_pack', { packId: pack, libraryId: pack, modules: {}, schemaVersion: 3, partReview: approval })
})

it('requires explicit consent for actual same-ID text changes and resets it between identical wearers', async () => {
  const saved = { ...work, partDesign: { packId: pack, interactions: { rules: [
    { id: 'ear', partId: 'head', gesture: 'tap' as const, line: '旧作品快照' },
  ] } } }
  const { api, state, refresh } = await mount(saved, [original])
  const [first, second] = state().pets
  const design = { packId: pack, interactions: { rules: [
    { id: 'ear', partId: 'star', gesture: 'tap' as const, lineId: 'ear-clip', stage: 'head' as const,
      whenEmotion: 'joy' as const, action: 'core:happy', emotion: 'curiosity' as const },
    { id: 'disabled', partId: 'star', gesture: 'double' as const, disabled: true },
    { id: 'other', partId: 'head', gesture: 'hold' as const, lineId: 'off' },
  ], parts: [{ id: 'star', name: '星形左耳', base: 'head' as const }], zones: { 'red-ear': 'star' } } }
  for (const pet of [first!, second!]) Object.assign(pet, {
    packId: pack, dialogue: { ...defaultDialogue(), libraryId: 'lib-private' }, partDesigns: { [pack]: design },
  })
  api.reviewParts.mockResolvedValue({
    fingerprint: 'b'.repeat(64), interactions: design.interactions, changed: true,
    original: '本只私库', originalId: 'lib-private', target: '随包邮局', targetId: pack,
    hotspots: [{ id: 'red-ear', action: 'core:idle', shape: 'rect', priority: 1, x: 0, y: 0,
      width: 0.5, height: 0.5, base: 'head', accepts: ['touch'] }],
    references: {
      ear: { before: '耳朵上有花', text: '邮包送达', changed: true, scene: 'head' },
      other: { before: null, text: '晚安', changed: false, scene: 'idle', problem: '台词场景不支持部位互动' },
    },
  })
  refresh()
  click('应用与导出')
  set('目标精灵', first!.id)
  const toggle = () => submit('合并当前精灵的部位互动')
  const confirm = '我已核对并同意使用随包库的替换正文'
  await toggle()
  expect(screen.getByText(/实际随包库.*随包邮局/)).toBeTruthy()
  expect(screen.getByText(/耳朵上有花.*邮包送达/)).toBeTruthy()
  expect(screen.getByText(/red-ear → 星形左耳/)).toBeTruthy()
  expect(screen.getByText(/星形左耳 · 单击/)).toBeTruthy()
  expect(screen.getByText(/当前情绪为喜悦/)).toBeTruthy()
  expect(screen.getByText(/动作 core:happy/)).toBeTruthy()
  expect(screen.getByText(/显式禁用/)).toBeTruthy()
  expect(screen.getByText(/本只库未找到.*off/)).toBeTruthy()
  expect(screen.getByText(/引用失效.*场景/)).toBeTruthy()
  expect(screen.queryByText(/旧作品快照/)).toBeNull()
  await submit('导出作品形象包')
  await submit('取消合并')
  expect(api.exportPack).not.toHaveBeenCalled()
  await toggle()
  click(confirm)
  set('目标精灵', second!.id)
  expect(field('合并当前精灵的部位互动').checked).toBe(false)
  await toggle()
  expect(field(confirm).checked).toBe(false)
  click(confirm)
  await submit('导出作品形象包')
  expect(api.exportPack).toHaveBeenCalledTimes(1)
  expect(api.exportPack).toHaveBeenCalledWith(pack, pack, {}, {
    input: { petId: second!.id, revision: second!.revision, studioRevision: 0, workId: work.id },
    confirmed: true, fingerprint: 'b'.repeat(64),
  })
  expect(field(confirm).checked).toBe(false)
  state().studio!.revision++
  refresh()
  expect(field('合并当前精灵的部位互动').checked).toBe(false)
})

it('keeps a zones-only design reviewable with no book and discards a late review after cancellation', async () => {
  const { api, state, refresh } = await mount(work)
  const first = state().pets[0]!
  Object.assign(first, { packId: pack, partDesigns: { [pack]: { packId: pack, interactions: {} } } })
  refresh()
  click('应用与导出')
  set('目标精灵', first.id)
  const result = { fingerprint: 'a'.repeat(64), interactions: {}, changed: false, references: {},
    hotspots: [{ id: 'red-ear', action: 'core:idle', shape: 'rect' as const, priority: 1, x: 0, y: 0,
      width: 0.5, height: 0.5, base: 'head' as const, accepts: ['touch' as const] }] }
  let done!: (value: typeof result) => void
  api.reviewParts.mockImplementationOnce(() => new Promise(resolve => { done = resolve })).mockResolvedValue(result)
  const toggle = () => submit('合并当前精灵的部位互动')
  await toggle()
  await submit('导出作品形象包')
  expect(api.exportPack).not.toHaveBeenCalled()
  await toggle()
  await act(async () => done(result))
  expect(screen.queryByText(/red-ear →/)).toBeNull()
  await toggle()
  expect(screen.getByText(/实际随包库 · 无台词库/)).toBeTruthy()
  expect(screen.getByText(/red-ear → 头部/)).toBeTruthy()
  await submit('导出作品形象包')
  expect(api.exportPack).toHaveBeenCalledWith(pack, 'none', {}, expect.objectContaining({ confirmed: false }))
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

it('copies the selected saved design into a work and requires a separate per-target choice to overwrite it', async () => {
  const { state, edit, refresh, reopen } = await mount(work)
  const source = state().pets[0]!
  const design = { packId: pack, interactions: {}, hotspots: [] }
  source.packId = pack
  source.partDesigns = { [pack]: design }
  state().pets[1]!.partDesigns = { [pack]: { packId: pack, interactions: {} } }
  refresh()
  set('目标精灵', 'antigravity')
  expect(screen.queryByText('将部位设计加入作品')).toBeNull()
  set('目标精灵', 'codex')
  click('将部位设计加入作品')
  expect(edit).not.toHaveBeenCalled()
  await submit('保存作品')
  expect(state().studio!.works[0]!.partDesign).toEqual(design)
  expect(state().studio!.works[0]!.partDesign).not.toBe(design)
  await reopen()
  click('应用与导出')
  expect(screen.getByText(/新精灵会带入作品中已保存的部位设计/)).toBeTruthy()
  set('目标精灵', 'antigravity')
  const option = () => screen.getByLabelText(/同时应用作品的部位互动/) as HTMLInputElement
  expect(screen.getByText(/替换本只在此形象已保存的部位设计/)).toBeTruthy()
  expect(option().checked).toBe(false)
  fireEvent.click(option())
  set('目标精灵', 'codex')
  set('目标精灵', 'antigravity')
  expect(option().checked).toBe(false)
  await submit('仅应用')
  expect(edit).toHaveBeenLastCalledWith({ type: 'apply', id: work.id, petId: 'antigravity', revision: 0 })
  fireEvent.click(option())
  await submit('仅应用')
  expect(edit).toHaveBeenLastCalledWith({ type: 'apply', id: work.id, petId: 'antigravity', revision: 1, parts: true })
  expect(option().checked).toBe(false)
})

it('only removes an attached part design from the work after confirming an outfit change', async () => {
  const { state, edit } = await mount({ ...work, partDesign: { packId: pack, interactions: {} } })
  set('形象', 'codex')
  expect(screen.getByText(/移除作品草稿中的部位设计/)).toBeTruthy()
  click('取消')
  expect(field('形象').value).toBe(pack)
  expect(screen.getByText('从作品移除部位设计')).toBeTruthy()
  set('形象', 'codex')
  await submit('切换形象')
  expect(edit).not.toHaveBeenCalled()
  expect(screen.queryByText('从作品移除部位设计')).toBeNull()
  await submit('保存作品')
  expect(state().studio!.works[0]!.partDesign).toBeUndefined()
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
  const { api, create, edit } = await mount(work, [original])
  click('人设与行为')
  click('添加公开人设')
  expect(screen.getByText('保存作品').matches(':disabled')).toBe(true)
  set('公开风格', '温和')
  set('公开称呼', '朋友')
  expect(screen.getByText(/卡片「设置 → 互动 → 行为规则」/)).toBeTruthy()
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
  expect(screen.queryByLabelText('行为空闲间隔')).toBeNull()
  expect(screen.queryByText('保存单宠行为')).toBeNull()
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
  const { api, state, refresh } = await mount(work, [original], {
    assetId: 0, type: 'glb', view: { yaw: 0, zoom: 1, x: 0, y: 0 },
    animations: [], expressions: [], clips: {},
  })
  const owner = state().pets[0]!
  Object.assign(owner, { packId: pack, partDesigns: { [pack]: { packId: pack, interactions: {} } } })
  refresh()
  set('目标精灵', owner.id)
  click('应用与导出')
  expect(screen.queryByLabelText('合并当前精灵的部位互动')).toBeNull()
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

it('suggests grip and touch hotspots for a release line but skips prop-only targets', async () => {
  const { api, reopen, books } = await mount(work, [original])
  const [info] = await api.listPacks()
  const area = { action: 'core:idle', shape: 'rect', base: 'body', priority: 1, x: 0, y: 0, width: 1, height: 1 }
  Object.assign(api, { listPacks: async () => [{ ...info, hotspots: [
    { ...area, id: 'belly', accepts: ['grip'] }, { ...area, id: 'ear', accepts: ['touch'] },
    { ...area, id: 'bag', accepts: ['prop'] },
  ] }] })
  await reopen()
  click('台词与语音')
  set('筛选场景', 'play')
  click('添加一句')
  set('台词正文', '落地了')
  set('互动阶段', 'body')
  expect(Array.from(field('触摸热区编号').list!.options, item => item.value)).toEqual(['belly', 'ear'])
  set('触摸热区编号', 'belly')
  await submit('另存台词库')
  expect(books.get('lib-1')?.lines.at(-1)).toMatchObject({ scene: 'play', stage: 'body', hotspot: 'belly' })
})

it('checks and previews local semantic conditions and persists them without playing speech', async () => {
  const { api, books, preview, sample, summon } = await mount(work, [original])
  click('台词与语音')
  set('筛选场景', 'head')
  click('添加一句')
  set('台词正文', '左耳收到！')
  set('互动阶段', 'head')
  set('触摸热区编号', '左耳')
  expect(screen.getByText('另存台词库').matches(':disabled')).toBe(true)
  set('触摸热区编号', 'ear')
  expect(screen.getByText(/摸头 · ear \//)).toBeTruthy()
  await submit('另存台词库')
  expect(books.get('lib-1')?.lines.at(-1)).toMatchObject({
    scene: 'head', stage: 'head', hotspot: 'ear', voice: 'silent',
  })
  for (const fn of [summon, sample, preview, api.generate]) expect(fn).not.toHaveBeenCalled()
})

it('lists all 16 overlays by original and installation and invalidates stale cleanup consent', async () => {
  const { state, refresh, saveProfile } = await mount(work, [original], undefined, 'codex')
  const [owner, twin] = state().pets
  const designs = Object.fromEntries(Array.from({ length: 16 }, (_, i) => {
    const packId = i ? 'old-' + i : pack
    return [packId, { packId, interactions: {}, hotspots: [{ id: 'ear', action: 'core:idle', base: 'head',
      priority: 1, accepts: ['touch'], x: .1, y: .1, width: .2, height: .2, shape: 'rect' }] }]
  }))
  Object.assign(owner!, { name: '同名', packId: pack, partDesigns: designs })
  Object.assign(twin!, { name: '同名', packId: null, partDesigns: designs })
  refresh()
  fireEvent.click(await screen.findByText(/管理部位设计 · 已用 16\/16 · 剩余 0 套（已满）/))
  expect(screen.getByText('当前穿戴 · 在库 · 小狐狸')).toBeTruthy()
  expect(screen.getAllByText(/二维区域 1 .*自定义规则 0/)).toHaveLength(16)
  expect(screen.queryByLabelText('清理设计 ' + pack)).toBeNull()
  click('清理设计 old-1')
  expect(screen.getByText(/同名 · codex.*old-1/)).toBeTruthy()
  click('取消清理')
  expect(saveProfile).not.toHaveBeenCalled()
  click('清理设计 old-1')
  owner!.revision++
  refresh()
  expect(screen.queryByText('确认清理这套设计')).toBeNull()
  click('清理设计 old-1')
  set('部位互动精灵', twin!.id)
  expect(screen.queryByText('确认清理这套设计')).toBeNull()
  expect(screen.getByText(/内置形象使用默认互动/)).toBeTruthy()
  fireEvent.click(screen.getByText(/管理部位设计 · 已用 16\/16/))
  click('清理设计 old-2')
  expect(screen.getByText(/同名 · antigravity.*old-2/)).toBeTruthy()
  await submit('确认清理这套设计')
  expect(saveProfile).toHaveBeenCalledExactlyOnceWith(twin, { forgetPartDesign: 'old-2' })
})

it('never offers cleanup during an inventory failure or for a missing current installation', async () => {
  const { state, api, reopen, saveProfile } = await mount(work, [original], undefined, 'codex')
  Object.assign(state().pets[0]!, { packId: 'gone', partDesigns: {
    gone: { packId: 'gone', interactions: {} },
    old: { packId: 'old', interactions: {} },
  } })
  vi.spyOn(api, 'listPacks').mockRejectedValueOnce('读取失败')
  await reopen()
  fireEvent.click(await screen.findByText(/管理部位设计 · 已用 2\/16/))
  expect(screen.getByText(/无法核对形象库/)).toBeTruthy()
  expect(screen.queryByLabelText(/清理设计 /)).toBeNull()
  await submit('重新核对形象库')
  expect(screen.getByText('当前穿戴 · 库中未找到')).toBeTruthy()
  expect(screen.queryByLabelText('清理设计 gone')).toBeNull()
  expect(screen.getByLabelText('清理设计 old')).toBeTruthy()
  expect(saveProfile).not.toHaveBeenCalled()
})
