export const CAPABILITY_STORAGE_KEY = 'ai-fairy.solo.capabilities.v1' as const
export const CAPABILITY_VERSION = 1 as const

export const capabilities = ['follow', 'autostart', 'quota', 'work', 'chat'] as const
export type Capability = typeof capabilities[number]
export type CapabilityFlags = Record<Capability, boolean>

export interface CapabilityPreferences {
  version: typeof CAPABILITY_VERSION
  enabled: CapabilityFlags
}

export interface CapabilitySession {
  nonce: string
  grants: Partial<Record<Capability, true>>
}

export interface CapabilityStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export function defaultCapabilityFlags(): CapabilityFlags {
  return Object.fromEntries(capabilities.map(capability => [capability, false])) as CapabilityFlags
}

export function defaultCapabilityPreferences(): CapabilityPreferences {
  return { version: CAPABILITY_VERSION, enabled: defaultCapabilityFlags() }
}

function validFlags(value: unknown): value is CapabilityFlags {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    capabilities.every(capability => typeof (value as Record<string, unknown>)[capability] === 'boolean') &&
    Object.keys(value).every(key => (capabilities as readonly string[]).includes(key))
}

export function readCapabilityPreferences(storage: CapabilityStorage): CapabilityPreferences {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(CAPABILITY_STORAGE_KEY) ?? '')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).version === CAPABILITY_VERSION &&
      validFlags((parsed as Record<string, unknown>).enabled)) {
      return { version: CAPABILITY_VERSION, enabled: { ...parsed.enabled } }
    }
  } catch {
    // A missing, malformed or unavailable preference store is fail-closed.
  }
  return defaultCapabilityPreferences()
}

export function writeCapabilityPreferences(storage: CapabilityStorage, preferences: CapabilityPreferences): void {
  storage.setItem(CAPABILITY_STORAGE_KEY, JSON.stringify({
    version: CAPABILITY_VERSION,
    enabled: { ...preferences.enabled },
  }))
}

export function setCapability(
  preferences: CapabilityPreferences, capability: Capability, enabled: boolean,
): CapabilityPreferences {
  return {
    version: CAPABILITY_VERSION,
    enabled: { ...preferences.enabled, [capability]: enabled },
  }
}

export function revokeCapability(
  preferences: CapabilityPreferences, session: CapabilitySession, capability: Capability,
): { preferences: CapabilityPreferences; session: CapabilitySession } {
  const next = { ...session.grants }
  delete next[capability]
  return {
    preferences: setCapability(preferences, capability, false),
    session: { ...session, grants: next },
  }
}

export function revokeAllCapabilities(
  preferences: CapabilityPreferences, session: CapabilitySession,
): { preferences: CapabilityPreferences; session: CapabilitySession } {
  return {
    preferences: { version: CAPABILITY_VERSION, enabled: defaultCapabilityFlags() },
    session: { ...session, grants: {} },
  }
}

export function startCapabilitySession(nonce = randomNonce()): CapabilitySession {
  return { nonce, grants: {} }
}

export function grantCapability(
  preferences: CapabilityPreferences, session: CapabilitySession, capability: Capability,
): CapabilitySession {
  if (!preferences.enabled[capability]) return session
  return { ...session, grants: { ...session.grants, [capability]: true } }
}

export function isCapabilityGranted(
  preferences: CapabilityPreferences, session: CapabilitySession, capability: Capability,
): boolean {
  return preferences.enabled[capability] === true && session.grants[capability] === true
}

export function endCapabilitySession(session: CapabilitySession): CapabilitySession {
  return { ...session, grants: {} }
}

function randomNonce(): string {
  const cryptoObject = globalThis.crypto
  if (cryptoObject?.randomUUID) return cryptoObject.randomUUID()
  return Math.random().toString(36).slice(2) + Date.now().toString(36)
}
