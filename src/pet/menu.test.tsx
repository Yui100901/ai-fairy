// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { CatalogItem } from '../appearance/catalog'
import type { Desktop } from '../desktop'
import { usePetQuota } from '../panels/quota/petQuota'
import { pets } from '../preview/model'
import { defaults } from '../profiles/model'
import { FloatingPet } from './FloatingPet'
import { actionName, feedback, shortcuts } from './Play'

vi.mock('../panels/quota/petQuota', () => ({ usePetQuota: vi.fn(() => []) }))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.useRealTimers()
})

function desktop() {
  return {
    list: async () => [],
    watch: async () => () => {},
    drag: vi.fn(async () => {}),
    show: vi.fn(async () => {}),
    openChat: vi.fn(async () => {}),
    petControl: vi.fn(async () => {}),
  } satisfies Desktop
}

it('only displays available quota on hover, hiding it on leave, menu, blur or recording', () => {
  const host = desktop()
  const view = render(<FloatingPet host={host} pet={pets[0]} />)
  const quota = () => screen.queryByRole('group', { name: '小白的剩余额度' })
  const touch = screen.getByLabelText('摸摸小白的头')
  fireEvent.mouseEnter(touch)
  expect(quota()).toBeNull()
  fireEvent.mouseLeave(touch)
  vi.mocked(usePetQuota).mockReturnValue([
    { label: '5 小时', value: '86%', low: false },
    { label: '7 天', value: '9%', low: true },
  ])
  view.rerender(<FloatingPet host={host} pet={pets[0]} />)
  expect(quota()).toBeNull()
  fireEvent.mouseEnter(touch)
  expect(quota()?.textContent).toContain('余 86%')
  expect(quota()?.querySelector('[data-low]')?.textContent).toContain('余 9%')
  fireEvent.mouseLeave(touch)
  expect(quota()).toBeNull()
  fireEvent.mouseEnter(touch)
  fireEvent.contextMenu(touch)
  expect(quota()).toBeNull()
  fireEvent.click(screen.getByLabelText('关闭快捷菜单'))
  fireEvent.mouseEnter(touch)
  fireEvent.blur(window)
  expect(quota()).toBeNull()
  fireEvent.mouseEnter(touch)
  view.rerender(<FloatingPet host={host} pet={pets[0]} recording />)
  expect(quota()).toBeNull()
})

it('keeps the selected order, omits invalid and duplicate actions, and respects an empty selection', () => {
  expect(shortcuts()).toEqual(['ball', 'snack', 'sleep'])
  expect(shortcuts([])).toEqual([])
  expect(shortcuts(['star', 'star', 'bogus', 'toString', 'head', 'spin', 'bubble', 'jump']))
    .toEqual(['star', 'head', 'spin', 'bubble'])
})

async function withShortcuts(ids: string[], shortcut?: Desktop['shortcut'],
  extra: Pick<Desktop, 'watchCatalog' | 'resolveSingle'> = {}) {
  const host = {
    shortcut,
    ...extra,
    ...desktop(),
    profiles: {
      list: async () => defaults(),
      watch: async () => () => {},
      update: async () => defaults(),
      recover: async () => defaults(),
      visual: async () => ({
        ...defaults().pets[0]!, app: 'antigravity' as const, revision: 2, shortcuts: ids,
      }),
    },
  }
  render(<FloatingPet host={host} pet={pets[0]} />)
  await act(async () => {})
  return { host, touch: screen.getByLabelText('摸摸小白的头') }
}

it('keeps the stable ID visible on the nameplate and uses the underlying pet ID for actions', async () => {
  const view = { ...defaults().pets[0]!, name: '爱喝茶的同名精灵', displayId: 'deadbeef', revision: 2 }
  let refresh: (() => void) | undefined
  let unique = false
  const host = {
    ...desktop(),
    profiles: {
      list: async () => defaults(),
      watch: async (listener: () => void) => { refresh = listener; return () => {} },
      update: async () => defaults(),
      recover: async () => defaults(),
      visual: async () => unique ? { ...view, displayId: undefined } : view,
    },
  }
  render(<FloatingPet host={host} pet={pets[0]} />)
  await act(async () => {})
  const label = view.name + ' · deadbeef'
  const touch = screen.getByLabelText('摸摸' + label + '的头')
  vi.mocked(usePetQuota).mockReturnValue([{ label: '5 小时', value: '86%', low: false }])
  fireEvent.mouseEnter(touch)
  expect(screen.getByRole('group', { name: label + '的剩余额度' })).toBeTruthy()
  fireEvent.contextMenu(touch)
  const title = screen.getByTitle('按住名牌拖动')
  expect(title.textContent).toContain(view.name)
  expect(title.textContent).toContain(view.displayId)
  fireEvent.click(screen.getByLabelText('收起' + label))
  expect(host.show).toHaveBeenCalledWith(pets[0].id, false)
  // A different pet was renamed. This one's own revision did not change.
  unique = true
  await act(async () => { refresh?.() })
  expect(screen.getByLabelText('摸摸' + view.name + '的头')).toBe(touch)
})

