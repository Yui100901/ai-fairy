// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { pets } from '../preview/model'

const flag = 'VITE_FAIRY_DRAG_TRACE'
let detach: (() => void) | undefined
beforeEach(() => {
  vi.resetModules()
  vi.stubEnv('DEV', true)
  vi.stubEnv(flag, '1')
})
afterEach(() => {
  cleanup()
  detach?.()
  detach = undefined
  vi.unstubAllEnvs()
  vi.useRealTimers()
  localStorage.clear()
})

async function install(watchMove?: Desktop['watchMove']) {
  const { dragTrace } = await import('./dragTrace')
  detach = dragTrace!.attach({ watchMove })
  return window.fairyDragTrace!
}
function pointer(type: string, changes?: PointerEventInit) {
  return new PointerEvent(type, {
    pointerId: 17, pointerType: 'mouse', isPrimary: true, button: 0, bubbles: true,
    cancelable: true, clientX: 1928, clientY: 1111, ...changes,
  })
}
const kinds = (json: string) => JSON.parse(json).events.map((e: {kind: string}) => e.kind)

it('cannot opt in outside a development build', async () => {
  vi.stubEnv('DEV', false)
  expect((await import('./dragTrace')).dragTrace).toBeUndefined()
  expect(window.fairyDragTrace).toBeUndefined()
})

it.each([undefined, '0'])('does not expose a recorder without explicit opt-in (%s)', async value => {
  vi.stubEnv(flag, value)
  expect((await import('./dragTrace')).dragTrace).toBeUndefined()
  expect(window.fairyDragTrace).toBeUndefined()
})

it('keeps only ordered local mouse and window markers without swallowing input or storing event data', async () => {
  vi.useFakeTimers()
  const off = vi.fn()
  const watch = vi.fn(async (_move: () => void) => off)
  const api = await install(watch)
  for (const id of ['', 'x'.repeat(49), 'private path', 'x/y']) await expect(api.start(id)).rejects.toThrow()
  expect(watch).not.toHaveBeenCalled()
  const time = Date.now()
  await api.start('a-B_1')
  await expect(api.start('second')).rejects.toThrow()
  const button = document.createElement('button')
  document.body.append(button)
  try {
    const received = vi.fn()
    button.addEventListener('pointerdown', received)
    expect(button.dispatchEvent(pointer('pointerdown'))).toBe(true)
    expect(received).toHaveBeenCalledOnce()
    button.dispatchEvent(new MouseEvent('mousedown', { button: 0 }))
    button.dispatchEvent(pointer('gotpointercapture', { button: -1 }))
    vi.advanceTimersByTime(12)
    watch.mock.calls[0]![0]()
    button.dispatchEvent(pointer('pointerup'))
    button.dispatchEvent(new MouseEvent('mouseup', { button: 0 }))
    button.dispatchEvent(pointer('lostpointercapture', { button: -1 }))
    button.dispatchEvent(new MouseEvent('click', { detail: 1 }))
    button.dispatchEvent(new MouseEvent('contextmenu', { button: 2 }))
    button.dispatchEvent(new Event('focus'))
    button.dispatchEvent(new MouseEvent('click')) // keyboard activation
    button.dispatchEvent(pointer('pointerdown', { pointerType: 'pen' }))
    button.dispatchEvent(pointer('pointerup', { isPrimary: false }))
    button.dispatchEvent(pointer('pointerdown', { button: 2 }))
    button.dispatchEvent(pointer('pointerup', { button: 2 }))
    button.dispatchEvent(new MouseEvent('mouseup', { button: 2 }))
    window.dispatchEvent(new Event('blur'))
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(pointer('pointerdown'))
    window.dispatchEvent(pointer('pointercancel', { button: -1 }))
    const events = ['pointerdown', 'down', 'capture', 'move', 'pointerup', 'up', 'lost', 'click',
      'contextmenu', 'blur', 'focus', 'pointerdown', 'pointercancel']
    expect(JSON.parse(api.finish())).toEqual({
      schema: 1, source: 'pet', run: 'a-B_1', startedAt: time, dropped: 0,
      events: events.map((kind, i) => ({ seq: i + 1, ms: i < 3 ? 0 : 12, kind })),
    })
    expect(off).toHaveBeenCalledOnce()
    expect(() => api.finish()).toThrow()
  } finally { button.remove() }
})

