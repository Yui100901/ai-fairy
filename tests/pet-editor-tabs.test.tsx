// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Editor } from '../src/profiles/Editor'
import { defaults } from '../src/profiles/model'
import { load, save } from '../src/panels/chat/memory/api'
import { standard, type Settings } from '../src/social/model'

vi.mock('../src/panels/chat/memory/api', () => ({ load: vi.fn(), save: vi.fn() }))
vi.mock('../src/appearance/Fairy', async () => {
  const { useContext } = await import('react')
  const { CoveredPreviews } = await import('../src/appearance/previewVisibility')
  return { Fairy: () => <span data-testid="preview" data-covered={useContext(CoveredPreviews)} /> }
})

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

function props() {
  const snapshot = defaults()
  return {
    original: snapshot.pets[0]!, persistent: false, onSave: vi.fn(async () => {}), onClose: vi.fn(),
    modelSettings: { snapshot, preview: false, readOnly: false, save: vi.fn(async () => snapshot) },
  }
}
const tab = (name: string) => screen.getByRole('tab', { name })
const go = (name: string) => fireEvent.click(tab(name))
const button = (name: string) => screen.getByRole('button', { name })
const edit = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('links one active panel to its tab, wraps focus and skips private controls on unsupported hosts', () => {
  render(<Editor {...props()} modelSettings={undefined} />)
  const list = screen.getByRole('tablist', { name: '精灵设置分区' })
  expect(list.querySelectorAll('[role=tab]')).toHaveLength(5)
  expect(screen.queryByRole('tab', { name: '人设与记忆' })).toBeNull()
  const selected = (name: string) => {
    const current = screen.getByRole('tab', { selected: true })
    const panel = screen.getByRole('tabpanel')
    expect(current).toBe(tab(name))
    expect(current.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.getAttribute('aria-labelledby')).toBe(current.id)
    expect(screen.getAllByRole('tab').filter(v => v.tabIndex === 0)).toEqual([current])
    return current
  }
  let current = selected('基础设置')
  expect(document.activeElement).toBe(current)
  expect(screen.queryByTestId('preview')).toBeNull()
  for (const [key, name] of [['ArrowLeft', '互动'], ['ArrowRight', '基础设置'], ['End', '互动'],
    ['Home', '基础设置'], ['ArrowRight', '形象']] as const) {
    fireEvent.keyDown(current, { key })
    current = selected(name)
    expect(document.activeElement).toBe(current)
  }
  const preview = screen.getAllByTestId('preview')[0]!
  expect(preview.dataset.covered).toBe('false')
  go('语音')
  expect(preview.dataset.covered).toBe('true')
  expect(screen.getByLabelText('离线朗读音色')).toBeTruthy()
  expect(load).not.toHaveBeenCalled()
})

it('keeps the drafts, focuses a hidden invalid alias and saves only one scoped patch', async () => {
  const initial = props()
  render(<Editor {...initial} />)
  edit('昵称', '   ')
  go('形象')
  fireEvent.click(button('星猫'))
  expect(button('保存').matches(':disabled')).toBe(true)
  fireEvent.click(button('前往基础设置'))
  expect(document.activeElement).toBe(tab('基础设置'))
  edit('昵称', '新名字')
  fireEvent.click(button('500%'))
  go('语音')
  const aliases = screen.getByLabelText('语音别名')
  edit('语音别名', '1，2，3，4，5，6，7，8，9')
  go('互动')
  fireEvent.click(button('保存'))
  expect(initial.onSave).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toMatch(/8 个别名/)
  expect(document.activeElement).toBe(aliases)
  edit('语音别名', '小一，小二、小一')
  go('模型')
  fireEvent.click(button('保存'))
  await waitFor(() => expect(initial.onClose).toHaveBeenCalledOnce())
  expect(initial.onSave).toHaveBeenCalledExactlyOnceWith(initial.original, {
    name: '新名字', appearance: 'antigravity', scale: 5, aliases: ['小一', '小二'],
  })
  expect(initial.modelSettings.save).not.toHaveBeenCalled()
  expect(load).not.toHaveBeenCalled()
})

