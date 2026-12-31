// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../App'
import type { Desktop } from '../desktop'
import { FloatingPet } from '../pet/FloatingPet'
import { pets } from '../preview/model'
import { standard, type Settings } from '../social/model'
import { defaultStudio } from '../studio/model'
import { studioApi } from '../studio/api'
import { MappingPanel } from '../work/MappingPanel'
import { readMapping, saveMapping } from '../work/visual'
import { Editor } from './Editor'
import { categoryLabels, planCopy } from './actionCategories'
import { defaults, type Profile } from './model'

vi.mock('../appearance/Fairy', () => ({ Fairy: () => <span data-testid="preview" /> }))
beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => { cleanup(); localStorage.clear() })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const go = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
function setup() {
  const snapshot = defaults()
  const [target, source] = snapshot.pets as [Profile, Profile]
  source.name = target.name
  source.behavior = { idleSeconds: 30, events: { idle: { action: 'sleep' }, land: { action: 'tired' } } }
  target.behavior = { events: { head: { enabled: false } } }
  const save = vi.fn(async () => {})
  const value: Settings = { storage: true, pairs: [], config: {
    revision: 4, mode: 'off', memory: false, reduced: false, experimental: false, pauseUntil: 0,
    pets: { [source.id]: { ...standard, move: true, contact: true, temperament: 'brave', sideImpact: 'stop', physics: 'heavy' } }, abilities: {}, exclusions: [],
  } }
  const props = {
    original: target, persistent: true, onSave: vi.fn(async () => {}), onClose: vi.fn(),
    modelSettings: { snapshot, preview: false, readOnly: false, save: vi.fn(async () => snapshot) },
    studio: { api: { loadBook: vi.fn() }, studio: defaultStudio(), edit: vi.fn() },
    life: { value, failed: false, refresh: vi.fn(), save },
  }
  render(<Editor {...props} group={{ mode: 'free', copies: [1] }} initialPage="actions" />)
  return { target, source, save, props }
}

it('opens the same original in the part editor only after pending profile changes are accepted', async () => {
  const original = defaults().pets[0]!
  const onOpenParts = vi.fn()
  const onClose = vi.fn()
  const onSave = vi.fn(async () => {}).mockRejectedValueOnce('形象已更新')
  render(<Editor original={original} persistent onOpenParts={onOpenParts} onClose={onClose} onSave={onSave} />)
  set('昵称', ' ')
  go('互动')
  click('部位互动')
  expect(screen.getByRole('tab', { name: '基础设置', selected: true })).toBeTruthy()
  expect(onOpenParts).not.toHaveBeenCalled()
  set('昵称', '小树')
  go('互动')
  click('部位互动')
  click('取消')
  expect(onSave).not.toHaveBeenCalled()
  expect(onOpenParts).not.toHaveBeenCalled()
  click('部位互动')
  await act(async () => { click('保存并打开部位互动') })
  expect(screen.getByText('形象已更新')).toBeTruthy()
  expect(onOpenParts).not.toHaveBeenCalled()
  click('部位互动')
  await act(async () => { click('保存并打开部位互动') })
  expect(onSave).toHaveBeenLastCalledWith(original, { name: '小树' })
  expect(onOpenParts).toHaveBeenCalledTimes(1)
  expect(onClose).not.toHaveBeenCalled()
})

it('opens part editing immediately when the profile is clean', () => {
  const onOpenParts = vi.fn()
  const onSave = vi.fn()
  render(<Editor original={defaults().pets[0]!} persistent onOpenParts={onOpenParts} onClose={vi.fn()} onSave={onSave} />)
  go('互动')
  click('部位互动')
  expect(onSave).not.toHaveBeenCalled()
  expect(onOpenParts).toHaveBeenCalledOnce()
})