const custom: CatalogItem = {
  sourceId: 'tea', sourceKind: 'library', actionId: 'tea:drink', version: 0, name: '喝杯茶',
  entries: ['shortcut'], tags: [], kind: 'composite', slots: 1, broadcast: false,
  composite: { id: 'tea:drink', name: '喝杯茶', entries: ['shortcut'], slots: 1, tags: [], segments: [{
    id: 'cup', startMs: 0, durationMs: 1000, steps: [
      { id: 'body', kind: 'body', action: 'core:happy', slot: 0, atMs: 0, durationMs: 1000 },
      { id: 'talk', kind: 'dialogue', text: '一起喝茶吧', slot: 0, atMs: 0, durationMs: 500 },
    ],
  }] },
}

it.each([['star', 'star'], ['cookie', 'snack'], ['plane', 'plane']] as const)(
  'limits the %s to its scheduled interval and removes it on interruption', async (prop, css) => {
    vi.useFakeTimers()
    const item = structuredClone(custom)
    item.composite!.segments[0]!.steps.push({
      id: 'held', prop, kind: 'prop', atMs: 200, durationMs: 600, slot: 0,
    })
    const { touch } = await withShortcuts(['tea/tea:drink'], async () => item)
    const start = async () => {
      await act(async () => { fireEvent.contextMenu(touch) })
      await act(async () => { fireEvent.click(screen.getByText('喝杯茶')) })
    }
    const toy = () => touch.querySelector<HTMLElement>('.fairy-toy')
    await start()
    expect(toy()).toBeNull()
    act(() => vi.advanceTimersByTime(200))
    const held = toy()
    expect(held?.classList.contains('fairy-' + css)).toBe(true)
    expect(held?.style.animationDuration).toBe('600ms')
    act(() => vi.advanceTimersByTime(300))
    expect(toy()).toBe(held)
    act(() => vi.advanceTimersByTime(300))
    expect(toy()).toBeNull()
    act(() => vi.advanceTimersByTime(200))
    await start()
    act(() => vi.advanceTimersByTime(200))
    expect(toy()).not.toBeNull()
    await act(async () => { fireEvent.contextMenu(touch) })
    expect(toy()).toBeNull()
    fireEvent.click(screen.getByLabelText('关闭快捷菜单'))
    act(() => vi.advanceTimersByTime(200))
    expect(toy()).toBeNull()
  })

it('only looks up saved keys on demand and rechecks the selected item before playing it', async () => {
  vi.useFakeTimers()
  const lookup = vi.fn(async (id: string) => {
    if (id !== 'tea/tea:drink') throw new Error('missing')
    return custom
  })
  const { touch } = await withShortcuts(['star', 'tea/tea:lost', 'tea/tea:drink'], lookup)
  expect(lookup).not.toHaveBeenCalled()
  await act(async () => { fireEvent.contextMenu(touch) })
  expect(lookup).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('button', { name: '动作缺失' }).hasAttribute('disabled')).toBe(true)
  const tea = screen.getByRole('button', { name: '喝杯茶' })
  expect(tea.getAttribute('aria-keyshortcuts')).toBe('3')
  await act(async () => { fireEvent.keyDown(tea, { key: '3' }) })
  expect(lookup).toHaveBeenLastCalledWith('tea/tea:drink', 2)
  expect(lookup).toHaveBeenCalledTimes(3)
  expect(screen.queryByText('聊天')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe('一起喝茶吧')
  act(() => vi.advanceTimersByTime(500))
  expect(screen.getByRole('status').textContent).toBe('')
  act(() => vi.advanceTimersByTime(500))
  expect(screen.getByRole('status').textContent).toBe('')
})

