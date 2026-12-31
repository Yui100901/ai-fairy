import { clamp, type MindState, type Recent, type Role } from './model'
import type { EventKind } from './options'

export interface MemoryQuery {
  enabled: boolean
  paused?: boolean
  rootId?: string
  role?: Role
  windowMs?: number
  repeatFactor?: number
  cap?: number
  persistent?: Recent[]
  // Native experience timestamps use Unix ms. In-session events use host ms.
  unixNow?: number
}
export function memoryFor(state: MindState, subject: string | undefined, options: MemoryQuery) {
  const memory: {cooperation?: number; threat?: number} = {}
  const matches: {kind: EventKind; remainingMs: number; contribution: number}[] = []
  if (!subject || subject === state.owner || !options.enabled || options.paused) return {memory, matches}
  const windowMs = options.windowMs ?? 120_000
  const cap = clamp(options.cap ?? 100)
  const repeat = clamp(options.repeatFactor ?? .5, 0, 1)
  const seen = new Set<string>()
  const counts = {cooperation: 0, threat: 0}
  const records = state.recent.map(row => ({row, now: state.at}))
  if (options.unixNow !== undefined) {
    for (const row of options.persistent?.slice(-5) ?? []) {
      if (row.result === 'completed') records.push({row, now: options.unixNow})
    }
  }
  records.sort((a,b) => (a.now - a.row.at) - (b.now - b.row.at))
  for (const {row, now} of records) {
    if (row.subject !== subject || !row.rootId || row.rootId === options.rootId || seen.has(row.rootId) ||
        options.role && options.role !== row.role || !Number.isSafeInteger(row.at) || !Number.isSafeInteger(row.expires) ||
        !Number.isSafeInteger(now) || row.at > now || row.expires <= now || !Number.isFinite(row.salience)) continue
    const remainingMs = Math.min(row.expires, row.at + windowMs) - now
    if (remainingMs <= 0) continue
    const threat = row.kind === 'social.threat.started' || row.kind === 'social.retreat.completed'
    const cooperation = row.result === 'completed' &&
      ['social.cooperation.completed','social.comfort.completed','social.relay.completed'].includes(row.kind)
    if (!threat && !cooperation) continue
    const key = threat ? 'threat' : 'cooperation'
    const previous = memory[key] ?? 0
    const weight = clamp(row.salience, 0, 1) * remainingMs / windowMs * repeat ** counts[key]++
    const contribution = Math.min(cap - previous, 100 * weight)
    seen.add(row.rootId)
    memory[key] = previous + contribution
    matches.push({kind: row.kind, remainingMs, contribution})
  }
  return {memory, matches}
}
