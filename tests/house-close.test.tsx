// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import type { Desktop, HouseApi, HouseCloseMode, HouseCloseNotice } from '../src/desktop'
import { CloseNotice, HouseCloseSettings } from '../src/profiles/HouseClose'
import { defaults } from '../src/profiles/model'

// A static test card with no desktop or animation callbacks.
vi.mock('../src/appearance/Fairy', () => ({
  Fairy: () => <span aria-hidden="true">●</span>,
}))

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const radio = (mode: HouseCloseMode) => screen.getByLabelText(
  mode === 'tray' ? /^(最小化到系统托盘|最小化窗口|收起小屋)（默认）$/ : '完全退出程序') as HTMLInputElement
const tab = (name: string) => screen.getByRole('tab', { name })

function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail })
  return { promise, resolve, reject }
}

function fixture() {
  let current: HouseCloseMode = 'tray'
  let emit!: (notice: HouseCloseNotice) => void
  const stop = vi.fn()
  const api = {
    closeMode: vi.fn(async () => current),
    setCloseMode: vi.fn(async (mode: HouseCloseMode) => { current = mode }),
    watchCloseNotice: vi.fn<HouseApi['watchCloseNotice']>(async listener => { emit = listener; return stop }),
    quit: vi.fn(async () => {}),
  } satisfies HouseApi
  const snapshot = defaults()
  snapshot.pets = [{ ...snapshot.pets[0]!, name: '静态测试人偶', app: 'unbound', runtime: 'unbound' }]
  const host = {
    house: api, list: vi.fn(async () => []), show: vi.fn(), drag: vi.fn(), watch: async () => () => {},
    status: async () => ({ mode: 'desktop' as const, tray: false, canPosition: true }),
    profiles: {
      list: async () => snapshot, watch: async () => () => {}, visual: async () => snapshot.pets[0]!,
      update: vi.fn(), recover: vi.fn(),
    },
  } satisfies Desktop
  return { host, api, stop, notify: (notice: HouseCloseNotice) => act(() => emit(notice)) }
}

it('describes how to restore this window without resetting the close preference when tray status changes', async () => {
  const { api } = fixture()
  const view = render(<HouseCloseSettings api={api} />)
  await act(async () => {})
  const option = screen.getByLabelText('收起小屋（默认）') as HTMLInputElement
  const description = () => document.getElementById(option.getAttribute('aria-describedby')!)!.textContent
  expect(option.checked).toBe(true)
  expect(description()).toContain('再次启动')
  expect(description()).not.toContain('从托盘')
  option.focus()
  view.rerender(<HouseCloseSettings api={api} tray={false} />)
  expect(screen.getByLabelText('最小化窗口（默认）')).toBe(option)
  expect(description()).toContain('再次启动')
  expect(description()).toContain('若最小化失败')
  expect(description()).not.toContain('从托盘')
  expect(description()).not.toContain('任务栏')
  expect(document.activeElement).toBe(option)
  view.rerender(<HouseCloseSettings api={api} tray />)
  expect(screen.getByLabelText('最小化到系统托盘（默认）')).toBe(option)
  expect(description()).toContain('从托盘')
  expect(description()).not.toContain('不可用')
  expect(option.checked).toBe(true)
  expect(api.closeMode).toHaveBeenCalledOnce()
  expect(api.setCloseMode).not.toHaveBeenCalled()
})