it('keeps focus while checking a pin and cancels a withdrawn action before its asset arrives', async () => {
  let changed!: Parameters<NonNullable<Desktop['watchCatalog']>>[0]
  let release!: () => void
  const off = vi.fn()
  const resolve = vi.fn(() => new Promise<'core:happy'>(done => { release = () => done('core:happy') }))
  let missing = false
  const lookup = vi.fn(async () => {
    if (missing) throw new Error('withdrawn')
    return custom
  })
  const { touch } = await withShortcuts(['tea/tea:drink'], lookup, {
    watchCatalog: async notify => { changed = notify; return off }, resolveSingle: resolve,
  })
  await act(async () => { fireEvent.keyDown(touch, { key: 'F10', shiftKey: true }) })
  const first = screen.getByRole('button', { name: '喝杯茶' })
  expect(document.activeElement).toBe(first)
  await act(async () => { fireEvent.click(first) })
  expect(first.getAttribute('aria-busy')).toBe('true')
  expect(first.hasAttribute('disabled')).toBe(false)
  expect(document.activeElement).toBe(first)
  missing = true
  await act(async () => { changed({ revision: 10, removed: 'tea' }); release() })
  expect(screen.getByRole('button', { name: '动作缺失' }).hasAttribute('disabled')).toBe(true)
  expect(document.activeElement).toBe(screen.getByText('聊天'))
  expect(screen.queryByText('一起喝茶吧')).toBeNull()
  missing = false
  await act(async () => { changed({ revision: 11 }) })
  expect(screen.getByRole('button', { name: '喝杯茶' }).getAttribute('aria-disabled')).toBe('false')
  await act(async () => { fireEvent.keyDown(screen.getByText('聊天'), { key: '1' }) })
  await act(async () => { release() })
  expect(screen.getByRole('status').textContent).toBe('一起喝茶吧')
  await act(async () => { changed({ revision: 12, removed: 'tea' }) })
  expect(screen.queryByText('一起喝茶吧')).toBeNull()
  expect(off).toHaveBeenCalledOnce()
})

it('never grants a shortcut from an out-of-date initial lookup or a lost subscription', async () => {
  let changed!: Parameters<NonNullable<Desktop['watchCatalog']>>[0]
  let reply!: (result: CatalogItem) => void
  const off = vi.fn()
  const watch = vi.fn<NonNullable<Desktop['watchCatalog']>>(async notify => { changed = notify; return off })
  const lookup = vi.fn(async () => custom)
  lookup.mockReturnValueOnce(new Promise(resolve => { reply = resolve }))
  const { touch } = await withShortcuts(['tea/tea:drink', 'ball'], lookup, { watchCatalog: watch })
  await act(async () => { fireEvent.contextMenu(touch) })
  lookup.mockRejectedValueOnce(new Error('removed'))
  await act(async () => { changed({ revision: 8, removed: 'tea' }) })
  await act(async () => { reply(custom) })
  expect(screen.queryByText('喝杯茶')).toBeNull()
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(off).toHaveBeenCalledOnce()
  watch.mockRejectedValueOnce(new Error('private'))
  await act(async () => { fireEvent.contextMenu(touch) })
  expect(screen.getByRole('alert').textContent).toContain('未能监听')
  expect(lookup).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText('抛球'))
  expect(screen.getByRole('status').textContent).toBe('看我接球！')
})

it('shows a shared theme once while retaining each complete accessible action name', async () => {
  const { touch } = await withShortcuts(['tea/tea:left', 'tea/tea:right'], async id => {
    const actionId = id.endsWith('left') ? 'tea:left' : 'tea:right'
    const name = '收件箱里的星星 · ' + (id.endsWith('left') ? '向左交接' : '向右交接')
    return { ...custom, name, actionId, composite: { ...custom.composite!, id: actionId, name } }
  })
  await act(async () => { fireEvent.contextMenu(touch) })
  expect(screen.getByText('收件箱里的星星')).toBeTruthy()
  for (const label of ['向左交接', '向右交接']) {
    expect(screen.getByRole('button', { name: '收件箱里的星星 · ' + label }).textContent).toBe(label)
  }
})

it('keeps the menu open after a stale library click and drops a late result after Escape', async () => {
  const lookup = vi.fn(async () => custom)
  const { touch } = await withShortcuts(['tea/tea:drink'], lookup)
  await act(async () => { fireEvent.keyDown(touch, { key: 'F10', shiftKey: true }) })
  lookup.mockResolvedValueOnce({ ...custom, version: 1 })
  await act(async () => { fireEvent.click(screen.getByText('喝杯茶')) })
  expect(screen.getByRole('alert').textContent).toContain('动作已更新')
  let reply!: (value: CatalogItem) => void
  lookup.mockImplementationOnce(() => new Promise(resolve => { reply = resolve }))
  fireEvent.click(screen.getByText('喝杯茶'))
  fireEvent.keyDown(window, { key: 'Escape' })
  await act(async () => { reply(custom) })
  expect(screen.queryByText('一起喝茶吧')).toBeNull()
  expect(document.activeElement).toBe(touch)
})