it('follows a left press through capture transfer and its final loss after release', async () => {
  const api = await install(async () => vi.fn<() => void>())
  await api.start('transfer')
  window.dispatchEvent(pointer('pointerdown'))
  window.dispatchEvent(pointer('gotpointercapture', { button: -1 }))
  window.dispatchEvent(pointer('lostpointercapture', { button: -1 }))
  window.dispatchEvent(pointer('pointercancel', { pointerId: 93 }))
  window.dispatchEvent(pointer('gotpointercapture', { button: -1 }))
  window.dispatchEvent(pointer('pointerup'))
  window.dispatchEvent(pointer('lostpointercapture', { pointerId: 93 }))
  window.dispatchEvent(pointer('lostpointercapture', { button: -1 }))
  window.dispatchEvent(pointer('gotpointercapture'))
  window.dispatchEvent(pointer('lostpointercapture'))
  expect(kinds(api.finish())).toEqual(['pointerdown', 'capture', 'lost', 'capture', 'pointerup', 'lost'])
})

it.each([true, false])('records cancellation when capture was already lost: %s', async lostFirst => {
  const api = await install(async () => vi.fn<() => void>())
  await api.start('cancel')
  window.dispatchEvent(pointer('pointerdown'))
  window.dispatchEvent(pointer('gotpointercapture'))
  if (lostFirst) window.dispatchEvent(pointer('lostpointercapture'))
  window.dispatchEvent(pointer('pointercancel', { button: -1 }))
  if (!lostFirst) window.dispatchEvent(pointer('lostpointercapture'))
  window.dispatchEvent(pointer('gotpointercapture'))
  window.dispatchEvent(pointer('pointercancel'))
  expect(kinds(api.finish())).toEqual(['pointerdown', 'capture',
    ...(lostFirst ? ['lost', 'pointercancel'] : ['pointercancel', 'lost'])])
})

it('seals a pending registration before another run and counts overflow without recycling events', async () => {
  const off = vi.fn()
  let resolve!: (off: () => void) => void
  const watch = vi.fn<NonNullable<Desktop['watchMove']>>()
    .mockImplementationOnce(() => new Promise(done => { resolve = done }))
    .mockRejectedValueOnce(Error('private details'))
  const api = await install(watch)
  const pending = api.start('old')
  expect(kinds(api.finish())).toEqual([])
  await api.start('new')
  watch.mock.calls[0]![0]()
  resolve(off)
  await pending
  expect(off).toHaveBeenCalledOnce()
  window.dispatchEvent(pointer('pointerup'))
  for (let i = 0; i < 2050; i++) window.dispatchEvent(new MouseEvent('mouseup'))
  const data = JSON.parse(api.finish())
  expect(data.events).toHaveLength(2048)
  expect(data.events.slice(0, 3).map((e: {kind: string}) => e.kind)).toEqual(['move-unavailable', 'pointerup', 'up'])
  expect(data.events.at(-1)).toMatchObject({ seq: 2048, kind: 'up' })
  expect(data.dropped).toBe(4)
})

it('detaches with the pet even when the native move subscription resolves later', async () => {
  const { FloatingPet } = await import('./FloatingPet')
  let resolve!: (off: () => void) => void
  const watchMove = vi.fn(() => new Promise<() => void>(done => { resolve = done }))
  const host = { list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(), watchMove }
  const view = render(<FloatingPet pet={pets[0]} host={host} />)
  const api = window.fairyDragTrace!
  expect(watchMove).not.toHaveBeenCalled()
  const pending = api.start('mount')
  view.unmount()
  const off = vi.fn(async () => { throw Error('closed') })
  resolve(off)
  await pending
  expect(off).toHaveBeenCalledOnce()
  expect(window.fairyDragTrace).toBeUndefined()
  await expect(api.start('retired')).rejects.toThrow()
})

