import { describe, expect, it } from 'vitest'
import {
  capabilities,
  defaultCapabilityPreferences,
  endCapabilitySession,
  grantCapability,
  isCapabilityGranted,
  readCapabilityPreferences,
  revokeAllCapabilities,
  revokeCapability,
  setCapability,
  startCapabilitySession,
  writeCapabilityPreferences,
  type CapabilityStorage,
} from './capabilities'

class MemoryStorage implements CapabilityStorage {
  private readonly values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
  removeItem(key: string) { this.values.delete(key) }
}

describe('solo capability contract', () => {
  it('is fail-closed and independent by default', () => {
    const preferences = defaultCapabilityPreferences()
    expect(preferences.enabled).toEqual({
      follow: false, autostart: false, quota: false, work: false, chat: false,
    })
    expect(capabilities).toHaveLength(5)
  })

  it('round-trips only a valid versioned preference document', () => {
    const storage = new MemoryStorage()
    const initial = setCapability(defaultCapabilityPreferences(), 'quota', true)
    writeCapabilityPreferences(storage, initial)
    expect(readCapabilityPreferences(storage)).toEqual(initial)

    storage.setItem('ai-fairy.solo.capabilities.v1', '{"version":1,"enabled":{"chat":true}}')
    expect(readCapabilityPreferences(storage)).toEqual(defaultCapabilityPreferences())
    storage.setItem('ai-fairy.solo.capabilities.v1', '{"version":99,"enabled":{"follow":true,"autostart":false,"quota":false,"work":false,"chat":false}}')
    expect(readCapabilityPreferences(storage)).toEqual(defaultCapabilityPreferences())
  })

  it('does not let one switch enable another', () => {
    const preferences = setCapability(defaultCapabilityPreferences(), 'follow', true)
    expect(preferences.enabled.follow).toBe(true)
    expect(preferences.enabled.autostart).toBe(false)
    expect(preferences.enabled.quota).toBe(false)
    expect(preferences.enabled.work).toBe(false)
    expect(preferences.enabled.chat).toBe(false)
  })

  it('requires an enabled capability before granting a session', () => {
    const session = startCapabilitySession('fixed')
    const disabled = defaultCapabilityPreferences()
    expect(grantCapability(disabled, session, 'chat')).toEqual(session)
    const enabled = setCapability(disabled, 'chat', true)
    const granted = grantCapability(enabled, session, 'chat')
    expect(granted).toEqual({ nonce: 'fixed', grants: { chat: true } })
    expect(isCapabilityGranted(enabled, granted, 'chat')).toBe(true)
    expect(isCapabilityGranted(enabled, granted, 'quota')).toBe(false)
  })

  it('revokes one capability without touching another grant', () => {
    let preferences = defaultCapabilityPreferences()
    preferences = setCapability(preferences, 'chat', true)
    preferences = setCapability(preferences, 'work', true)
    let session = startCapabilitySession('fixed')
    session = grantCapability(preferences, session, 'chat')
    session = grantCapability(preferences, session, 'work')
    const revoked = revokeCapability(preferences, session, 'chat')
    expect(revoked.preferences.enabled).toMatchObject({ chat: false, work: true })
    expect(isCapabilityGranted(revoked.preferences, revoked.session, 'chat')).toBe(false)
    expect(isCapabilityGranted(revoked.preferences, revoked.session, 'work')).toBe(true)
  })

  it('revokes all settings and active grants together', () => {
    let preferences = defaultCapabilityPreferences()
    for (const capability of capabilities) preferences = setCapability(preferences, capability, true)
    let session = startCapabilitySession('fixed')
    for (const capability of capabilities) session = grantCapability(preferences, session, capability)
    const revoked = revokeAllCapabilities(preferences, session)
    expect(revoked.preferences).toEqual(defaultCapabilityPreferences())
    expect(revoked.session).toEqual({ nonce: 'fixed', grants: {} })
    for (const capability of capabilities) expect(isCapabilityGranted(revoked.preferences, revoked.session, capability)).toBe(false)
  })

  it('invalidates all grants when the independent process exits', () => {
    const preferences = setCapability(defaultCapabilityPreferences(), 'follow', true)
    const session = grantCapability(preferences, startCapabilitySession('fixed'), 'follow')
    expect(isCapabilityGranted(preferences, session, 'follow')).toBe(true)
    const ended = endCapabilitySession(session)
    expect(ended).toEqual({ nonce: 'fixed', grants: {} })
    expect(isCapabilityGranted(preferences, ended, 'follow')).toBe(false)
  })
})
