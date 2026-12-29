import { expect, it, vi } from 'vitest'
import { actionNames } from './actions'
import type { RenderFrame } from './frame'
import { createRenderer, type Adapter, type RenderContext, type VisualInput } from './renderer'

const input: VisualInput = {
  instanceId: 'pet-' + '4'.repeat(32), appearance: 'codex', pose: 'idle', target: 'pin',
  purpose: 'wardrobe', packId: 'a', action: 'playing', candidate: 1,
}
const view = { size: 100, dpr: 1.25, reduced: false }
const frame: RenderFrame = {
  aspect: 2, rect: { x: 0, y: .25, width: 1, height: .5 },
  regions: [], alphaAt: () => 24, copyTo: vi.fn(),
}

function fixture(capabilities: Adapter['capabilities'] = { hit: true, motion: true, audition: true },
  builtin?: Adapter) {
  const events = { frame: vi.fn(), invalidate: vi.fn(), ready: vi.fn(),
    notice: vi.fn(), modelFailure: vi.fn(), audioReady: vi.fn(), terminal: vi.fn() }
  const contexts: RenderContext[] = []
  const listen = vi.fn()
  const dispose = vi.fn()
  const pack = { capabilities, start(ctx: RenderContext) {
    contexts.push(ctx)
    return { listen, dispose }
  } }
  const host = createRenderer({} as HTMLCanvasElement, { pack, builtin }, events)
  return { host, events, contexts, listen, dispose }
}

it('owns a generation per target and preserves its selection until an action or resource change', () => {
  const { host, events, contexts, listen, dispose } = fixture()
  host.update(input, view)
  const first = contexts[0]!
  first.publish(() => frame)
  first.publish(() => frame)
  expect(events.ready).toHaveBeenCalledOnce()
  expect(events.frame.mock.calls).toEqual([[frame, true], [frame, false]])
  host.listen(true)
  first.audioReady()
  expect(events.audioReady).toHaveBeenCalledOnce()
  expect(listen).toHaveBeenLastCalledWith(true)
  host.update({ ...input }, { ...view })
  expect(contexts).toHaveLength(1)
  host.pause()
  host.pause()
  host.visible(false)
  host.resume()
  expect(first.signal.aborted).toBe(true)
  expect(dispose).toHaveBeenCalledOnce()
  host.visible(true)
  host.update(input, { size: 120, dpr: 2, reduced: true })
  expect(contexts[2]).toMatchObject({ size: 120, dpr: 2, reduced: true })
  expect(contexts[2]!.selection).toBe(first.selection)
  host.update({ ...input, action: 'talking' }, view)
  expect(contexts[3]!.selection).not.toBe(first.selection)
  expect(contexts[3]!.selection.history).toBe(first.selection.history)
  for (const update of [{ revision: 2 }, { instanceId: 'antigravity' }, { target: 'other' }]) {
    const history = contexts.at(-1)!.selection.history
    host.update({ ...input, ...update }, view)
    expect(contexts.at(-1)!.selection.history).not.toBe(history)
  }
  host.dispose()
  host.dispose()
  host.update(input, view)
  host.resume()
  expect(dispose).toHaveBeenCalledTimes(7)
  expect(contexts).toHaveLength(7)
})

it('maps the built-in semantic fallback while leaving the canonical request available to packs', () => {
  const { host, contexts } = fixture()
  host.update({ ...input, action: 'core:playing', round: 1 }, view)
  expect(contexts[0]).toMatchObject({ pose: 'happy', action: 'playing', atomic: { action: 'core:playing' } })
  host.update({ ...input, action: 'core:playing', round: 2 }, view)
  expect(contexts[1]!.selection).not.toBe(contexts[0]!.selection)
  expect(contexts[1]!.selection.history).toBe(contexts[0]!.selection.history)
  host.dispose()
})

it('rejects stale draws, success, error and audio before drawing or notifying', () => {
  const { host, contexts, events } = fixture()
  host.listen(true)
  host.update(input, view)
  host.update({ ...input, packId: 'b' }, view)
  function late(old: RenderContext) {
    const draw = vi.fn(() => frame)
    old.publish(draw, true)
    old.notice('stale')
    old.rejectModel('stale')
    old.audioReady()
    old.fail('stale')
    expect(draw).not.toHaveBeenCalled()
    expect(events.notice).not.toHaveBeenCalledWith('stale')
    expect(events.modelFailure).not.toHaveBeenCalled()
    expect(events.terminal).not.toHaveBeenCalled()
    expect(events.audioReady).not.toHaveBeenCalled()
    expect(events.ready).toHaveBeenCalledOnce()
    expect(events.frame).toHaveBeenCalledOnce()
  }
  contexts[1]!.publish(() => frame)
  late(contexts[0]!)
  host.dispose()
  late(contexts[1]!)
})

