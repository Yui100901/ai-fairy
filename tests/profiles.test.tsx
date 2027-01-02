// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { demoAction, openDemo, toggleDemoPet } from './demoHelpers'
import { Workbench, FloatingPet } from '../src/App'
import type { Desktop } from '../src/desktop'
import { maskRows } from '../src/pet/hitMap'
import { pets } from '../src/preview/model'
import { defaults, type ProfileApi, type Snapshot } from '../src/profiles/model'
import { defaultTts, initialService, type TtsApi } from '../src/voice/tts'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function editorPage(name: string) {
  const dialog = within(screen.getByRole('dialog', { name: '精灵设置' }))
  fireEvent.click(dialog.getByRole('tab', { name }))
  return within(dialog.getByRole('tabpanel', { name }))
}

function mock(snapshot: Snapshot = defaults()) {
  let changed: () => void = () => {}
  const profiles = {
    list: vi.fn(async () => snapshot),
    visual: vi.fn(async () => snapshot.pets[0]!),
    update: vi.fn<ProfileApi['update']>().mockResolvedValue(snapshot),
    recover: vi.fn<ProfileApi['recover']>().mockResolvedValue(defaults()),
    watch: vi.fn(async (listener: () => void) => {
      changed = listener
      return vi.fn()
    }),
  }
  const host = {
    profiles, list: vi.fn(async () => ['codex' as const]), watch: vi.fn(async () => vi.fn()),
    show: vi.fn(async () => {}), drag: vi.fn(async () => {}), recall: vi.fn(async () => {}),
    resize: vi.fn(async () => {}),
  } satisfies Desktop
  return { profiles, host, emit: () => changed() }
}

