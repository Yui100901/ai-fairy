import type { Profile } from '../profiles/model'
import { demoRoll, useDemoPlayback, type DemoPlayer, type Roles } from './desktopDemo'
import { sample, type Score } from './score'

// Use only the live catalog identifiers that the stage has already inspected.
// Draft previews and calibrated stage buffers never cross the window boundary.
export function useScorePlayback(player: DemoPlayer, cast: Profile[], score: Score,
  ms: number, playing: boolean, round: number, ready = true) {
  const { roles } = sample(score, ms)
  const frames: Roles = {}
  const active = !!player && ready && ms < score.duration
  if (active) cast.forEach((pet, slot) => {
    const role = roles[slot]!
    const id = role.body?.action
    const prop = score.steps.find(s => s.kind === 'prop' && s.slot === slot && s.atMs <= ms && ms < s.atMs + s.durationMs)
    frames[pet.id] = {
      action: role.action, sourceId: id && score.sources?.get(id) || score.sourceId,
      message: role.message, paused: !playing, beat: role.body?.id,
      toy: prop?.prop === 'cookie' ? 'snack' : prop?.prop === 'star' ? 'star' : undefined,
      roll: demoRoll(round + (role.body?.atMs ?? 0)),
    }
  })
  useDemoPlayback(player, active ? 'score/' + round : undefined, frames)
}