it('keeps a model draft separate and bases the later profile update on the saved model revision', async () => {
  const initial = props()
  const changed = { ...initial.original, revision: 2, chat: { ...initial.original.chat!, mode: 'off' as const } }
  initial.modelSettings.save.mockResolvedValue({ ...initial.modelSettings.snapshot, pets: [changed] })
  render(<Editor {...initial} initialPage="model" />)
  expect(document.activeElement).toBe(tab('模型'))
  edit('聊天方式', 'off')
  go('基础设置')
  edit('昵称', '丸子')
  expect(button('保存').matches(':disabled')).toBe(true)
  fireEvent.click(button('前往模型'))
  expect((screen.getByLabelText('聊天方式') as HTMLSelectElement).value).toBe('off')
  fireEvent.click(button('保存模型绑定'))
  fireEvent.click(await screen.findByRole('button', { name: '确认保存模型绑定' }))
  await screen.findByText('聊天模型已保存。')
  await waitFor(() => expect(button('保存').matches(':disabled')).toBe(false))
  expect(initial.modelSettings.save).toHaveBeenCalledOnce()
  expect(initial.onSave).not.toHaveBeenCalled()
  fireEvent.click(button('保存'))
  await waitFor(() => expect(initial.onSave).toHaveBeenCalledExactlyOnceWith(changed, { name: '丸子' }))
})

it('reads personal data only on request and protects both persona and fact drafts from a profile submit', async () => {
  const initial = props()
  vi.mocked(load).mockResolvedValue({
    petId: initial.original.id, sessionOnly: true, revision: 1, personaRevision: 1, memoryRevision: 1,
    spaceId: 'test', enabled: true, facts: [],
    persona: { address: '', style: '', boundaries: '', relationship: '', personality: '', instructions: '', examples: '' },
  })
  render(<Editor {...initial} />)
  go('模型')
  expect(load).not.toHaveBeenCalled()
  go('人设与记忆')
  await screen.findByLabelText('如何称呼我')
  edit('如何称呼我', '伙伴')
  fireEvent.click(button('新增事实'))
  edit('主题', '阅读')
  go('语音')
  expect(button('保存').matches(':disabled')).toBe(true)
  fireEvent.click(button('前往人设与记忆'))
  expect(screen.getByDisplayValue('伙伴')).toBeTruthy()
  expect(screen.getByDisplayValue('阅读')).toBeTruthy()
  expect(load).toHaveBeenCalledExactlyOnceWith(initial.original.id)
  fireEvent.click(button('还原草稿'))
  expect(button('保存').matches(':disabled')).toBe(true)
  fireEvent.click(button('取消编辑'))
  await waitFor(() => expect(button('保存').matches(':disabled')).toBe(false))
  expect(save).not.toHaveBeenCalled()
  expect(initial.onSave).not.toHaveBeenCalled()
})

it('retains interaction drafts across a failed refresh without writing stale data or shortcuts', async () => {
  const initial = props()
  const value: Settings = { storage: true, pairs: [], config: {
    revision: 7, mode: 'daily', memory: false, reduced: false, experimental: false, pauseUntil: 0,
    pets: { antigravity: standard }, abilities: {}, exclusions: [],
  } }
  const life = { value, failed: false, refresh: vi.fn(), save: vi.fn(async () => {}) }
  const view = render(<Editor {...initial} life={life} />)
  edit('昵称', '小果')
  go('互动')
  fireEvent.click(screen.getByLabelText('注视鼠标'))
  go('基础设置')
  view.rerender(<Editor {...initial} life={{ ...life, value: undefined, failed: true }} />)
  fireEvent.click(button('前往互动'))
  expect(button('保存互动偏好').matches(':disabled')).toBe(true)
  fireEvent.click(button('重试读取桌面互动'))
  expect(life.refresh).toHaveBeenCalledOnce()
  view.rerender(<Editor {...initial} life={life} />)
  expect((screen.getByLabelText('注视鼠标') as HTMLInputElement).checked).toBe(true)
  fireEvent.click(button('保存互动偏好'))
  await screen.findByText('已保存互动偏好')
  expect(life.save).toHaveBeenCalledExactlyOnceWith({
    ...value.config, pets: { antigravity: standard, codex: { ...standard, gaze: true } },
  })
  expect(initial.onSave).not.toHaveBeenCalled()
  await waitFor(() => expect(button('保存').matches(':disabled')).toBe(false))

  fireEvent.click(screen.getByLabelText('跟着敲键盘'))
  view.rerender(<Editor {...initial} life={{ ...life, value: undefined, failed: true }} />)
  expect(button('保存互动偏好').matches(':disabled')).toBe(true)
  fireEvent.click(button('放弃互动修改'))
  fireEvent.click(button('保存'))
  await waitFor(() => expect(initial.onSave).toHaveBeenCalledExactlyOnceWith(initial.original, { name: '小果' }))
  expect(life.save).toHaveBeenCalledOnce()
})
