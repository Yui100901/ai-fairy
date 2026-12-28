// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { FrameMeter, painted, useFrameMeter } from './frameMeter'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('accepts snapshots on demand only, rejects stale replies and disposes the channel', () => {
  const ports = new Set<Port>()
  class Port {
    onmessage?: (event: { data: unknown }) => void
    constructor() { ports.add(this) }
    close() { ports.delete(this) }
    postMessage(data: unknown) {
      for (const peer of ports) if (peer !== this) peer.onmessage?.({ data })
    }
  }
  vi.stubGlobal('BroadcastChannel', Port)
  function Window() { useFrameMeter('codex'); return null }
  const { unmount } = render(<><Window/><FrameMeter pets={defaults().pets} open={['codex']}/></>)
  const details = screen.getByText('绘制计数').closest('details')!
  act(() => { details.open = true; fireEvent(details, new Event('toggle')) })
  expect(screen.getByText(/0 帧/)).toBeTruthy()
  painted()
  expect(screen.getByText(/0 帧/)).toBeTruthy()
  fireEvent.click(screen.getByText('刷新计数'))
  expect(screen.getByText(/1 帧/)).toBeTruthy()
  act(() => ports.values().next().value!.postMessage({ ticket: 1, id: 'codex', count: 99, hidden: false }))
  expect(screen.queryByText(/99 帧/)).toBeNull()
  expect(screen.getByText(/已收起/)).toBeTruthy()
  act(() => { details.open = false; fireEvent(details, new Event('toggle')) })
  expect(ports.size).toBe(1)
  unmount()
  expect(ports.size).toBe(0)
})
