import type { Action } from '../appearance/actions'

// Mirrors ai_fairy::social::Cue. The native coordinator owns timing, movement
// and acceptance. Neither window rerolls the action or directs its partner.
export interface Cue {
  interaction: number
  segment: number
  spotted?: boolean
  action: 'snack' | 'greet' | 'welcome' | 'watch' | 'mimic' | 'rest' | 'snuggle' | 'paper' |
    'threat' | 'retreat' | 'counter' | 'tease' | 'chase' | 'fly' | 'carry'
  role: 0 | 1
  start: number | null
  duration: number
}

type Beat = readonly [at: number, action: Action, message?: string]
type Duet = readonly [readonly Beat[], readonly Beat[]]

// Times are relative to the shared start in milliseconds. Use the current
// beat directly, so a late frame never plays a backlog of previous gestures.
const duets: Record<Cue['action'], Duet> = {
  snack: [
    [[0, 'playing', '嘘，帮我望风！'], [2100, 'happy', '分你一半！']],
    [[0, 'listening'], [550, 'listening', '我看着呢'], [2500, 'playing', '好脆！']],
  ],
  greet: [
    [[0, 'happy', '嗨！'], [850, 'listening']],
    [[0, 'listening'], [550, 'happy', '你好呀']],
  ],
  welcome: [
    [[0, 'happy', '你来啦！'], [1000, 'listening']],
    [[0, 'idle'], [550, 'happy', '好久不见']],
  ],
  watch: [
    [[0, 'idle']],
    [[0, 'listening', '我也想摸摸头']],
  ],
  mimic: [
    [[0, 'happy', '看我的！'], [400, 'playing'], [1250, 'listening']],
    [[0, 'listening'], [950, 'playing', '我也会！'], [1850, 'happy']],
  ],
  rest: [
    [[0, 'tired', '歇一会儿'], [950, 'sleep']],
    [[0, 'idle'], [850, 'tired'], [1650, 'sleep']],
  ],
  paper: [
    [[0, 'happy', '接住！'], [400, 'playing'], [1150, 'listening'], [1950, 'happy']],
    [[0, 'listening'], [1150, 'playing'], [1700, 'done', '接到啦！']],
  ],
  snuggle: [
    [[0, 'moving'], [820, 'happy', '蹭一蹭'], [1350, 'moving']],
    [[0, 'listening'], [400, 'moving'], [900, 'happy'], [1450, 'moving']],
  ],
  threat: [
    [[0, 'talking', '这是我的小窝'], [1150, 'idle']],
    [[0, 'listening'], [600, 'tired', '我就看看'], [1450, 'idle']],
  ],
  retreat: [
    [[0, 'talking', '轻点，别踩到尾巴'], [1150, 'idle']],
    [[0, 'listening'], [550, 'moving', '哎呀！'], [1450, 'idle']],
  ],
  counter: [
    [[0, 'talking', '咦？'], [550, 'moving', '那我让让'], [1450, 'idle']],
    [[0, 'listening'], [300, 'talking', '借过一下'], [1100, 'happy']],
  ],
  tease: [
    [[0, 'playing', '吓你一跳！'], [950, 'happy']],
    [[0, 'listening'], [750, 'playing', '轮到我啦！'], [1600, 'happy']],
  ],
  chase: [
    [[0, 'happy', '一起跑？'], [1150, 'moving'], [2150, 'happy']],
    [[0, 'listening'], [650, 'moving', '来追我呀'], [2400, 'happy']],
  ],
  fly: [
    [[0, 'happy', '陪你走一段'], [650, 'moving'], [3300, 'idle']],
    [[0, 'listening'], [800, 'moving', '一起走！'], [3400, 'happy']],
  ],
  // Both anchors are calibrated in the idle pose. Never switch the clips
  // between pre-alignment and release; the native route supplies the arc.
  carry: [
    [[0, 'listening', '搭个便车？'], [1300, 'idle'], [5600, 'happy', '到啦！']],
    [[0, 'listening'], [650, 'happy', '好呀'], [1300, 'idle'], [5800, 'happy', '谢谢你']],
  ],
}

export function perform(cue: Cue, now: number, reduced: boolean): { action: Action; message: string; duet?: string } | undefined {
  if (cue.start === null || !Number.isFinite(cue.duration) || cue.duration <= 0) return
  const elapsed = now - cue.start
  if (!(elapsed >= 0 && elapsed < cue.duration)) return
  const beats = duets[cue.action]?.[cue.role]
  if (!beats) return
  if (reduced) {
    const local = elapsed - cue.role * 250
    return { action: local >= 0 && local < 550 ? 'listening' : 'idle', message: '' }
  }
  if (cue.action === 'snack') {
    if (elapsed >= 2100 && cue.spotted) {
      return cue.role === 0
        ? { action: 'idle', message: '我什么都没拿！' }
        : { action: 'touched', duet: 'duet-startle', message: '有人来了！' }
    }
    if (cue.role === 0 && elapsed < 2100)
      return { action: 'playing', duet: 'duet-snack', message: '嘘，帮我望风！' }
  }
  for (let i = beats.length - 1; i >= 0; --i) {
    const [at, action, message = ''] = beats[i]!
    if (elapsed < at) continue
    if (cue.action === 'paper' && cue.segment === 1 && cue.role === 0 && i === 0) {
      return { action, message: '接着传！' }
    }
    return { action, message }
  }
}
