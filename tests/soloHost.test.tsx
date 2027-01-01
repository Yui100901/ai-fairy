// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { Companion } from '../src/solo/Companion'
import { Settings } from '../src/solo/Settings'
import { Cleanup } from '../src/solo/Cleanup'
import { profile, soloHost, type Info } from '../src/solo/host'
import { readSolo } from '../src/solo/manifest'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn(async (cmd: string, _args?: unknown) => {
  if (cmd === 'solo_status') return { mode: 'desktop', tray: false, canPosition: true, trackDrag: false }
  if (cmd === 'solo_drag') return 17
  if (cmd === 'solo_confirm_drag') return true
  return undefined
}) }))
vi.mock('@tauri-apps/api/core', async original => ({ ...(await original<object>()), invoke }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ onMoved: async () => () => {} }) }))
vi.mock('../src/pet/gesture', async original => ({ ...(await original<object>()), memberHit: () => ({ zone: 'body', member: 0, grip: { x: .5, y: .5 } }) }))

function fixture(): Info {
  return {
    manifest: readSolo(readFileSync('docs/solo.sample.json', 'utf8')),
    hostVersion: 'test', key: 'a'.repeat(64),
    preferences: { scale: 1, muted: false, topmost: true, through: false },
    status: 'fresh', copies: { extra: 0, mode: 'sync' }, shown: true, tray: false, canThrough: false, canTopmost: true,
  }
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

it('shows effective topmost state in a compatibility window without changing the saved choice', async () => {
  const state = fixture()
  const panel = render(<Settings state={{ ...state, canTopmost: false }} />)
  const topmost = () => screen.getByLabelText('置顶显示') as HTMLInputElement
  expect(topmost().disabled).toBe(true)
  expect(topmost().checked).toBe(false)
  expect(screen.getByText(/兼容窗口不支持置顶/)).toBeTruthy()
  topmost().click()
  expect(invoke).not.toHaveBeenCalledWith('solo_change', expect.anything())

  panel.rerender(<Settings state={state} />)
  expect(topmost().disabled).toBe(false)
  expect(topmost().checked).toBe(true)
  expect(screen.queryByText(/兼容窗口不支持置顶/)).toBeNull()
  await act(async () => { topmost().click() })
  expect(invoke).toHaveBeenCalledWith('solo_change', { change: { topmost: false } })
})

it('starts once in the floating view with no house calls, hidden services or network', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const state = fixture()
  const host = soloHost(profile(state))
  expect(host.profiles).toBeUndefined()
  expect(host.openChat).toBeUndefined()
  expect(host.studio).toBeUndefined()
  expect(host.quota).toBeUndefined()
  await expect(host.show('other', true)).rejects.toThrow()
  await act(async () => { render(<Companion state={state} />) })
  expect(screen.getAllByRole('main')).toHaveLength(1)
  expect(screen.getAllByLabelText(/摸摸小白/)).toHaveLength(1)
  expect(screen.queryByText(/工作台|首次引导|小屋/)).toBeNull()
  expect(invoke.mock.calls.every(([cmd]) => cmd.startsWith('solo_'))).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
})

it('routes the context menu, keyboard, drag, double click, hide and exit only to this host', async () => {
  const state = fixture()
  await act(async () => { render(<Companion state={state} />) })
  const pet = screen.getByLabelText('摸摸小白的头')
  fireEvent.keyDown(pet, { shiftKey: true, key: 'F10' })
  expect(screen.queryByText(/打开小屋|聊天|桌面管理/)).toBeNull()
  fireEvent.click(screen.getByText('本只设置'))
  expect(invoke).toHaveBeenCalledWith('solo_action', { action: 'settings' })
  invoke.mockClear()
  fireEvent.doubleClick(pet)
  expect(invoke).toHaveBeenCalledWith('solo_action', { action: 'settings' })
  fireEvent.contextMenu(pet)
  await act(async () => { fireEvent.mouseDown(screen.getByTitle('按住名牌拖动'), { button: 0 }) })
  expect(invoke).toHaveBeenCalledWith('solo_drag', { schema: 1 })
  await act(async () => { fireEvent.pointerUp(window, { button: 0 }) })
  expect(invoke).toHaveBeenCalledWith('solo_confirm_drag', { request: { schema: 1, ticket: 17, sample: undefined } })
  fireEvent.contextMenu(pet)
  fireEvent.click(screen.getByText('收起'))
  expect(invoke).toHaveBeenCalledWith('solo_action', { action: 'hide' })
  fireEvent.contextMenu(pet)
  fireEvent.click(screen.getByText('退出本只'))
  expect(invoke).toHaveBeenCalledWith('solo_action', { action: 'quit' })
})