it('keeps tray preferences available with just one unsummoned card and no desktop interaction', async () => {
  const { host, api, stop, notify } = fixture()
  const view = render(<Workbench host={host} />)
  await act(async () => {})
  expect(screen.getAllByRole('article')).toHaveLength(1)
  expect(screen.getByRole('article', { name: '静态测试人偶' })).toBeTruthy()
  expect(screen.getByText('召唤到桌面')).toBeTruthy()
  notify('minimized')
  expect(screen.getByText(/已将小屋最小化.*再次启动/).closest('[hidden]')).toBeNull()
  notify('visible')
  expect(screen.getByText(/小屋仍保持打开/)).toBeTruthy()
  expect(tab('我的精灵').getAttribute('aria-selected')).toBe('true')
  fireEvent.click(screen.getByText('知道了'))
  expect(api.closeMode).not.toHaveBeenCalled()
  expect(screen.queryByText(/小屋仍保持打开/)).toBeNull()
  await act(async () => { fireEvent.click(tab('通用设置')) })
  expect(screen.getByRole('group', { name: '关闭精灵小屋时' })).toBeTruthy()
  expect(screen.getByText(/当前系统托盘不可用/)).toBeTruthy()
  expect(radio('tray').checked).toBe(true)
  await act(async () => { fireEvent.click(radio('quit')) })
  expect(api.setCloseMode).toHaveBeenCalledWith('quit')
  fireEvent.click(tab('我的精灵'))
  await act(async () => { fireEvent.click(tab('通用设置')) })
  expect(api.closeMode).toHaveBeenCalledOnce()
  expect(radio('quit').checked).toBe(true)
  expect(api.quit).not.toHaveBeenCalled()
  expect(host.show).not.toHaveBeenCalled()
  expect(host.profiles.update).not.toHaveBeenCalled()
  view.unmount()
  expect(stop).toHaveBeenCalledOnce()
  await act(async () => { render(<Workbench host={host} />) })
  await act(async () => { fireEvent.click(tab('通用设置')) })
  expect(api.closeMode).toHaveBeenCalledTimes(2)
  expect(radio('quit').checked).toBe(true)
  expect(radio('tray').checked).toBe(false)
  await act(async () => { fireEvent.click(radio('tray')) })
  expect(api.setCloseMode.mock.calls).toEqual([['quit'], ['tray']])
  expect(api.quit).not.toHaveBeenCalled()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  fireEvent.click(screen.getByText('完全退出'))
  expect(api.quit).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByText('完全退出')) })
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(api.quit).toHaveBeenCalledOnce()
})

it('keeps quit independent, retries reads and rolls back a failed write without overlapping saves', async () => {
  const { api } = fixture()
  api.closeMode.mockRejectedValueOnce(new Error('read')).mockResolvedValueOnce('quit')
  api.quit.mockRejectedValueOnce(new Error('quit'))
  const save = pending<void>()
  api.setCloseMode.mockReturnValueOnce(save.promise)
  await act(async () => { render(<HouseCloseSettings api={api} tray />) })
  expect(radio('tray').matches(':disabled')).toBe(true)
  expect(radio('tray').checked).toBe(false)
  expect(screen.queryByText(/当前系统托盘不可用/)).toBeNull()
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await act(async () => { fireEvent.click(screen.getByText('完全退出')) })
  expect(screen.getByText(/暂时无法退出程序/)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByText('重新读取')) })
  expect(radio('quit').checked).toBe(true)
  fireEvent.click(radio('tray'))
  expect(radio('tray').checked).toBe(true)
  expect(radio('quit').matches(':disabled')).toBe(true)
  fireEvent.click(radio('quit'))
  expect(api.setCloseMode.mock.calls).toEqual([['tray']])
  await act(async () => { save.reject(new Error('write')) })
  expect(screen.getByText(/已恢复上次的关闭设置/)).toBeTruthy()
  expect(radio('quit').checked).toBe(true)
  expect(radio('tray').checked).toBe(false)
  await act(async () => { fireEvent.click(radio('tray')) })
  expect(screen.getByText(/已保存，下次关闭小屋时生效/)).toBeTruthy()
  expect(radio('tray').checked).toBe(true)
})

it('ignores obsolete reads and writes, and unregisters a listener installed after unmount', async () => {
  const first = fixture().api, next = fixture().api
  const read = pending<HouseCloseMode>(), save = pending<void>()
  first.closeMode.mockReturnValueOnce(read.promise).mockResolvedValueOnce('quit')
  next.setCloseMode.mockReturnValueOnce(save.promise)
  const view = render(<HouseCloseSettings api={first} />)
  await act(async () => { view.rerender(<HouseCloseSettings api={next} />) })
  await act(async () => { read.resolve('quit') })
  expect(radio('tray').checked).toBe(true)
  fireEvent.click(radio('quit'))
  await act(async () => { view.rerender(<HouseCloseSettings api={first} />) })
  await act(async () => { save.reject(new Error('obsolete')) })
  expect(radio('quit').checked).toBe(true)
  expect(screen.queryByRole('alert')).toBeNull()
  const { unmount } = render(<CloseNotice api={first} />)
  unmount()
  const stop = await first.watchCloseNotice.mock.results[0]!.value
  expect(stop).toHaveBeenCalledOnce()
})

it('keeps browser previews and standalone pets outside the house preference API', async () => {
  const { host, api } = fixture()
  const view = render(<Workbench />)
  expect(screen.queryByText('关闭精灵小屋时')).toBeNull()
  const solo = { visual: defaults().pets[0]!, exit: vi.fn() }
  await act(async () => { view.rerender(<Workbench host={{ ...host, solo }} />) })
  expect(screen.queryByText('关闭精灵小屋时')).toBeNull()
  expect(api.closeMode).not.toHaveBeenCalled()
  expect(api.watchCloseNotice).not.toHaveBeenCalled()
})