it('routes six categories by keyboard and reuses one draft through old and new deep links', async () => {
  const { props, target, save } = setup()
  const list = within(screen.getByRole('tablist', { name: '动作场景' }))
  expect(list.getAllByRole('tab').map(t => t.textContent)).toEqual(Object.values(categoryLabels))
  expect(screen.getByText(/正在设置原件/)).toBeTruthy()
  set('行为空闲间隔', '75')
  fireEvent.click(screen.getByText(/空闲预演/))
  expect(screen.getByText(/静音预演基础姿势/)).toBeTruthy()
  fireEvent.keyDown(list.getByRole('tab', { selected: true }), { key: 'ArrowRight' })
  expect(document.activeElement).toBe(list.getByRole('tab', { name: '与我互动' }))
  expect(screen.queryByText(/静音预演基础姿势/)).toBeNull()
  fireEvent.click(screen.getByLabelText('注视鼠标'))
  expect(screen.queryByLabelText('重力与抛掷')).toBeNull()
  go('桌面物理')
  fireEvent.click(screen.getByLabelText('重力与抛掷'))
  go('伙伴互动')
  set('预设来源', 'antigravity')
  fireEvent.click(screen.getByText('复制到互动草稿'))
  click('保存互动偏好')
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    pets: expect.objectContaining({ codex: { ...standard, gravity: true, gaze: true, temperament: 'brave' } }),
  })))
  click('原互动分区')
  go('行为规则')
  expect(screen.getByLabelText<HTMLInputElement>('行为空闲间隔').value).toBe('75')
  click('按六类动作设置')
  go('提醒与监控')
  expect(screen.getByLabelText<HTMLSelectElement>('网速').value).toBe('off')
  set('网速', 'always')
  click('前往本只额度设置')
  expect(screen.getByRole('tab', { name: '基础设置', selected: true })).toBeTruthy()
  click('保存')
  expect(props.onSave).toHaveBeenCalledExactlyOnceWith(target, {
    networkStrip: 'always', behavior: { events: { head: { enabled: false } }, idleSeconds: 75 },
  })
})

it('previews differences without applying permissions or silently replacing settings from another category', async () => {
  const { props, target, source } = setup()
  set('复制来源', source.id)
  expect(screen.getByText(/继承 → 30/)).toBeTruthy()
  expect(props.onSave).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('复制到本只草稿'))
  go('桌面物理')
  set('复制来源', source.id)
  fireEvent.click(screen.getByText('复制到本只草稿'))
  click('本类恢复继承')
  go('日常自主')
  click('保存')
  await waitFor(() => expect(props.onSave).toHaveBeenCalledExactlyOnceWith(target, {
    behavior: { idleSeconds: 30, events: { idle: { action: 'sleep' }, head: { enabled: false } } },
  }))
  expect(props.life.save).not.toHaveBeenCalled()
})

it('never copies library IDs into a foreign book, external pins, or credentials into a patch', () => {
  const [target, source] = defaults().pets as [Profile, Profile]
  source.behavior = { events: { head: { action: 'touched', lineIds: ['same-id'], cooldown: 0 } } }
  source.shortcuts = ['other/picnic:tea']
  source.accountRef = 'private'
  source.alerts = false
  source.packId = 'other-pack'
  target.packId = 'mine'
  target.behavior = { events: { head: { lineIds: ['kept'] } } }
  const plan = planCopy('touch', source, target, defaultStudio())
  expect(plan.skipped).toHaveLength(2)
  expect(plan.patch).toEqual({ behavior: { events: { head: { lineIds: ['kept'], cooldown: 0, action: 'touched' } } } })
  expect(planCopy('daily', source, target, defaultStudio()).patch).toEqual({})
  expect(planCopy('notices', source, target, defaultStudio()).patch).toEqual({})
})