it('supports the keyboard and keeps chat and window controls even without pinned actions', async () => {
  const { host, touch } = await withShortcuts([])
  fireEvent.keyDown(touch, { key: 'F10', shiftKey: true })
  expect(screen.getByTitle('按住名牌拖动').textContent).toBe('小白 · Codex')
  expect(screen.queryByText('抛球')).toBeNull()
  expect(document.activeElement).toBe(screen.getByText('聊天'))
  fireEvent.click(screen.getByText('桌面管理'))
  expect(document.activeElement).toBe(screen.getByText('打开小屋'))
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(document.activeElement).toBe(touch)
  fireEvent.keyDown(touch, { key: 'ContextMenu' })
  fireEvent.click(screen.getByText('聊天'))
  expect(host.openChat).toHaveBeenCalledOnce()
  expect(host.show).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(touch)
})

it.each(['spin', 'jump', 'heart', 'bubble', 'star'] as const)('plays and clears the %s effect', async id => {
  vi.useFakeTimers()
  const { touch } = await withShortcuts([id, 'head'])
  fireEvent.contextMenu(touch)
  expect(screen.queryByText('抛球')).toBeNull()
  expect(document.activeElement).toBe(screen.getByText(actionName(id)))
  fireEvent.click(screen.getByText(actionName(id)))
  expect(screen.getByRole('status').textContent).toBe(feedback[id].message)
  expect(document.querySelector('.fairy-' + id)).toBeTruthy()
  act(() => vi.advanceTimersByTime(feedback[id].ms!))
  expect(screen.getByRole('status').textContent).toBe('')
  expect(document.querySelector('.fairy-toy')).toBeNull()
})

it('keeps the title outside the scrolling actions and resets scrolling between panels', async () => {
  const { touch } = await withShortcuts(['spin', 'star', 'heart', 'head'])
  fireEvent.keyDown(touch, { key: 'ContextMenu' })
  const panel = screen.getByRole('group', { name: '精灵快捷菜单' })
  const actions = panel.querySelector<HTMLElement>('.fairy-menu-items')!
  expect(actions).toBeTruthy()
  expect(actions.contains(screen.getByLabelText('关闭快捷菜单'))).toBe(false)
  expect(actions.contains(screen.getByText('转风车'))).toBe(true)
  expect(actions.contains(screen.getByText('收起'))).toBe(true)
  actions.scrollTop = 72
  fireEvent.click(screen.getByText('桌面管理'))
  expect(actions.scrollTop).toBe(0)
  expect(actions.contains(screen.getByText('桌面管理'))).toBe(false)
  expect(actions.contains(screen.getByText('打开小屋'))).toBe(true)
  expect(document.activeElement).toBe(screen.getByText('打开小屋'))
})

it('navigates by keyboard and returns from management to its trigger', async () => {
  const { touch, host } = await withShortcuts(['spin', 'star', 'heart'])
  fireEvent.keyDown(touch, { key: 'ContextMenu' })
  const key = (key: string, shiftKey = false) => fireEvent.keyDown(document.activeElement!, { key, shiftKey })
  key('ArrowRight')
  expect(document.activeElement).toBe(screen.getByText('摘星星'))
  key('End')
  expect(document.activeElement).toBe(screen.getByText('收起'))
  key('Tab')
  expect(document.activeElement).toBe(screen.getByLabelText('关闭快捷菜单'))
  key('Tab', true)
  expect(document.activeElement).toBe(screen.getByText('收起'))
  key('Home')
  expect(document.activeElement).toBe(screen.getByText('转风车'))
  fireEvent.click(screen.getByText('桌面管理'))
  key('Backspace')
  expect(document.activeElement).toBe(screen.getByText('桌面管理'))
  key('Escape')
  expect(document.activeElement).toBe(touch)
  expect(host.show).not.toHaveBeenCalled()
})

it('uses only displayed shortcuts and ignores repeats, modifiers and inactive menus', async () => {
  const { touch } = await withShortcuts(['star', 'head'])
  fireEvent.keyDown(touch, { key: '1' })
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.keyDown(touch, { key: 'ContextMenu' })
  const button = screen.getByText('摘星星')
  expect(button.getAttribute('aria-keyshortcuts')).toBe('1')
  for (const event of [{ key: '3' }, { key: '1', ctrlKey: true }, { key: '1', repeat: true }]) {
    fireEvent.keyDown(button, event)
    expect(document.activeElement).toBe(button)
  }
  fireEvent.keyDown(button, { key: '2' })
  expect(screen.getByRole('status').textContent).toBe(feedback.head.message)
  expect(document.activeElement).toBe(touch)
})