it.each(['sync', 'free'] as const)('uses one owner for two or three members in %s mode', async mode => {
  const state = fixture()
  const { rerender } = render(<Companion state={state} />)
  for (const extra of [1, 2, 0]) {
    const group = { ...state, copies: { mode, extra } }
    expect(profile(group).id).toBe(profile(state).id)
    await act(async () => { rerender(<Companion state={group} />) })
    expect(screen.getAllByLabelText(/摸摸小白/)).toHaveLength(extra + 1)
    const selected = screen.getAllByLabelText(/摸摸小白/).at(-1)!
    fireEvent.contextMenu(selected)
    fireEvent.click(screen.getByText('抛球'))
    expect(document.querySelectorAll('.fairy-toy')).toHaveLength(mode === 'sync' ? extra + 1 : 1)
  }
  expect(invoke.mock.calls.filter(([cmd]) => /chat|audio|tts|voice|quota|follow/i.test(cmd))).toHaveLength(0)
})

const dockKey = 'ai-fairy:dock:v1:' + profile(fixture()).id
const customDock = JSON.stringify({
  mode: 'peek', side: 'right', snap: 'edge',
  free: { monitor: 'screen', x: 0.3, y: 0.5 },
  position: { right: true, point: { monitor: 'screen', x: 1, y: 0.5 } },
})

async function resetDefaults() {
  fireEvent.click(screen.getByText('恢复默认值'))
  await act(async () => { fireEvent.click(screen.getByText('确认恢复本只默认值')) })
}

it('restores the current companion’s dock choices only on explicit confirmation', async () => {
  localStorage.setItem(dockKey, customDock)
  localStorage.setItem(dockKey + '-other', customDock)
  render(<Settings state={fixture()} />)
  const choices = () => ['驻留方式', '驻留侧边', '慢拖到外沿'].map(label =>
    (screen.getByLabelText(label) as HTMLSelectElement).value)
  expect(choices()).toEqual(['peek', 'right', 'edge'])
  fireEvent.click(screen.getByText('恢复默认值'))
  fireEvent.click(screen.getByText('取消'))
  await act(async () => { fireEvent.click(screen.getByText('找回并重置位置')) })
  expect(localStorage.getItem(dockKey)).toBe(customDock)
  await resetDefaults()
  expect(choices()).toEqual(['free', 'auto', 'peek'])
  expect(localStorage.getItem(dockKey)).toBeNull()
  expect(localStorage.getItem(dockKey + '-other')).toBe(customDock)
})

it('keeps dock preferences when restoring the native defaults fails', async () => {
  localStorage.setItem(dockKey, customDock)
  render(<Settings state={fixture()} />)
  invoke.mockRejectedValueOnce('保存失败')
  await resetDefaults()
  expect(screen.getByText('保存失败')).toBeTruthy()
  expect(localStorage.getItem(dockKey)).toBe(customDock)
})

it('reports a partial reset if dock storage cannot be cleared', async () => {
  localStorage.setItem(dockKey, customDock)
  render(<Settings state={fixture()} />)
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error() })
  await resetDefaults()
  expect(screen.getByText(/无法恢复屏幕边缘设置/)).toBeTruthy()
  expect(localStorage.getItem(dockKey)).toBe(customDock)
  await resetDefaults()
  expect(screen.queryByText(/无法恢复屏幕边缘设置/)).toBeNull()
  expect(localStorage.getItem(dockKey)).toBeNull()
})