it('tracks model failure separately from transient notices until retry, replacement or disposal', () => {
  const { host, contexts, events } = fixture()
  host.update(input, view)
  contexts[0]!.rejectModel('WebGL')
  contexts[0]!.notice('video')
  host.visible(false)
  host.visible(true)
  host.update({ ...input, action: 'idle' }, view)
  expect(contexts.at(-1)!.selection.modelFailure).toBe('WebGL')
  expect(events.modelFailure.mock.calls).toEqual([['WebGL']])
  host.update({ ...input, revision: 1 }, view)
  expect(contexts.at(-1)!.selection.modelFailure).toBeUndefined()
  contexts.at(-1)!.rejectModel('retry failed')
  host.visible(false)
  host.update({ ...input, packId: 'b' }, view)
  expect(events.modelFailure.mock.calls).toEqual([['WebGL'], [''], ['retry failed'], ['']])
  host.visible(true)
  contexts.at(-1)!.rejectModel('budget')
  host.dispose()
  expect(events.modelFailure.mock.calls.slice(-2)).toEqual([['budget'], ['']])
})

it('only forwards approved visual controls and degrades optional features without new engines', () => {
  const { host, contexts, listen } = fixture({ hit: true })
  const extra = { ...input, module: 'unknown', identity: 'private', action: 'constructor' }
  host.update({ ...extra, purpose: 'desktop' }, view)
  host.listen(true)
  expect(contexts[0]).toMatchObject({ action: 'idle', reduced: true, candidate: undefined, plan: undefined })
  expect(contexts[0]).not.toHaveProperty('identity')
  expect(contexts[0]).not.toHaveProperty('module')
  for (const action of Object.keys(actionNames)) {
    host.update({ ...input, action }, view)
    expect(contexts.at(-1)!.action).toBe(action)
  }
  expect(Object.keys(actionNames)).toHaveLength(15)
  expect(listen).not.toHaveBeenCalled()
  host.dispose()
})

it('uses one bounded fallback for missing required capability, even on synchronous failure', () => {
  const dispose = vi.fn()
  const start = vi.fn((ctx: RenderContext) => {
    expect(ctx.packId).toBeUndefined()
    ctx.fail('no canvas')
    ctx.fail('twice')
    return { dispose }
  })
  const { host, events, contexts } = fixture({ hit: true },
    { capabilities: { hit: true, share: true }, start })
  host.update({ ...input, purpose: 'group' }, view)
  expect(contexts).toHaveLength(0)
  expect(start).toHaveBeenCalledOnce()
  expect(dispose).toHaveBeenCalledOnce()
  expect(events.terminal.mock.calls).toEqual([['no canvas']])
  host.dispose()
})

it('does not restart a shareable desktop source for its first or last mirror', () => {
  const { host, contexts, dispose } = fixture({ hit: true, share: true })
  host.update({ ...input, purpose: 'desktop' }, view)
  host.update({ ...input, purpose: 'group' }, view)
  host.update({ ...input, purpose: 'desktop' }, view)
  expect(contexts).toHaveLength(1)
  expect(dispose).not.toHaveBeenCalled()
  host.update({ ...input, purpose: 'preview' }, view)
  expect(contexts[1]!.selection.history).not.toBe(contexts[0]!.selection.history)
  host.dispose()
})

it('keeps model preferences per host, clears them for unrelated packs and ignores late context loss', () => {
  const left = fixture({ hit: true, motion: true })
  const right = fixture({ hit: true, motion: true })
  const choice = { packId: 'a', mode: '3d' as const }
  left.host.update({ ...input, modelSettings: choice }, view)
  right.host.update({ ...input, modelSettings: { ...choice, mode: '2d' } }, view)
  expect(right.contexts[0]!.modelSettings?.mode).toBe('2d')
  const first = left.contexts[0]!
  expect(first.modelSettings).toBe(choice)
  first.fail('WebGL 上下文丢失')
  first.fail('恢复失败')
  expect(left.events.terminal).toHaveBeenCalledOnce()
  left.host.update({ ...input, modelSettings: choice, revision: 1 }, view)
  expect(left.contexts[1]!.modelSettings).toBe(choice)
  left.host.update({ ...input, modelSettings: choice, packId: 'other' }, view)
  expect(left.contexts[2]!.modelSettings).toBeUndefined()
  expect(right.contexts[0]!.current()).toBe(true)
  left.host.dispose()
  right.host.dispose()
})

it('accepts raw clip auditions only on preview targets, including in-place scene updates', () => {
  const update = vi.fn(() => true)
  const start = vi.fn((_ctx: RenderContext) => ({ update, dispose: vi.fn() }))
  const pack = { capabilities: { hit: true, motion: true, share: true }, start }
  const host = createRenderer({} as HTMLCanvasElement, { pack }, { invalidate: vi.fn(), frame: vi.fn() })
  const settings = { packId: 'a', mode: '3d' as const, clips: { idle: 2 } }
  const modelSettings = Object.freeze({ ...settings, previewClip: 0 })
  host.update({ ...input, modelSettings }, view)
  expect(start.mock.calls[0]![0].modelSettings).toBe(modelSettings)
  host.update({ ...input, modelSettings, purpose: 'preview' }, view)
  expect(start.mock.calls[1]![0].modelSettings).toBe(modelSettings)
  host.update({ ...input, purpose: 'preview', modelSettings: { ...modelSettings, packId: 'b' } }, view)
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ modelSettings: undefined }))
  host.update({ ...input, modelSettings, purpose: 'desktop' }, view)
  expect(start.mock.calls[2]![0].modelSettings).toEqual(settings)
  host.update({ ...input, purpose: 'group', modelSettings: { ...modelSettings, previewClip: null } }, view)
  expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ modelSettings: settings }))
  expect(start).toHaveBeenCalledTimes(3)
  host.dispose()
})