it('keeps the same identity when two pets share a skin and saves just the diff', async () => {
  const { host, profiles } = mock()
  render(<Workbench host={host} />)
  const edit = screen.getByRole('button', { name: '设置小白' })
  await waitFor(() => expect(edit.hasAttribute('disabled')).toBe(false))
  fireEvent.click(edit)
  fireEvent.click(editorPage('形象').getByText('星猫'))
  fireEvent.change(editorPage('基础设置').getByLabelText('昵称'), { target: { value: ' 新名字 ' } })
  fireEvent.click(screen.getByText('保存'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(profiles.update).toHaveBeenCalledWith('codex', 0, { name: '新名字', appearance: 'antigravity' })
  fireEvent.click(screen.getByText('找回桌面精灵'))
  expect(host.recall).toHaveBeenCalledOnce()
})

it('inherits speech settings across copies and only resets the selected owner of a shared skin', async () => {
  const snapshot = defaults()
  snapshot.tts = defaultTts()
  snapshot.tts.global.speed = 0.9
  snapshot.groups = { codex: { mode: 'sync', copies: [1] } }
  snapshot.pets[1]!.appearance = 'codex'
  snapshot.pets[1]!.tts = { speed: 1.2 }
  const { host, profiles } = mock(snapshot)
  profiles.update.mockRejectedValueOnce(new Error('stale'))
  render(<Workbench host={host} />)
  await waitFor(() => expect(screen.getByLabelText('设置小白').hasAttribute('disabled')).toBe(false))
  fireEvent.click(screen.getByLabelText('设置小白'))
  editorPage('对话设置')
  expect(await screen.findByText(/临时副本共用原件语音/)).toBeTruthy()
  expect(screen.getByText('0.9×')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('关闭设置'))
  fireEvent.click(screen.getByLabelText('设置星星'))
  editorPage('对话设置')
  expect((await screen.findByLabelText('语速') as HTMLInputElement).value).toBe('1.2')
  fireEvent.click(screen.getByLabelText('恢复继承语速'))
  fireEvent.click(screen.getByText('保存'))
  expect((await screen.findByRole('alert')).textContent).toContain('未保存')
  expect(screen.getByText('0.9×')).toBeTruthy()
  expect(profiles.update).toHaveBeenCalledExactlyOnceWith('antigravity', 0, { tts: {} })
  expect(snapshot.pets[1]!.tts).toEqual({ speed: 1.2 })
})

it('keeps the preview separate and suppresses only the muted reminder', async () => {
  render(<Workbench />)
  fireEvent.click(screen.getByLabelText('设置小白'))
  fireEvent.click(screen.getByLabelText('额度提醒'))
  fireEvent.change(screen.getByLabelText('昵称'), { target: { value: '糯米' } })
  fireEvent.click(screen.getByText('保存'))
  await screen.findByRole('article', { name: '糯米' })
  openDemo()
  const pet = within(screen.getByRole('article', { name: '糯米' }))
  demoAction('模拟低额')
  expect(pet.getByText('8%')).toBeTruthy()
  expect(pet.getByRole('status').textContent).toBe('')
  demoAction('摸摸头')
  expect(pet.getByText('再摸一下！')).toBeTruthy()
  toggleDemoPet('星星')
  toggleDemoPet('糯米')
  const second = within(screen.getByRole('article', { name: '星星' }))
  demoAction('模拟低额')
  expect(second.getByText('只剩 8% 啦')).toBeTruthy()
})

it('keeps browser speech preferences on this page and omits network and credential controls', async () => {
  const preview = render(<Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: '对话设置' }))
  fireEvent.click(screen.getByRole('tab', { name: '语音模型与朗读' }))
  expect(await screen.findByText(/浏览器预览仅本页生效/)).toBeTruthy()
  expect(screen.queryByText(/新增 ?OpenAI|新增自定义 HTTP/)).toBeNull()
  fireEvent.click(screen.getByText('全局朗读'))
  fireEvent.click(screen.getByLabelText('自定义语速'))
  fireEvent.change(screen.getByLabelText('语速'), { target: { value: '0.9' } })
  fireEvent.click(screen.getByText('保存全局设置'))
  await screen.findByText('语音设置已保存。')
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  fireEvent.click(screen.getByLabelText('设置星星'))
  editorPage('对话设置')
  expect(await screen.findByText('0.9×')).toBeTruthy()
  preview.unmount()
  render(<Workbench />)
  fireEvent.click(screen.getByLabelText('设置星星'))
  editorPage('对话设置')
  await screen.findByLabelText('朗读服务')
  expect(screen.queryByText('0.9×')).toBeNull()
})

it.each([['全局朗读', '本只模型设置'], ['编辑与试听', '本只朗读设置']])(
  'drops %s confirmation and cancels its pending request when %s covers the draft', async (entry, modal) => {
    const decode = vi.fn()
    vi.stubGlobal('AudioContext', class { decodeAudioData = decode; async close() {} })
    const snapshot = defaults()
    const config = snapshot.tts = defaultTts()
    config.services.push({ ...initialService('openai'), serviceId: 'voice-a', enabled: true,
      url: 'https://tts.example.test/v1', model: 'sample', defaults: { voice: 'demo' } })
    config.global.serviceId = 'voice-a'
    const { host, profiles } = mock(snapshot)
    let late!: (bytes: ArrayBuffer) => void
    const tts = {
      status: vi.fn(async () => ({})), cancel: vi.fn(async () => {}),
      synthesize: vi.fn<TtsApi['synthesize']>(() => new Promise(resolve => { late = resolve })),
    }
    render(<Workbench host={{ ...host, tts, profiles: { ...profiles, saveTts: vi.fn() } }} />)
    const click = (name: string) => fireEvent.click(screen.getByText(name))
    fireEvent.click(await screen.findByLabelText('小白的对话与朗读'))
    click('语音模型与朗读')
    await screen.findByText('全局朗读')
    fireEvent.click(screen.getAllByText(entry).at(-1)!)
    const sample = screen.getByLabelText('试听短句') as HTMLTextAreaElement
    fireEvent.change(sample, { target: { value: '保留这句' } })
    click('试听')
    expect(screen.getByText('确认发送试听')).toBeTruthy()
    click('语音输入与点名')
    click('语音模型与朗读')
    expect(screen.queryByText('确认发送试听')).toBeNull()
    expect(tts.synthesize).not.toHaveBeenCalled()
    click('试听')
    click('确认发送试听')
    await waitFor(() => expect(tts.synthesize).toHaveBeenCalledOnce())
    click(modal)
    expect(tts.cancel).toHaveBeenCalledOnce()
    await act(async () => late(new ArrayBuffer(32)))
    expect(decode).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('关闭设置'))
    expect(screen.getByLabelText('试听短句')).toBe(sample)
    expect(sample.value).toBe('保留这句')
    expect(screen.queryByText('停止试听')).toBeNull()
    expect(tts.synthesize).toHaveBeenCalledOnce()
  },
)

