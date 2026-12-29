// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('keeps the house names and isolates equal events by verified release content', async () => {
  vi.stubGlobal('BroadcastChannel', class { constructor(readonly name: string) {} })
  const house = await import('./channel')
  expect(house.openChannel('recording').name).toBe('recording')
  expect(() => house.bindSoloChannels('a'.repeat(64))).toThrow()
  vi.resetModules()
  const pet = await import('./channel')
  expect(() => pet.bindSoloChannels('untrusted')).toThrow()
  pet.bindSoloChannels('a'.repeat(64))
  pet.bindSoloChannels('a'.repeat(64))
  expect(() => pet.bindSoloChannels('b'.repeat(64))).toThrow()
  vi.resetModules()
  const other = await import('./channel')
  other.bindSoloChannels('b'.repeat(64))
  for (const event of ['recording', 'typing', 'work', 'lines', 'quota', 'paper', 'diagnostics']) {
    expect(new Set([house, pet, other].map(bus => bus.openChannel(event).name)).size).toBe(3)
  }
})
