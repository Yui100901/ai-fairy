import { interactionFor } from '../../appearance/interactions'
import type { ActionId, TimedChoice } from '../../appearance/actionProtocol'
import { hotspotAt, type Hotspot } from '../../appearance/hotspots'
import { hitThreshold } from '../../appearance/frame'
import { receiptAt } from '../../runtime/single'
import { touchMemory } from '../../pet/touchMood'
import { suspension } from '../../pet/lift'
import { napStage, nextNap } from '../../pet/nap'
import { rehearse } from '../../play/tossSimulation'
import { issue, slots, type Artwork } from './kit'
import { layout } from './sequence'

export const gestures = { slow: '慢点与安抚', rapid: '连续逗弄', shake: '提起、急晃与久提',
  gentle: '轻放', heavy: '重落', grab: '空中重抓', offer: '递物与超时', wake: '打盹与轻唤' }
export type Gesture = keyof typeof gestures
export interface Step { ms: number; stage: string; note: string; expires?: number }

const question = 500, offer = 800, timeout = 3500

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
    add(0, 'idle', '递出', timeout)
    add(question, 'idle', '等待接收时段 · 按钮可用', timeout)
    add(offer, 'idle', '接收时段 · 按钮可用', timeout)
    add(timeout - 1, 'idle', '接收时段末尾 · 按钮可用', timeout)
    add(timeout, 'idle', '超时，走默认分支', timeout)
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
  const row = slots.find(s => s.id === stage || s.key === stage)
  const id = row?.id ?? 'core:idle'
  const alternatives = [...new Set([id, row?.base, row?.fallback, 'core:idle'])]
  const reason = row && art[id] ? issue(row, art[id]) : undefined
  for (const key of alternatives) {
    const target = slots.find(s => s.id === key)
    if (key && target && art[key] && !issue(target, art[key])) return {
      id, key, item: art[key], mode: target.mode, name: row?.name ?? '待机',
      reason: key === id ? '专用姿势' : (reason ?? '未提供专图') + '，使用替代',
    }
  }
  return { id, key: '无图片', name: row?.name ?? '待机', reason: reason ?? '请先导入有效待机图' }
}

// Only actual event boundaries can change the gesture. For a repeated
// motion sample or an open receipt, keep the current animation clock.
export function gestureFrames(id: Gesture, art: Artwork, prop?: Hotspot) {
  const events = trace(id)
  let start = 0, previous = ''
  return events.flatMap((event, step) => {
    const receiving = id === 'offer' && event.ms >= offer && event.ms < timeout
    const pose = resolveStep(art, receiving && prop ? prop.action : event.stage)
    const end = events[step + 1]?.ms ?? event.ms + 1
    if (pose.id !== previous || id === 'rapid' || id === 'slow' || receiving && event.ms === offer) start = event.ms
    previous = pose.id
    const { item } = pose
    const sheet = item && layout(item)
    const first = sheet?.first ?? 0, last = sheet?.last ?? 0
    const count = last - first + 1, fps = item?.grid?.fps ?? 1
    const times = [event.ms]
    const index = (ms: number) => Math.floor((ms - start) * fps / 1000 + 1e-8)
    const loop = pose.mode === 'loop'
    if (count > 1) for (let i = index(event.ms) + 1; loop || i < count; i++) {
      const ms = start + Math.ceil(i * 1000 / fps)
      if (ms >= end) break
      times.push(ms)
    }
    return times.map(ms => {
      const frame = first + (loop ? index(ms) % count : Math.min(index(ms), count - 1))
      return { ...event, ...pose, step, ms, frame, original: sheet?.frames?.[frame] ?? frame,
        first, last, receiving }
    })
  })
}

// A timed choice alone is not a hit. The current painted pose must have a
// non-transparent pixel that the selected zone wins against all overlaps.
export function canReceive(current: ReturnType<typeof gestureFrames>[number], zone: Hotspot, pixels: ImageData) {
  const { id, key, item, ms, frame, receiving } = current
  if (!receiving || !item || id !== key || !zone.accepts.includes('prop') || zone.action !== key ||
    (zone.firstFrame !== undefined && (frame < zone.firstFrame || frame > zone.lastFrame!))) return false
  const choice: TimedChoice = {
    version: 1, question: '收下吗？', slot: 0, options: [{ id: 'yes', label: '接住', target: 'done' }],
    atMs: question, durationMs: timeout - question,
    receive: { action: zone.action as ActionId, hotspot: zone.id, option: 'yes', atMs: offer, durationMs: timeout - offer },
  }
  if (!receiptAt(choice, ms, id as ActionId)) return false
  const { width, height, data } = pixels
  for (let y = Math.floor(zone.y * height); y < (zone.y + zone.height) * height; y++) {
    for (let x = Math.floor(zone.x * width); x < (zone.x + zone.width) * width; x++) {
      if (data[(y * width + x) * 4 + 3]! >= hitThreshold &&
        hotspotAt(item.hotspots ?? [], (x + .5) / width, (y + .5) / height, key, frame) === zone) return true
    }
  }
  return false
}
