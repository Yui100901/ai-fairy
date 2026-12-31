import type { ProgramTrack } from '../psychology/social/programs'
import { relayFrame, type Relay } from './relay'
import { presentation } from '../appearance/sequence'
import { builtinLibrary, relayLines } from '../appearance/builtinLibrary'
import { actionNames, type Action } from '../appearance/actions'

// Mirrors ai_fairy::social::Cue. The native coordinator owns timing, movement
// and acceptance. Neither window rerolls the action or directs its partner.
export interface Cue {
  interaction: number
  segment: number
  spotted?: boolean
  relay?: Relay
  action: 'snack' | 'greet' | 'welcome' | 'watch' | 'mimic' | 'rest' | 'snuggle' | 'paper' |
    'threat' | 'retreat' | 'counter' | 'tease' | 'chase' | 'fly' | 'carry'
  role: 0 | 1
  start: number | null
  duration: number
}

// Paths are immutable for the lifetime of this build. Only the native
// coordinator decides which branch and which leg of a relay is active.
const scores = new Map(builtinLibrary.composites
  .filter(c => c.id.startsWith('social:'))
  .map(c => [c.id, { normal: presentation(c), spotted: presentation(c, 'spotted') }]))
const poses = new Map(builtinLibrary.atoms.map(atom => {
  const direct = atom.id.startsWith('core:')
  const fallback = direct ? atom.id : atom.fallback
  const key = fallback?.slice('core:'.length)
  const pose = key && fallback?.startsWith('core:') && Object.hasOwn(actionNames, key)
    ? { action: key as Action, ...(!direct && { duet: atom.id.replace(':', '-') }) }
    : undefined
  return [atom.id, pose]
}))

export function perform(cue: Cue, now: number, reduced: boolean, program?: ProgramTrack): { action: Action; message: string; duet?: string } | undefined {
  if (cue.start === null || (cue.role !== 0 && cue.role !== 1)) return
  const path = scores.get(`social:${cue.action}`)?.[cue.spotted ? 'spotted' : 'normal']
  const elapsed = now - cue.start
  if (cue.relay) return reduced || cue.duration !== cue.relay.duration
    ? undefined : relayFrame(cue.relay, cue.role, elapsed)
  if (!path || cue.duration !== path.duration || !(elapsed >= 0 && elapsed < path.duration)) return
  if (reduced) {
    const local = elapsed - cue.role * 250
    return { action: local >= 0 && local < 550 ? 'listening' : 'idle', message: '' }
  }
  if (program) {
    const at = elapsed * program.durationMs / cue.duration
    const active = program.steps.filter(s => s.atMs <= at && at < s.atMs + s.durationMs)
    const id = active.find(s => s.action)?.action
    const pose = id && poses.get(id)
    if (!pose) return
    return { ...pose, message: active.find(s => s.text)?.text ?? '' }
  }
  const active = path.steps.filter(s => s.slot === cue.role && s.atMs <= elapsed && elapsed < s.atMs + s.durationMs)
  const id = active.find(s => s.kind === 'body')?.action
  const pose = id && poses.get(id)
  if (!pose) return
  const line = active.find(s => s.kind === 'dialogue')
  const relay = cue.segment === 1 && line ? relayLines[line.id] : undefined
  return { ...pose, message: relay ?? line?.text ?? '' }
}