it('leaves the draft editable if the native update fails', async () => {
  const { host, profiles } = mock()
  profiles.update.mockRejectedValueOnce(new Error('stale'))
  render(<Workbench host={host} />)
  await waitFor(() => expect(screen.getByLabelText('设置小白').hasAttribute('disabled')).toBe(false))
  fireEvent.click(screen.getByLabelText('设置小白'))
  fireEvent.change(screen.getByLabelText('昵称'), { target: { value: '草稿' } })
  fireEvent.click(screen.getByText('保存'))
  expect((await screen.findByRole('alert')).textContent).toContain('未保存')
  expect((screen.getByLabelText('昵称') as HTMLInputElement).value).toBe('草稿')
})

it('requires a recovery choice for damaged settings and prevents future-version overwrite', async () => {
  const { host, profiles } = mock({ ...defaults(), status: 'damaged', hasBackup: true })
  const view = render(<Workbench host={host} />)
  await screen.findByText('恢复备份')
  expect(profiles.recover).not.toHaveBeenCalled()
  expect(screen.getByLabelText('设置小白').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByText('恢复备份'))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(profiles.recover).toHaveBeenCalledWith('backup')
  view.unmount()
  render(<Workbench host={mock({ ...defaults(), status: 'future' }).host} />)
  expect((await screen.findByRole('alert')).textContent).toContain('较新版本')
  expect(screen.queryByText('使用默认设置')).toBeNull()
})

it('updates an open window from its own visual snapshot and resizes it', async () => {
  const { host, profiles, emit } = mock()
  render(<FloatingPet pet={pets[0]} host={host} />)
  await waitFor(() => expect(profiles.visual).toHaveBeenCalled())
  profiles.visual.mockResolvedValueOnce({ ...defaults().pets[0]!, name: '小月', scale: 1.5, shortcuts: ['jump'] })
  await act(async () => emit())
  fireEvent.contextMenu(screen.getByRole('main', { name: '小月' }))
  expect(screen.getByText('蹦蹦跳')).toBeTruthy()
  expect(screen.queryByText('抛球')).toBeNull()
  expect(screen.getByLabelText('收起小月')).toBeTruthy()
  expect(host.resize).toHaveBeenCalledOnce()
  expect(profiles.list).not.toHaveBeenCalled()
})

it('keeps opaque spans in logical pixels at 2x and ignores the hover strip', () => {
  const data = new Uint8ClampedArray(8 * 4 * 4)
  for (const x of [0, 1, 4, 5, 6, 7]) data[(8 + x) * 4 + 3] = 255
  const rows = maskRows(6, 3, { width: 8, height: 4, data } as ImageData,
    { left: 1, top: 0, width: 4, height: 2 })
  expect(rows).toEqual([[1, 2, 3, 5], [], []])
})

