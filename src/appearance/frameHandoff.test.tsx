// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RenderSurface } from './RenderSurface'
import { getFrame, paintGeneration, type RenderFrame } from './frame'
import type { Registry, RenderContext, VisualInput } from './renderer'

const idle: VisualInput = {
  instanceId: 'codex', target: 'desktop/0', purpose: 'desktop', appearance: 'codex',
  pose: 'idle', action: 'idle', packId: 'demo', revision: 1,
}
const touch: Partial<VisualInput> = { pose: 'happy', action: 'touched', localPose: 'touch:ear-left', round: 1 }
const frame = (placeholder = false): RenderFrame => ({
  aspect: 1, rect: { x: 0, y: 0, width: 1, height: 1 },
  regions: [], alphaAt: () => 255, copyTo: vi.fn(), flat: {}, placeholder,
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function setup(start: Partial<VisualInput> = {}) {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const players: RenderContext[] = []
  const dispose = vi.fn(), paint = vi.fn(), invalidate = vi.fn()
  const registry: Registry = { pack: {
    capabilities: { hit: true, motion: true, share: true },
    start(ctx) { players.push(ctx); return { dispose } },
  } }
  const surface = (patch: Partial<VisualInput>) => <RenderSurface {...idle} {...start} {...patch}
    registry={registry} size={164} onPaint={paint} onInvalidate={invalidate} />
  const view = render(surface({}))
  const canvas = view.container.querySelector('canvas')!
  // Assigning even the same width erases every pixel in the backing store.
  const erase = vi.spyOn(canvas, 'width', 'set')
  const current = () => players.at(-1)!
  const change = (patch: Partial<VisualInput>) => view.rerender(surface(patch))
  const hide = () => { hidden.mockReturnValue(true); document.dispatchEvent(new Event('visibilitychange')) }
  return { canvas, erase, change, hide, current, paint, invalidate, dispose, unmount: view.unmount }
}

it('retires hit geometry immediately and never reports the held pixels as a new paint, both ways', () => {
  const app = setup()
  const first = app.current()
  const original = frame()
  first.publish(() => original)
  expect(paintGeneration(original)).toBeDefined()
  app.change(touch)
  expect(first.signal.aborted).toBe(true)
  expect(app.dispose).toHaveBeenCalledOnce()
  expect(getFrame(app.canvas)).toBeNull()
  expect(paintGeneration(original)).toBeUndefined()
  expect(app.canvas.dataset.aspect).toBeUndefined()
  expect(app.invalidate).toHaveBeenLastCalledWith(true)
  vi.advanceTimersByTime(210)
  expect(app.erase).not.toHaveBeenCalled()
  expect(app.paint).toHaveBeenCalledTimes(1)
  const next = app.current()
  const touched = frame()
  next.publish(() => touched)
  expect(getFrame(app.canvas)).toBe(touched)
  vi.advanceTimersByTime(550)
  expect(app.erase).not.toHaveBeenCalled()
  app.change({})
  expect(getFrame(app.canvas)).toBeNull()
  vi.advanceTimersByTime(190)
  expect(app.erase).not.toHaveBeenCalled()
  expect(app.paint).toHaveBeenCalledTimes(2)
  app.current().publish(() => frame())
  expect(app.paint).toHaveBeenCalledTimes(3)
  const stale = vi.fn(() => frame())
  for (const retired of [first, next]) {
    retired.publish(stale)
    retired.invalidate()
    retired.fail('retired')
    retired.audioReady()
  }
  expect(stale).not.toHaveBeenCalled()
  expect(app.erase).not.toHaveBeenCalled()
  expect(app.paint).toHaveBeenCalledTimes(3)
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds the entire burst, including intermediate requests that never published', () => {
  const app = setup()
  app.current().publish(() => frame())
  app.change(touch)
  vi.advanceTimersByTime(260)
  const previous = app.current()
  app.change({ ...touch, round: 2, localPose: 'touch:tail' })
  expect(previous.signal.aborted).toBe(true)
  vi.advanceTimersByTime(139)
  expect(app.erase).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(app.erase).toHaveBeenCalledOnce()
  expect(app.invalidate).toHaveBeenLastCalledWith(false)
  expect(getFrame(app.canvas)).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  const late = vi.fn(() => frame())
  previous.publish(late)
  expect(late).not.toHaveBeenCalled()
  app.current().publish(() => frame())
  expect(app.paint).toHaveBeenCalledTimes(2)
})

it('retains a compatible player when adding a mirror, but revokes an unfinished action on a profile edit', () => {
  const app = setup({ ownerRevision: 1 })
  const original = app.current()
  original.publish(() => frame())
  app.change({ purpose: 'group', ownerRevision: 2 })
  expect(app.current()).toBe(original)
  expect(app.erase).not.toHaveBeenCalled()
  app.change({ purpose: 'group', ownerRevision: 2, ...touch })
  const previous = app.current()
  expect(app.erase).not.toHaveBeenCalled()
  app.change({ purpose: 'group', ownerRevision: 3, ...touch })
  expect(previous.signal.aborted).toBe(true)
  expect(app.erase).toHaveBeenCalledOnce()
  app.current().publish(() => frame())
  app.change({ purpose: 'group', ownerRevision: 4 })
  expect(app.erase).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  'hidden', 'unmount', 'failed', 'invalidated', 'revision', 'outfit', 'revoked', 'other owner', 'different source', 'different target',
])('erases a pending handoff immediately when %s', reason => {
  const app = setup()
  app.current().publish(() => frame())
  app.change(touch)
  const old = app.current()
  expect(app.erase).not.toHaveBeenCalled()
  switch (reason) {
    case 'hidden': app.hide(); break
    case 'unmount': app.unmount(); break
    case 'failed': old.fail('asset failed'); break
    case 'invalidated': old.invalidate(); break
    case 'revision': app.change({ revision: 2 }); break
    case 'outfit': app.change({ packId: 'new' }); break
    case 'revoked': app.change({ packId: null }); break
    case 'other owner': app.change({ instanceId: 'antigravity' }); break
    case 'different source': app.change({ sourceId: 'other' }); break
    case 'different target': app.change({ target: 'desktop/1' }); break
  }
  expect(app.erase).toHaveBeenCalledOnce()
  expect(getFrame(app.canvas)).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  if (reason !== 'invalidated') {
    const stale = vi.fn(() => frame())
    old.publish(stale)
    expect(stale).not.toHaveBeenCalled()
  }
  expect(app.paint).toHaveBeenCalledOnce()
})

const toss = {
  purpose: 'preview', target: 'home', tossOwner: 'codex', ownerRevision: 8,
  sourceId: 'builtin', action: 'interaction:falling', round: 4,
} satisfies Partial<VisualInput>

it('bounds a preview throw across multiple delayed phases without extending the deadline', () => {
  const app = setup(toss)
  app.current().publish(() => frame())
  app.change({ action: 'interaction:collision' })
  const late = app.current()
  vi.advanceTimersByTime(220)
  app.change({ action: 'interaction:airborne' })
  vi.advanceTimersByTime(179)
  expect(app.erase).not.toHaveBeenCalled()
  expect(getFrame(app.canvas)).toBeNull()
  vi.advanceTimersByTime(1)
  expect(app.erase).toHaveBeenCalledOnce()
  const stale = vi.fn(() => frame())
  late.publish(stale)
  expect(stale).not.toHaveBeenCalled()
  expect(app.paint).toHaveBeenCalledOnce()
  app.current().publish(() => frame())
  expect(app.paint).toHaveBeenCalledTimes(2)
})

it.each([
  { round: 5 }, { round: undefined }, { tossOwner: undefined }, { tossOwner: 'other' },
  { ownerRevision: 9 }, { instanceId: 'antigravity' }, { packId: 'another' }, { revision: 2 },
  { target: 'work/draft' }, { sourceId: 'other' }, { purpose: 'wardrobe' as const },
])('clears the held toss picture before switching to %o', change => {
  const app = setup(toss)
  app.current().publish(() => frame())
  const action = 'interaction:land-soft'
  app.change({ action })
  const pending = app.current()
  expect(app.erase).not.toHaveBeenCalled()
  app.change({ action, ...change })
  expect(app.erase).toHaveBeenCalledOnce()
  expect(pending.signal.aborted).toBe(true)
  const stale = vi.fn(() => frame())
  pending.publish(stale)
  expect(stale).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['wardrobe', 'preview', 'placeholder', 'anonymous'])('does not hold %s pixels', mode => {
  const app = setup(mode === 'wardrobe' || mode === 'preview' ? { purpose: mode } :
    mode === 'anonymous' ? { instanceId: undefined } : {})
  app.current().publish(() => frame(mode === 'placeholder'))
  app.change(touch)
  expect(app.erase).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
