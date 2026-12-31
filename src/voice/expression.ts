import { voiceStyles, type VoiceRule } from '../psychology/config'
import type { Resolved } from './tts'

export type VoiceReport = (reason: string, metrics?: Record<string,number>) => void
export interface FrozenVoice extends Pick<VoiceRule,'mode'|'speed'|'pitch'|'style'|'lineTag'> {
  report?: VoiceReport
}

// Keep this opt-in range in sync with tts/resolve.rs. The native process
// independently validates the saved scope, request, capabilities and range.
export const voiceRange = '语速 0.75–1.25，音高 0–2，风格仅限中性、轻快、温柔、平静、认真'
export function adaptVoice(saved: Resolved, expression?: FrozenVoice) {
  const {capabilities:caps,sources,service} = saved
  const params = {...saved.params}
  const fixed: string[] = [], unsupported: string[] = []
  function available(key: 'speed'|'pitch'|'emotion'|'instructions') {
    if (!caps[key]) unsupported.push(key)
    else if (sources[key] !== 'default') fixed.push(key)
    else return true
    return false
  }
  if (expression && (expression.mode === 'fixed' || expression.mode === 'relative')) {
    const adjust = (base: number, n: number) => expression.mode === 'relative' ? base * n : n
    if (expression.speed !== undefined && available('speed')) {
      params.speed = Math.min(caps.maxSpeed, Math.max(caps.minSpeed,adjust(params.speed,expression.speed)))
    }
    if (expression.pitch !== undefined && available('pitch')) {
      params.pitch = Math.min(2, Math.max(0,adjust(params.pitch,expression.pitch)))
    }
    if (expression.style !== undefined) {
      const style = voiceStyles[expression.style]
      const field = caps.emotion ? 'emotion' : 'instructions'
      // An explicit neutral selection also locks the alternate style path.
      if (sources.emotion !== 'default' || sources.instructions !== 'default') fixed.push('style')
      else if (available(field)) {
        const choices = service?.emotions
        if (style && choices && Object.keys(choices).length && !Object.values(choices).includes(style)) unsupported.push(field)
        else params[field] = style
      }
    }
  }
  const changed = (['speed','pitch','emotion','instructions'] as const).some(k => params[k] !== saved.params[k])
  const inRange = params.speed === saved.params.speed || (params.speed >= .75 && params.speed <= 1.25)
  const metrics = {
    speed: Number(caps.speed), pitch: Number(caps.pitch), emotion: Number(caps.emotion),
    instructions: Number(caps.instructions), fixed: fixed.length, unsupported: unsupported.length,
    adjusted: Number(changed),
  }
  return {params, changed, inRange, fixed, unsupported, metrics}
}
