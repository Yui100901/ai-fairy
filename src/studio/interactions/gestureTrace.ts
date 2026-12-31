import { interactionFor } from '../../appearance/interactions'
import { receiptAt } from '../../runtime/single'
import { touchMemory } from '../../pet/touchMood'
import { suspension } from '../../pet/lift'
import { napStage, nextNap } from '../../pet/nap'
import { rehearse } from '../../play/tossSimulation'
import { issue, slots, type Artwork } from './kit'

export const gestures = { slow: '慢点与安抚', rapid: '连续逗弄', shake: '提起、急晃与久提',
  gentle: '轻放', heavy: '重落', grab: '空中重抓', offer: '递物与超时', wake: '打盹与轻唤' }
export type Gesture = keyof typeof gestures
export interface Step { ms: number; stage: string; note: string; expires?: number }

export function trace(id: Gesture): Step[] {
  const log: Step[] = []
  function add(ms: number, stage: string, note: string, expires?: number) {
    log.push({ ms, stage, note, expires })
  }
  if (id === 'slow' || id === 'rapid') {
    const memory = touchMemory(() => .25)
    let ms = 0
    for (let i = 1; i <= (id === 'slow' ? 6 : 14); i++) {
      ms += id === 'rapid' ? 125 : i === 6 ? 18000 : 800
      const { mood, count, expires, quick } = memory.feed(ms, 'poke')!
      add(ms, mood ?? 'idle', '已确认 ' + count + ' 次 · 连续 ' + quick + ' 次', expires)
    }
    for (let i = 1; i <= 2; i++) {
      ms += 700
      const current = memory.feed(ms, 'comfort')!
      add(ms, current.mood!, '安抚 ' + i, current.expires)
    }
    add(ms + 800, 'idle', '情绪结束')
  } else if (id === 'offer') {
    const choice = { version: 1 as const, question: '收下吗？', slot: 0, options: [{ id: 'yes', label: '接住', target: 'done' }],
      atMs: 500, durationMs: 3000, receive: { action: 'core:idle' as const, hotspot: 'star', option: 'yes', atMs: 800, durationMs: 2700 } }
    for (const ms of [0, 500, 800, 3499, 3500]) {
      const open = receiptAt(choice, ms, 'core:idle')
      add(ms, 'idle', open ? '可签收 star · 按钮可用' : ms === 3500 ? '超时，走默认分支' : ms < 500 ? '递出' : '等待接收时段', 3500)
    }
  } else if (id === 'wake') {
    const enter = napStage('sleep-enter', 0).nap
    add(0, enter.stage, '开始入睡', enter.due)
    add(enter.due, nextNap(enter.stage, enter.due)!.nap.stage, '等待轻唤')
    const at = enter.due + 1500
    const call = napStage('sleep-call', at).nap
    const rise = nextNap(call.stage, call.due)!.nap
    add(at, call.stage, '轻唤，忽略重复输入', call.due)
    add(call.due, rise.stage, '起身', rise.due)
    add(rise.due, 'idle', '回到待机')
  } else {
    const sample = suspension(0)
    for (const [ms, dx] of (id === 'shake' ? [[0, 0],[200, 0],[300, 20],[390, -35],[450, 32],[920, 0],[3100, 0]] : [[0, 0],[260, 14]]) as [number, number][]) {
      const hold = sample(ms, dx)
      add(ms, hold.phase, '抓点固定 · 倾角 ' + hold.tilt + '°')
    }
    const start = log.at(-1)!.ms + 150
    add(start, 'release', '确认松手')
    let last
    const frames = rehearse('normal', id === 'gentle' ? 0 : 1100, id === 'gentle' ? 20 : 420)
    for (const [index, frame] of frames.entries()) {
      if (!frame.phase || last === frame.phase) continue
      const at = start + 10 * index
      if (id === 'grab' && frame.phase === 'falling') {
        add(at, 'lift', '重抓，撤销前一轮落地')
        add(at + 200, 'idle', '结束试演')
        return log
      }
      add(at, frame.phase, frame.phase.startsWith('land-') ? '模拟单次落地回执' : '模拟轨迹')
      last = frame.phase
    }
    const final = log.at(-1)!
    if (last === 'land-hard') add(final.ms + interactionFor(last)!.durationMs, 'dizzy', '回弹结束')
    add(final.ms + 900, 'idle', '站稳复位')
  }
  return log
}

export function resolveStep(art: Artwork, stage: string) {
  const row = interactionFor(stage)
  const id = row?.id ?? 'core:idle'
  const alternatives = [...new Set([id, row?.fallback, 'core:idle'])]
  for (const key of alternatives) {
    const target = slots.find(s => s.id === key)
    if (key && target && art[key] && !issue(target, art[key])) return { key, item: art[key], reason: key === id ? '专用姿势' : '未提供有效专图，使用替代' }
  }
  return { key: '无图片', reason: '请先导入有效待机图' }
}
