// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { Dashboard, status } from './Dashboard'
import { WorkBoard, type WorkFeed } from './model'

vi.mock('../appearance/Fairy', () => ({ Fairy: () => null }))
afterEach(() => { cleanup(); vi.useRealTimers() })

it('labels equal names and one shared source, separates simulated events and retains unknown counts after sleep', () => {
  vi.useFakeTimers()
  const now = Date.now()
  const board = new WorkBoard(now)
  board.accept([{task: 1, kind: 'testing', at: now}], now)
  const feed: WorkFeed = { ...board.snapshot(now), runtime:'codex', generation:1, source:'local' }
  const pets = defaults().pets.map(p => ({ ...p, name:'小星', runtime:'codex' as const }))
  const third = { ...pets[0]!, id:'dsh', runtime:'dsh' as const, name:'小雪' }
  const sim = { ...feed, source:'simulation' as const, runtime:'dsh' }
  const edit = vi.fn()
  const props = {
    pets: [...pets, third], feeds:{codex:feed, antigravity:feed, dsh:sim}, offline:{}, edit, visible:true,
    review:{ enabled:false, days:[], failed:false, clear: vi.fn(), toggle:vi.fn() },
  }
  const page = render(<Dashboard {...props} />)
  expect(screen.getByRole('article',{name:'小星 · codex'}).textContent).toContain('运行测试')
  expect(screen.getByRole('article',{name:'小星 · antigravity'}).textContent).toContain('共用同一快照')
  expect(within(screen.getByLabelText('模拟状态')).getByText('小雪')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('来源'), {target:{value:'codex'}})
  expect(screen.queryByRole('article', {name:'小雪'})).toBeNull()
  fireEvent.change(screen.getByLabelText('精灵'), {target:{value:'antigravity'}})
  expect(screen.getAllByRole('article')).toHaveLength(1)
  fireEvent.click(screen.getByText('工作联动设置'))
  expect(edit).toHaveBeenCalledWith(pets[1])
  vi.setSystemTime(now+100_000)
  // Wall-clock jumps cannot decide a live source's expiry in this view.
  expect(status(feed, false, Date.now())).toBe('活动')
  const expired = { ...feed, ...board.snapshot(Date.now()) }
  page.rerender(<Dashboard {...props} feeds={{ ...props.feeds, codex: expired, antigravity: expired }} />)
  expect(screen.getByText('已过期')).toBeTruthy()
  expect(screen.getByText('有效任务 未知')).toBeTruthy()
  expect(status(undefined,false,now)).toBe('未启用')
  expect(status(undefined,true,now)).toBe('已断开')
  expect(status(feed,false,now)).toBe('活动')
})