it('distinguishes system drag, grip, final confirmation and restoring the free position', async () => {
  const api = await install()
  const { beginDrag } = await import('./drag')
  const { beginGrip } = await import('./gravity')
  const { useDock } = await import('./dock')
  const free = { monitor: 'local', x: .5, y: .5 }
  const host = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(async () => {}),
    interaction: vi.fn(async () => {}), grip: vi.fn(async () => null), confirmDrag: vi.fn(async () => true),
    edge: vi.fn(async () => ({ before: free, point: free, right: false, gap: 10 })),
  } satisfies Desktop
  vi.useFakeTimers()
  await api.start('routes')
  const done = vi.fn()
  beginDrag(host, done, undefined, { pointerId: 17, revision: 3, captured: false, anchor: [1, 2] })
  window.dispatchEvent(pointer('pointerup'))
  await vi.advanceTimersByTimeAsync(0)
  beginGrip(host, { first: pointer('pointermove'), anchor: [1, 2] }, 3, done)
  await vi.advanceTimersByTimeAsync(0)
  window.dispatchEvent(pointer('pointerup'))
  await vi.advanceTimersByTimeAsync(0)
  expect(host.drag).toHaveBeenCalledOnce()
  expect(host.grip).toHaveBeenCalledOnce()
  expect(done).toHaveBeenCalledTimes(2)
  localStorage.setItem('ai-fairy:dock:v1:unit', JSON.stringify({ mode: 'free', side: 'auto', snap: 'peek', free }))
  const status = { mode: 'desktop' as const, tray: false, canPosition: true }
  await act(async () => { renderHook(() => useDock('unit', host, status, false, false, 'layout')) })
  expect(host.edge).toHaveBeenCalledWith({ op: 'restore', point: free })
  expect(kinds(api.finish())).toEqual(['move-unavailable', 'lock', 'drag', 'pointerup', 'lock-ok', 'drag-ok',
    'confirm', 'confirm-yes', 'unlock', 'grip', 'lock', 'pointerup', 'confirm', 'confirm-yes', 'unlock', 'edge-restore'])
})

it.each([false, null] as const)('keeps lost capture and the native reply %s distinct without an up', async reply => {
  const api = await install(async () => vi.fn<() => void>())
  const { beginDrag } = await import('./drag')
  vi.useFakeTimers()
  const host = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(async () => {}),
    interaction: vi.fn(async () => {}), confirmDrag: vi.fn(async () => reply),
  }
  await api.start('loss')
  window.dispatchEvent(pointer('pointerdown'))
  window.dispatchEvent(pointer('gotpointercapture'))
  beginDrag(host, vi.fn(), undefined, { pointerId: 17, revision: 2, captured: true, anchor: [1, 2] })
  window.dispatchEvent(pointer('lostpointercapture', { button: -1 }))
  await vi.advanceTimersByTimeAsync(350)
  expect(kinds(api.finish())).toEqual(['pointerdown', 'capture', 'lock', 'drag', 'lost', 'lock-ok', 'drag-ok',
    'confirm', reply === null ? 'confirm-unknown' : 'confirm-no', 'unlock'])
})

it('keeps late drag replies in their original session and drops failure payloads', async () => {
  const api = await install(async () => vi.fn<() => void>())
  const { beginDrag } = await import('./drag')
  vi.useFakeTimers()
  const host = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(async () => {}),
    interaction: vi.fn(async (_active: boolean) => {}), confirmDrag: vi.fn(async () => true),
  }
  const origin = { pointerId: 17, revision: 2, captured: true, anchor: [1, 2] as [number, number] }
  await api.start('first')
  beginDrag(host, vi.fn(), undefined, origin)
  expect(kinds(api.finish())).toEqual(['lock', 'drag'])
  await api.start('retry')
  await vi.advanceTimersByTimeAsync(350)
  host.interaction.mockRejectedValueOnce(Error('do not record'))
  host.drag.mockRejectedValueOnce(Error('do not record'))
  beginDrag(host, vi.fn(), undefined, origin)
  await vi.advanceTimersByTimeAsync(0)
  expect(kinds(api.finish())).toEqual(['lock', 'drag', 'lock-error', 'drag-error', 'unlock'])
})

it('records one X11 route per drag without per-motion samples', async () => {
  const api = await install()
  const { beginDrag } = await import('./drag')
  vi.useFakeTimers()
  const host = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(),
    interaction: vi.fn(async () => {}), trackDrag: vi.fn(async () => {}), confirmDrag: vi.fn(async () => false),
  }
  await api.start('x11')
  beginDrag(host, vi.fn(), undefined, { pointerId: 17, revision: 3, captured: true, anchor: [1, 2], track: true })
  await vi.advanceTimersByTimeAsync(0)
  window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 17, isPrimary: true, buttons: 1 }))
  window.dispatchEvent(pointer('pointerup'))
  await vi.advanceTimersByTimeAsync(0)
  expect(host.trackDrag).toHaveBeenCalledTimes(2)
  expect(host.drag).not.toHaveBeenCalled()
  expect(kinds(api.finish())).toEqual(['move-unavailable', 'x11', 'lock', 'lock-ok', 'pointerup',
    'confirm', 'confirm-no', 'unlock'])
})