it('routes same-name pets from settings to the correct original and clears the deep link on close', async () => {
  const snapshot = defaults()
  const target = snapshot.pets[1]!
  target.name = snapshot.pets[0]!.name
  const update = vi.fn(async () => snapshot)
  const host = {
    profiles: { list: async () => snapshot, visual: async () => snapshot.pets[0]!, update,
      editStudio: async () => snapshot, recover: async () => snapshot, watch: async () => () => {} },
    studio: { ...studioApi, listPacks: async () => [], listBooks: async () => [], loadBook: async () => null },
    list: async () => [], watch: async () => () => {}, show: async () => {}, drag: async () => {},
  } satisfies Desktop
  render(<Workbench host={host} />)
  fireEvent.click(await screen.findByRole('button', { name: '小白 · antigravity的动作' }))
  click('部位互动')
  expect((await screen.findByLabelText('部位互动精灵', {}, { timeout: 10000 }) as HTMLSelectElement).value).toBe(target.id)
  expect(screen.queryByRole('dialog', { name: '精灵设置' })).toBeNull()
  expect(update).not.toHaveBeenCalled()
  click('关闭工作台')
  await act(async () => { click('精灵工作台') })
  expect(screen.getByLabelText('我的作品')).toBeTruthy()
  expect(screen.queryByLabelText('部位互动精灵')).toBeNull()
})

it('opens only the selected original from card and caller-bound menu events without replacing another draft', async () => {
  const snapshot = defaults()
  snapshot.pets[1]!.name = snapshot.pets[0]!.name
  let show!: (id: string) => void
  const stop = vi.fn(() => {})
  const host = {
    profiles: { list: async () => snapshot, visual: async () => snapshot.pets[0]!, update: async () => snapshot,
      recover: async () => snapshot, watch: async () => () => {} },
    list: async () => [], watch: async () => () => {}, show: async () => {}, drag: async () => {},
    watchActions: vi.fn(async callback => { show = callback; return stop }),
  } satisfies Desktop
  const view = render(<Workbench host={host} />)
  const card = await screen.findByRole('button', { name: '小白 · antigravity的动作' })
  fireEvent.click(card)
  expect(screen.getByRole('dialog').querySelector('small')?.title).toBe('antigravity')
  go('基础设置')
  set('昵称', '草稿')
  act(() => show('codex'))
  expect(screen.getByDisplayValue('草稿')).toBeTruthy()
  expect(screen.getByText(/当前草稿已保留/)).toBeTruthy()
  click('关闭设置')
  act(() => show('missing'))
  expect(screen.queryByRole('dialog')).toBeNull()
  act(() => show('codex'))
  expect(screen.getByRole('dialog').querySelector('small')?.title).toBe('codex')
  expect(host.watchActions).toHaveBeenCalledOnce()
  view.unmount()
  expect(stop).toHaveBeenCalledOnce()
  const openActions = vi.fn(async () => {})
  render(<FloatingPet host={{ ...host, profiles: undefined, openActions }} pet={pets[0]} />)
  fireEvent.contextMenu(screen.getByLabelText('摸摸小白的头'))
  click('动作设置')
  expect(openActions.mock.calls).toEqual([[]])
})

it('copies only the configured work mappings after explicit review and detects concurrent changes', () => {
  const roster = defaults().pets
  saveMapping('antigravity', { failed: 'tired' })
  render(<MappingPanel id="codex" roster={roster} />)
  set('工作表现来源', 'antigravity')
  expect(readMapping('codex')).toEqual({})
  saveMapping('codex', { busy: 'happy' })
  fireEvent.click(screen.getByText('确认复制并立即保存'))
  expect(readMapping('codex')).toEqual({ busy: 'happy' })
  fireEvent.click(screen.getByText('重新读取并核对工作表现'))
  fireEvent.click(screen.getByText('确认复制并立即保存'))
  expect(readMapping('codex')).toEqual({ busy: 'happy', failed: 'tired' })
})

