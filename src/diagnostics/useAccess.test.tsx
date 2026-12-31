// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { Report } from './Diagnostics'
import { useAccess } from './useAccess'

afterEach(cleanup)

it('requires a current positive session with a matching login, independent of usage availability', () => {
  const hook = renderHook(() => useAccess(undefined, []))
  const sample: Report = { cli: 'ready', version: '1.2.3', transport: 'ready', accountRef: null,
    login: 'signedIn', chat: 'ready', quota: 'unsupported' }
  function run(change: Partial<Report>) {
    act(() => { hook.result.current.probe('antigravity')({ ...sample, ...change }) })
    return hook.result.current.enabled.antigravity
  }
  expect(run({})).toBe(true)
  expect(run({ quota: 'restricted' })).toBe(true)
  expect(run({ login: 'unknown', quota: 'ready' })).toBe(false)
  expect(run({ login: 'chatgpt' })).toBe(false)
  expect(run({ chat: 'unverified', quota: 'ready' })).toBe(false)
  expect(run({ version: null })).toBe(false)
  expect(run({ transport: 'restricted' })).toBe(false)
  expect(run({ login: 'signedOut' })).toBe(false)
  let late!: (report: Report) => boolean
  act(() => { late = hook.result.current.probe('antigravity') })
  act(() => hook.result.current.resetSource('antigravity'))
  expect(late(sample)).toBe(false)
  expect(hook.result.current.enabled.antigravity).toBe(false)
})