it('limits shortcuts to four and saves them in selection order on the edited pet only', async () => {
  const { host, profiles } = mock()
  render(<Workbench host={host} />)
  await waitFor(() => expect(screen.getByLabelText('设置小白').hasAttribute('disabled')).toBe(false))
  fireEvent.click(screen.getByLabelText('设置小白'))
  const actions = within(editorPage('互动').getByRole('group', { name: '右键快捷动作' }))
  fireEvent.click(actions.getByLabelText('摘星星'))
  expect((actions.getByLabelText('吹泡泡') as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(actions.getByLabelText('吃零食'))
  fireEvent.click(actions.getByLabelText('吹泡泡'))
  fireEvent.click(screen.getByText('保存'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(profiles.update).toHaveBeenCalledWith('codex', 0, { shortcuts: ['ball', 'sleep', 'star', 'bubble'] })
})

it('allows clearing all shortcuts and restoring defaults without writing an unchanged profile', async () => {
  const { host, profiles } = mock()
  render(<Workbench host={host} />)
  const edit = screen.getByLabelText('设置星星')
  await waitFor(() => expect(edit.hasAttribute('disabled')).toBe(false))
  fireEvent.click(edit)
  const actions = within(editorPage('互动').getByRole('group', { name: '右键快捷动作' }))
  fireEvent.click(actions.getByLabelText('摸摸头'))
  fireEvent.click(screen.getByText('恢复默认动作'))
  fireEvent.click(screen.getByText('保存'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(profiles.update).not.toHaveBeenCalled()
  fireEvent.click(edit)
  const again = editorPage('互动')
  for (const name of ['抛球', '吃零食', '打个盹']) fireEvent.click(again.getByLabelText(name))
  fireEvent.click(screen.getByText('保存'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(profiles.update).toHaveBeenCalledWith('antigravity', 0, { shortcuts: [] })
})

it('changes only the selected pet launch policy and never opts into login startup implicitly', async () => {
  const { host, profiles } = mock()
  const status = { autostart: false, running: {}, fullscreen: false }
  const follow = {
    status: vi.fn(async () => status),
    setAutostart: vi.fn(async (autostart: boolean) => ({ ...status, autostart })),
    watch: vi.fn(async () => vi.fn()),
  }
  render(<Workbench host={{ ...host, follow }} />)
  await waitFor(() => expect(screen.getByLabelText('设置星星').hasAttribute('disabled')).toBe(false))
  fireEvent.click(screen.getByLabelText('设置星星'))
  fireEvent.click(screen.getByLabelText('关联启动'))
  expect((screen.getByLabelText('跟随软件') as HTMLSelectElement).value).toBe('antigravity')
  fireEvent.change(screen.getByLabelText('跟随软件'), { target: { value: 'codex' } })
  expect((editorPage('对话设置').getByLabelText('对话程序') as HTMLSelectElement).value).toBe('antigravity')
  fireEvent.click(screen.getByText('保存'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(profiles.update).toHaveBeenCalledWith('antigravity', 0, { mode: 'follow', app: 'codex' })
  expect(follow.setAutostart).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('tab', { name: '通用设置' }))
  const checkbox = screen.getByLabelText('登录系统时启动 AI精灵') as HTMLInputElement
  fireEvent.click(checkbox)
  await waitFor(() => expect(checkbox.checked).toBe(true))
  expect(follow.setAutostart).toHaveBeenCalledWith(true)
})

it('turns off an existing association independently and preserves the last trigger', async () => {
  const snapshot = defaults()
  snapshot.pets[0]!.mode = 'follow'
  snapshot.pets[1]!.mode = 'follow'
  snapshot.pets[1]!.app = 'codex'
  const { host, profiles } = mock(snapshot)
  render(<Workbench host={host} />)
  await waitFor(() => expect(screen.getByLabelText('设置星星').hasAttribute('disabled')).toBe(false))
  fireEvent.click(screen.getByLabelText('设置星星'))
  const toggle = screen.getByLabelText('关联启动') as HTMLInputElement
  expect(toggle.checked).toBe(true)
  fireEvent.click(toggle)
  expect(screen.queryByLabelText('跟随软件')).toBeNull()
  expect((screen.getByLabelText('出场方式') as HTMLSelectElement).value).toBe('manual')
  fireEvent.change(screen.getByLabelText('出场方式'), { target: { value: 'resident' } })
  fireEvent.click(toggle)
  expect((screen.getByLabelText('跟随软件') as HTMLSelectElement).value).toBe('codex')
  fireEvent.click(toggle)
  expect((screen.getByLabelText('出场方式') as HTMLSelectElement).value).toBe('resident')
  fireEvent.click(screen.getByText('保存'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(profiles.update).toHaveBeenCalledWith('antigravity', 0, { mode: 'resident' })
  expect(profiles.update).toHaveBeenCalledTimes(1)
})

it('can summon the DSH pet with Codex while keeping its chat and independent wallet settings', async () => {
  const snapshot = defaults()
  snapshot.pets.push({
    ...snapshot.pets[0]!, id: 'dsh', name: '小鲸', dshEnabled: true, dshBalance: false,
    appearance: 'dsh', runtime: 'dsh', app: 'dsh',
  })
  const { host, profiles } = mock(snapshot)
  const read = vi.fn()
  render(<Workbench host={{ ...host, quota: { read } }} />)
  fireEvent.click(await screen.findByRole('button', { name: '钱包设置' }))
  expect(screen.getByRole('tab', { name: '对话设置', selected: true })).toBe(document.activeElement)
  expect(screen.getByRole('region', { name: 'DSH 设置' })).toBeTruthy()
  expect(read).not.toHaveBeenCalled()
  editorPage('基础设置')
  fireEvent.click(screen.getByLabelText('关联启动'))
  expect((screen.getByLabelText('跟随软件') as HTMLSelectElement).value).toBe('dsh')
  fireEvent.change(screen.getByLabelText('跟随软件'), { target: { value: 'codex' } })
  expect((editorPage('对话设置').getByLabelText('对话程序') as HTMLSelectElement).value).toBe('dsh')
  fireEvent.click(screen.getByText('保存'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(profiles.update).toHaveBeenCalledWith('dsh', 0, { mode: 'follow', app: 'codex' })
})

it('does not claim startup was enabled after the OS rejects a change', async () => {
  const { host } = mock()
  const follow = {
    status: vi.fn(async () => ({ autostart: false, running: {}, fullscreen: false })),
    setAutostart: vi.fn(async () => { throw new Error('denied') }),
    watch: vi.fn(async () => vi.fn()),
  }
  render(<Workbench host={{ ...host, follow }} />)
  fireEvent.click(screen.getByRole('tab', { name: '通用设置' }))
  const checkbox = screen.getByLabelText('登录系统时启动 AI精灵') as HTMLInputElement
  await waitFor(() => expect(checkbox.disabled).toBe(false))
  fireEvent.click(checkbox)
  await screen.findByText('无法更改登录启动，请检查系统设置。')
  expect(checkbox.checked).toBe(false)
  expect(checkbox.disabled).toBe(false)
})

it('navigates desktop settings using focus and explains degraded desktop capabilities', async () => {
  const { host } = mock()
  render(<Workbench host={{ ...host,
    status: vi.fn(async () => ({ mode: 'wayland' as const, tray: false, canPosition: false })),
  }} />)
  const nav = within(screen.getByRole('tablist', { name: '小屋设置' }))
  for (const [name, id] of [
    ['我的精灵', 'companions'], ['动作演示', 'demo'], ['互动与旅行', 'play'],
    ['对话设置', 'conversation'], ['提醒设置', 'alerts'], ['通用设置', 'general'],
  ] as const) {
    const tab = nav.getByRole('tab', { name })
    expect(tab.getAttribute('aria-controls')).toBe(id)
    tab.focus()
    fireEvent.click(tab)
    expect(tab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel', { name }).id).toBe(id)
    expect(document.activeElement).toBe(tab)
  }
  expect(await screen.findByText(/Wayland 兼容窗 · 通过小屋管理 · 位置由桌面管理/)).toBeTruthy()
})

it('keeps local aliases intact on cancellation or failure, then consolidates only the edited owner', async () => {
  const key = 'ai-fairy:voice-address:v2'
  const snapshot = defaults()
  snapshot.pets[0]!.aliases = ['白白']
  const legacy = { enabled: true, aliases: { codex: '白白；小白龙', antigravity: '小星' } }
  localStorage.setItem(key, JSON.stringify(legacy))
  const { host, profiles } = mock(snapshot)
  try {
    render(<Workbench host={host} />)
    const open = screen.getByLabelText('设置小白')
    await waitFor(() => expect(open.matches(':disabled')).toBe(false))
    fireEvent.click(open)
    const first = editorPage('对话设置').getByLabelText('语音别名') as HTMLInputElement
    expect(first.value).toBe('白白，小白龙')
    fireEvent.change(first, { target: { value: '取消这次修改' } })
    fireEvent.click(screen.getByLabelText('关闭设置'))
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(legacy)
    expect(profiles.update).not.toHaveBeenCalled()
    fireEvent.click(open)
    const field = editorPage('对话设置').getByLabelText('语音别名')
    fireEvent.change(field, { target: { value: '小龙，龙龙' } })
    profiles.update.mockRejectedValueOnce('请重试')
    const save = within(screen.getByRole('dialog')).getByText('保存')
    fireEvent.click(save)
    await screen.findByText('请重试')
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual(legacy)
    fireEvent.click(save)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(profiles.update).toHaveBeenLastCalledWith('codex', 0, { aliases: ['小龙', '龙龙'] })
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ enabled: true, aliases: { antigravity: '小星' } })
  } finally { localStorage.removeItem(key) }
})

it('moves DSH and wallet opt-ins to the matching card and never queries a draft permission', async () => {
  const snapshot = defaults()
  const dsh = { ...snapshot.pets[0]!, id: 'dsh', name: '小鲸', runtime: 'dsh' as const, appearance: 'dsh' as const,
    dshEnabled: false, dshBalance: false }
  snapshot.pets = [dsh, { ...dsh, id: 'pet-' + 'a'.repeat(32) }]
  const { host, profiles, emit } = mock(snapshot)
  const read = vi.fn()
  render(<Workbench host={{ ...host, quota: { read } }} />)
  const settings = await screen.findByLabelText('设置小鲸 · dsh')
  fireEvent.click(screen.getByRole('tab', { name: '提醒设置' }))
  expect(screen.queryByLabelText('启用 DSH 精灵')).toBeNull()
  expect(screen.queryByText('工作状态联动')).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  fireEvent.click(settings)
  const model = editorPage('对话设置')
  fireEvent.click(model.getByLabelText('启用 DSH 精灵'))
  fireEvent.click(model.getByLabelText('允许使用 DeepSeek 余额插件'))
  expect(model.queryByText('查询当前钱包')).toBeNull()
  expect(profiles.update).not.toHaveBeenCalled()
  const next = { ...snapshot, pets: [{ ...dsh, dshEnabled: true, dshBalance: true, generation: 2, revision: 1 }, snapshot.pets[1]!] }
  profiles.update.mockResolvedValueOnce(next)
  fireEvent.click(within(screen.getByRole('dialog')).getByText('保存'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(profiles.update).toHaveBeenCalledExactlyOnceWith('dsh', 0, { dshEnabled: true, dshBalance: true })
  fireEvent.click(screen.getByLabelText('设置小鲸 · dsh'))
  expect(editorPage('对话设置').getByText('查询当前钱包')).toBeTruthy()
  editorPage('基础设置')
  expect(screen.queryByText('查询当前钱包')).toBeNull()
  editorPage('对话设置')
  await act(async () => { emit() })
  expect(screen.queryByText('查询当前钱包')).toBeNull()
  expect(read).not.toHaveBeenCalled()
})
