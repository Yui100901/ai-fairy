// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { ScorePreview } from './ScorePreview'
import { mailScore, sample, starMail } from './score'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })
const relay = starMail.composites.find(c => c.id === 'starmail:relay')!

it('binds every role and every line in six stories, including a mixed cast', () => {
  expect(starMail.composites).toHaveLength(6)
  for (const story of starMail.composites) {
    const score = mailScore(story, Array.from({ length: story.slots }, (_, i) => i === 1))
    const roles = new Set<number>()
    for (const s of score.steps) {
      if (s.kind === 'body') {
        roles.add(s.slot!)
        const action = sample(score, s.atMs).roles[s.slot!]!.action
        expect(action).not.toBe('idle')
        if (s.slot !== 1) expect(action).not.toContain('duet-')
      }
      if (s.kind === 'dialogue') expect(score.lines[s.id]).toBeTruthy()
    }
    expect(roles.size).toBe(story.slots)
    expect(sample(score, score.duration).prop).toBeUndefined()
  }
})

it('has one prop owner at each relay boundary and no replayed events when seeking', () => {
  const score = mailScore(relay, [true, false, true])
  expect(sample(score, 0).roles[0]?.action).toBe('duet-give')
  expect(sample(score, 800).roles[1]?.action).toBe('touched')
  for (const start of [400, 2400]) {
    expect(sample(score, start - 1).prop?.id).toBe('star-give')
    expect(sample(score, start).prop?.id).toBe('star-air')
    expect(sample(score, start + 400).prop?.lift).toBe(1)
    expect(sample(score, start + 800).prop?.id).toBe('star-receive')
    expect(sample(score, start + 800).prop?.x).toBeGreaterThan(sample(score, start).prop!.x)
  }
  expect(sample(score, 4000).prop).toBeUndefined()
  expect(sample(score, 4000).roles[2]?.message).toContain('邮戳')
})

it('pauses, seeks, restarts and releases the preview clock', () => {
  vi.useFakeTimers()
  const close = vi.fn()
  const cast = defaults().pets.slice(0, 2)
  cast.push({ ...cast[0]!, id: 'dsh', name: '小鲸', appearance: 'dsh' })
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const { unmount } = render(<ScorePreview cast={cast} still={false} close={close}
    score={mailScore(relay, [false, false, false])} />)
  const time = screen.getByRole('slider') as HTMLInputElement
  act(() => vi.advanceTimersByTime(600))
  fireEvent.click(screen.getByText('暂停'))
  const stopped = time.value
  act(() => vi.advanceTimersByTime(200))
  expect(time.value).toEqual(stopped)
  fireEvent.click(screen.getByText('第 2 次交接'))
  expect(time.valueAsNumber).toBe(2400)
  fireEvent.click(screen.getByText('重播'))
  expect(time.valueAsNumber).toBe(0)
  fireEvent.click(screen.getByText('停止预演'))
  expect(close).toHaveBeenCalledOnce()
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})
