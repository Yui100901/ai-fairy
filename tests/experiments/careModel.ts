// A standalone virtual clock. No work contents, app state, speech, or model
// handles can enter the event interface. Time is in simulated local seconds.
export const names = { white: '小白', star: '星星' }
export type Owner = keyof typeof names
export const owners = Object.keys(names) as Owner[]
export const stops = {
  hidden: '隐藏', quiet: '勿扰', fullscreen: '全屏', sleeping: '睡眠',
  recording: '录音', replying: '正在回答', working: '专注中',
}
export type Stop = keyof typeof stops
export type Event = { pet: Owner; kind: 'head' | 'finished'; copy?: true }
const lines = {
  head: { pose: '开心地挥手', options: ['收到摸摸啦！', '再靠近一点点。'] },
  finished: { pose: '伸个懒腰', options: ['一起伸个懒腰吧？', '要不要起来走走？'] },
}
export interface Policy {
  enabled: boolean
  head: boolean
  finished: boolean
  cooldown: number
  limit: number
  from: number
  until: number
}
interface Original {
  policy: Policy
  last?: number
  count: number
}
interface Checkpoint {
  now: number
  paused: boolean
  pets: Record<Owner, Original>
  next: number
  nextRest: number
}
export interface CareState extends Checkpoint {
  blocked: Stop[]
  active?: { pet: Owner; kind: Event['kind']; pose: string; line: string; end: number }
  reason: string
}

export const day = (now: number) => Math.floor(now / 86400)
export const hour = (now: number) => Math.floor(now / 3600) % 24

export function start(): CareState {
  const original = (): Original => ({
    policy: { enabled: false, head: true, finished: true, cooldown: 30, limit: 3, from: 22, until: 8 },
    count: 0,
  })
  return { now: 9 * 3600, paused: false, pets: { white: original(), star: original() }, blocked: [], next: 0, nextRest: 0, reason: '请选择要开启的精灵。' }
}

function quiet(p: Policy, now: number) {
  const h = hour(now)
  return p.from > p.until ? h >= p.from || h < p.until : h >= p.from && h < p.until
}

function stopReason(state: CareState, { pet, kind }: Event) {
  const p = state.pets[pet].policy
  if (!p.enabled || !p[kind]) return '未开启此事件'
  if (state.paused) return '已暂停'
  if (state.blocked.length) return stops[state.blocked[0]!]
  if (quiet(p, state.now)) return '安静时段'
}

function check(state: CareState, event: Event) {
  if (event.copy) return '临时副本不发起问候'
  const stop = stopReason(state, event)
  if (stop) return stop
  const { last, policy, count } = state.pets[event.pet]
  if (count >= policy.limit) return '已达今日上限'
  if (state.now < state.next) return '全局间隔中'
  if (event.kind === 'finished' && state.now < state.nextRest) return '休息提醒间隔中'
  if (last != null && state.now - last < policy.cooldown * 60) return '单只冷却中'
}

// All events in a batch are concurrent. Dropped requests are never replayed.
export function trigger(state: CareState, events: Event[], random = Math.random): CareState {
  const ready = events.filter(e => !check(state, e)).sort((a, b) =>
    Number(b.kind === 'head') - Number(a.kind === 'head')
    || (state.pets[a.pet].last ?? -1) - (state.pets[b.pet].last ?? -1)
    || owners.indexOf(a.pet) - owners.indexOf(b.pet))
  const event = ready[0]
  if (!event) {
    const primary = events.find(e => !e.copy && state.pets[e.pet].policy.enabled) ?? events[0]
    return { ...state, reason: primary ? '已略过 · ' + check(state, primary) : '无事件' }
  }
  const { pet, kind } = event
  const current = state.pets[pet]
  const { pose, options } = lines[kind]
  const line = options[Math.floor(random() * options.length)]!
  return {
    ...state, next: state.now + 60,
    nextRest: kind === 'finished' ? state.now + 600 : state.nextRest,
    active: { pet, kind, pose, line, end: state.now + 5 },
    pets: { ...state.pets, [pet]: { ...current, last: state.now, count: current.count + 1 } },
    reason: names[pet] + '触发一次' + (events.length > 1 ? '，其余事件已略过。' : '。'),
  }
}

function reconcile(state: CareState): CareState {
  if (!state.active) return state
  const stopped = stopReason(state, state.active)
  if (!stopped && state.now < state.active.end) return state
  return { ...state, active: undefined, reason: stopped ? '已停止 · ' + stopped : '表演结束。' }
}

export function advance(state: CareState, seconds: number) {
  const now = state.now + Math.max(0, seconds)
  const pets = day(now) === day(state.now) ? state.pets : {
    white: { ...state.pets.white, count: 0 }, star: { ...state.pets.star, count: 0 },
  }
  return reconcile({ ...state, now, pets })
}

export function configure(state: CareState, pet: Owner, change: Partial<Policy>) {
  const old = state.pets[pet]
  const policy = { ...old.policy, ...change }
  return reconcile({ ...state, pets: { ...state.pets, [pet]: { ...old, policy } }, reason: '已更新' + names[pet] + '的设置。' })
}

export function block(state: CareState, stop: Stop) {
  const blocked = state.blocked.includes(stop) ? state.blocked.filter(item => item !== stop) : [...state.blocked, stop]
  return reconcile({ ...state, blocked, reason: blocked.length ? '暂停打扰。' : '阻挡已解除，不补发。' })
}

export function pause(state: CareState) {
  return reconcile({ ...state, paused: !state.paused, reason: state.paused ? '已恢复，不补发。' : '已暂停。' })
}

export function disable(state: CareState) {
  return { ...configure(configure(state, 'white', { enabled: false }), 'star', { enabled: false }),
    paused: false, reason: '已全部关闭。' }
}

export function restart(state: CareState) {
  // Round-trip settings and budgets through an in-memory document. Environment
  // flags come from the simulated scene, never from a stale saved snapshot.
  const { pets, now, next, nextRest, paused } = state
  const restored: Checkpoint = JSON.parse(JSON.stringify({ pets, now, next, nextRest, paused }))
  return { ...restored, blocked: state.blocked, reason: '已模拟重启，预算与间隔保留。' } as CareState
}
