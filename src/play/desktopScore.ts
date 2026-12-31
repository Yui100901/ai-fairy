import type { Profile } from '../profiles/model'
import { demoRoll, useDemoPlayback, type DemoPlayer, type Roles } from './desktopDemo'
import { cueAt, type StagePlan } from './stagePlan'
import { legacyKeys, sample, type Score } from './score'

// Use only the live catalog identifiers that the stage has already inspected.
// Draft previews and calibrated stage buffers never cross the window boundary.
export function useScorePlayback(player: DemoPlayer, cast: Profile[], score: Score,
  ms: number, playing: boolean, round: number, ready = true, plan?: StagePlan) {
  const { roles } = sample(score, ms)
  const frames: Roles = {}
  const active = !!player && ready && ms < score.duration
  if (active) cast.forEach((pet, slot) => {
    const role = roles[slot]!
    const part = plan?.parts[slot]
    const calibrated = part && cueAt(part, ms)
    // cueAt also supplies the pre-roll pose. Only a started step owns a
    // beat, including its held final frame during gaps and the closing tail.
    const started = calibrated && ms >= calibrated.cue.atMs ? calibrated.cue : undefined
    const beat = calibrated ? started?.stepId : role.body?.id
    const onset = calibrated ? started?.atMs : role.body?.atMs
    const id = calibrated?.cue.action ?? role.body?.action
    const prop = score.steps.find(s => s.kind === 'prop' && s.slot === slot && s.atMs <= ms && ms < s.atMs + s.durationMs)
    const name = prop?.prop ?? prop?.id.split('-')[0]
    const timing = calibrated?.cue.timing ?? (role.body && { durationMs: role.body.durationMs, markers: [] })
    const media = calibrated?.cue.media
    const index = media?.kind === 'strip' ? media.candidate : undefined
    const clip = media && media.kind !== 'strip' ? media.candidate : undefined
    frames[pet.id] = {
      action: calibrated?.cue.action ?? role.action, sourceId: id && score.sources?.get(id) || score.sourceId,
      message: role.message, paused: !playing, beat,
      substitute: !calibrated && !!id && !pet.packId && !!legacyKeys.get(id) && legacyKeys.get(id) !== role.action,
      toy: name === 'cookie' ? 'snack' : name === 'star' ? 'star' : undefined,
      roll: demoRoll(round + (onset ?? 0)),
      time: timing ? { ...timing, index, clip, paused: !playing || (!!calibrated && !started), sent: Date.now(),
        offset: calibrated?.elapsedMs ?? ms - role.body!.atMs } : undefined,
    }
  })
  useDemoPlayback(player, active ? 'score/' + round : undefined, frames)
}