it('provides a visible recovery route without a tray and keeps author attribution', async () => {
  const state = { ...fixture(), shown: false }
  render(<Settings state={state} />)
  expect(screen.getByText(/系统托盘不可用/)).toBeTruthy()
  expect(screen.getByText(/AI Fairy 示例/)).toBeTruthy()
  expect((screen.getByLabelText('鼠标穿透') as HTMLInputElement).disabled).toBe(true)
  await act(async () => { fireEvent.click(screen.getByText('唤出本只')) })
  expect(invoke).toHaveBeenCalledWith('solo_action', { action: 'show' })
  await act(async () => { fireEvent.click(screen.getByText('加两只')) })
  expect(invoke).toHaveBeenCalledWith('solo_change', { change: { copies: { extra: 2, mode: 'sync' } } })
  await act(async () => { fireEvent.click(screen.getByText('静音')) })
  expect(invoke).toHaveBeenCalledWith('solo_change', { change: { muted: true } })
  fireEvent.click(screen.getByText('恢复默认值'))
  expect(invoke).not.toHaveBeenCalledWith('solo_change', { change: { restore: 'defaults' } })
  await act(async () => { fireEvent.click(screen.getByText('确认恢复本只默认值')) })
  expect(invoke).toHaveBeenCalledWith('solo_change', { change: { restore: 'defaults' } })
})

it('requests a separate scope-bound confirmation without clearing or resetting anything', async () => {
  const state = fixture()
  localStorage.setItem(dockKey, customDock)
  render(<Settings state={state} />)
  expect(screen.getByText(/另行导出的精灵和小屋/)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByText('退出并前往清除确认')) })
  expect(invoke).toHaveBeenCalledWith('solo_request_cleanup', { confirmed: state.key })
  expect(invoke).not.toHaveBeenCalledWith('solo_finish_cleanup', expect.anything())
  expect(invoke).not.toHaveBeenCalledWith('solo_change', expect.anything())
  expect(localStorage.getItem(dockKey)).toBe(customDock)
})

it('canceling the separate confirmation leaves the current and other releases untouched', async () => {
  const state = fixture()
  localStorage.setItem(dockKey, customDock)
  render(<Cleanup review={{ ...state.manifest, key: state.key, petId: profile(state).id, name: state.manifest.pet.name }} />)
  expect(screen.getByText(/本机标识 aaaaaaaaaaaa/)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByText('取消并退出')) })
  expect(invoke).toHaveBeenCalledExactlyOnceWith('solo_finish_cleanup', { confirmed: state.key, erase: false })
  expect(localStorage.getItem(dockKey)).toBe(customDock)
})

it('cleans only the confirmed scope, reports a partial failure and prevents duplicate submission', async () => {
  const state = fixture()
  const calendar = 'ai-fairy:calendar:v1:' + state.key
  const preserve = [dockKey + '-other', calendar + '-other', 'ai-fairy:calendar:v1:house']
  for (const key of [dockKey, calendar, ...preserve]) localStorage.setItem(key, 'fixture')
  render(<Cleanup review={{ ...state.manifest, key: state.key, petId: profile(state).id, name: state.manifest.pet.name }} />)
  expect(screen.getByText(/同一成品的所有副本/)).toBeTruthy()
  expect(invoke).not.toHaveBeenCalled()
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw Error() })
  await act(async () => { fireEvent.click(screen.getByText('确认清除本只私人资料')) })
  expect(screen.getByRole('alert').textContent).toContain('重试')
  expect(invoke).not.toHaveBeenCalled()
  invoke.mockRejectedValueOnce('本只资料未全部清除')
  await act(async () => { fireEvent.click(screen.getByText('重试清除')) })
  expect(screen.getByRole('alert').textContent).toContain('未全部清除')
  expect(screen.getByText('稍后重试')).toBeTruthy()
  expect(localStorage.getItem(dockKey)).toBeNull()
  expect(localStorage.getItem(calendar)).toBeNull()
  for (const key of preserve) expect(localStorage.getItem(key)).toBe('fixture')
  const retry = screen.getByText('重试清除')
  await act(async () => { fireEvent.click(retry); fireEvent.click(retry) })
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(invoke).toHaveBeenLastCalledWith('solo_finish_cleanup', { confirmed: state.key, erase: true })
  expect(screen.queryByRole('alert')).toBeNull()
})