it('applies and resets one response template without losing an action, another scene or a zero interval', async () => {
  const { props, target } = setup()
  set('行为空闲间隔', '0')
  set('空闲响应模板', 'often')
  go('与我互动')
  set('摸头响应模板', 'rare')
  set('玩耍响应模板', 'off')
  go('日常自主')
  expect(screen.getByLabelText<HTMLSelectElement>('空闲响应模板').value).toBe('often')
  set('空闲响应模板', 'inherit')
  click('原互动分区')
  go('行为规则')
  expect(screen.getByLabelText<HTMLInputElement>('摸头冷却').value).toBe('60')
  set('摸头动作', 'touched')
  click('按六类动作设置')
  go('与我互动')
  set('摸头响应模板', 'inherit')
  click('保存')
  await waitFor(() => expect(props.onSave).toHaveBeenCalledExactlyOnceWith(target, {
    behavior: { idleSeconds: 0, events: { head: { action: 'touched' }, play: { enabled: false } } },
  }))
  expect(props.life.save).not.toHaveBeenCalled()
})

it('checks the loaded library and scene before copying line candidates even when both books have the same ID', () => {
  const [target, source] = defaults().pets as [Profile, Profile]
  source.packId = target.packId = 'shared'
  source.behavior = { events: { play: { lineIds: ['x'], enabled: false } } }
  target.behavior = { events: { play: { lineIds: ['keep'] } } }
  const line = { id: 'x', scene: 'play' as const, text: '合成', voice: 'silent' as const, cooldown: 0, priority: 1, weight: 1 }
  const book = { id: 'shared', name: '测试', lines: [line] }
  const plan = (lines = book.lines) => planCopy('touch', source, target, defaultStudio(), { ...book, lines })
  expect(plan().patch.behavior?.events?.play?.lineIds).toEqual(['x'])
  expect(plan([]).patch.behavior?.events?.play).toEqual({ lineIds: ['keep'], enabled: false })
  const moved = planCopy('touch', source, target, defaultStudio(), { ...book, lines: [{ ...line, scene: 'head' }] })
  expect(moved.skipped.join('')).toContain('场景不符')
  expect(moved.patch.behavior?.events?.play?.lineIds).toEqual(['keep'])
  expect(planCopy('touch', source, target, defaultStudio()).patch.behavior?.events?.play?.lineIds).toEqual(['keep'])
})

it('navigates from the debugger to traits and then partners without losing the same original or draft', async () => {
  const { props, save } = setup()
  set('行为空闲间隔', '75')
  click('性格与心理')
  expect(await screen.findByText(/浏览器预览无法读取桌面心理配置/)).toBeTruthy()
  go('查看心理状态')
  expect(await screen.findByRole('button', { name: '现场只读' }, { timeout: 5000 })).toBeTruthy()
  expect(screen.getByText(/原件 codex · 形象/)).toBeTruthy()
  click('编辑心理配置')
  expect(screen.getByRole('tab', { name: '性格与心理', selected: true })).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: '前往伙伴互动' }))
  expect(screen.getByRole('tab', { name: '伙伴互动', selected: true })).toBeTruthy()
  go('日常自主')
  expect((screen.getByLabelText('行为空闲间隔') as HTMLInputElement).value).toBe('75')
  expect(props.onSave).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('copies the side policy alone and keeps the same pending value in the legacy controls', async () => {
  const { save, source } = setup()
  go('桌面物理')
  fireEvent.click(screen.getByLabelText('重力与抛掷'))
  set('抛掷预设', 'spring')
  set('预设来源', source.id)
  expect(screen.getByText(/按力度反弹 → 碰边即停/)).toBeTruthy()
  fireEvent.click(screen.getByText('仅复制快速侧碰到互动草稿'))
  expect(save).not.toHaveBeenCalled()
  click('原互动分区')
  expect(screen.getByLabelText<HTMLSelectElement>('抛到屏幕侧边时').value).toBe('stop')
  click('保存互动偏好')
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    pets: expect.objectContaining({ codex: { ...standard, gravity: true, physics: 'spring', sideImpact: 'stop' } }),
  })))
})
