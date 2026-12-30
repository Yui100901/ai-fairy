import { actionNames } from '../appearance/actions'
import { validReference } from '../runtime/single'
import type { Settings } from '../social/model'

export const schedules = { once: '一次', daily: '每天', weekly: '指定星期', yearly: '每年', delay: '倒计时', birthday: '生日', holiday: '节日', bond: '伙伴周年' }
export const ornaments = { none: '无装扮', crown: '👑', bow: '🎀', flower: '🌸' }
export type Ornament = keyof typeof ornaments
export interface Plan {
  id: string
  enabled: boolean
  target: string
  partner: string
  event: string
  kind: keyof typeof schedules
  date: string
  time: string
  weekday: number
  minutes: number
  window: number
  message: string
  program?: boolean
  action: string
  ornament: Ornament
  digest: boolean
  since: number
  through?: string
}
export interface Diary {
  plans: Plan[]
  missed?: { id: string; at: number }
  cooldown?: number
}
const pad = (n: number) => String(n).padStart(2, '0')
export const dateOf = (d: Date) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-')
export function fresh(target: string, now: number): Plan {
  return { id: '', enabled: true, target, partner: '', event: '', kind: 'once', date: dateOf(new Date(now)),
    time: '09:00', weekday: 1, minutes: 10, window: 5, message: '', action: 'happy', ornament: 'none', digest: true, since: now }
}
const integer = (n: number, lo: number, hi: number) => Number.isSafeInteger(n) && n >= lo && n <= hi
export function valid(p: Plan, solo?: string) {
  return !!p && typeof p.id === 'string' && !!p.id && typeof p.enabled === 'boolean' && typeof p.digest === 'boolean' &&
    typeof p.target === 'string' && !!p.target && typeof p.partner === 'string' && typeof p.event === 'string' &&
    (p.kind !== 'bond' ? !p.partner && !p.event : !!p.partner && p.partner !== p.target && !!p.event) &&
    (!solo || (p.target === solo && !p.partner)) && typeof p.kind === 'string' && Object.hasOwn(schedules, p.kind) &&
    typeof p.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(p.date) && dateOf(new Date(p.date + 'T12:00')) === p.date &&
    typeof p.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(p.time) &&
    integer(p.weekday, 0, 6) && integer(p.minutes, 1, 525600) && integer(p.window, 1, 120) &&
    integer(p.since, 0, 8e15) && (p.through === undefined || typeof p.through === 'string') &&
    typeof p.message === 'string' && p.message.trim().length > 0 && p.message.length <= 160 &&
    (p.program === undefined || typeof p.program === 'boolean') &&
    (!p.program || (!solo && typeof p.action === 'string' && validReference(p.action))) &&
    typeof p.action === 'string' && (Object.hasOwn(actionNames, p.action) || (!solo && validReference(p.action))) &&
    typeof p.ornament === 'string' && p.ornament.length <= 32
}
export function decode(data: string | null, solo?: string): Diary {
  if (data === null) return { plans: [] }
  const book = JSON.parse(data) as Diary
  if (!Array.isArray(book?.plans) || book.plans.length > 64 || !book.plans.every(p => valid(p, solo)) ||
    new Set(book.plans.map(p => p.id)).size !== book.plans.length ||
    (book.cooldown !== undefined && !integer(book.cooldown, 0, 8e15)) ||
    (book.missed !== undefined && (!integer(book.missed?.at, 0, 8e15) || typeof book.missed.id !== 'string'))) throw Error('日历格式异常')
  // Old calendars can safely lose a decoration without losing reminders.
  book.plans = book.plans.map(p => ({ ...p, ornament: Object.hasOwn(ornaments, p.ornament) ? p.ornament : 'none' }))
  return book
}

export function cards(settings: Settings | undefined, id: string) {
  if (!settings?.storage || !settings.config.memory) return []
  return settings.pairs.flatMap(pair => {
    if (pair.paused || ![pair.a, pair.b].includes(id)) return []
    const partner = pair.a === id ? pair.b : pair.a
    return (pair.cards ?? []).flatMap(({ day, event }) => {
      const date = String(day).replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
      return dateOf(new Date(date + 'T12:00')) === date ? [{ partner, event, date }] : []
    })
  })
}
export function permitted(p: Plan, settings?: Settings) {
  return p.kind !== 'bond' || cards(settings, p.target).some(c => c.partner === p.partner && c.event === p.event)
}
function wall(date: string, time: string) {
  const d = new Date(date + 'T12:00')
  if (dateOf(d) !== date) return
  // Date chooses the first offset in a fold. In a gap 02:30 may normalize
  // to 03:30. Rewind to the first valid minute, e.g. 03:00 instead.
  const minutes = Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
  d.setHours(0, minutes, 0, 0)
  while (d.getHours() * 60 + d.getMinutes() > minutes) {
    const prev = new Date(d.getTime() - 60000)
    if (dateOf(prev) !== date || prev.getHours() * 60 + prev.getMinutes() < minutes) break
    d.setTime(prev.getTime())
  }
  return d.getTime()
}
export function occurrence(p: Plan, now: number, next: boolean, settings?: Settings) {
  const accept = (at: number, stamp: string) => {
    if (at < p.since || (at > now) !== next || (p.through && stamp <= p.through)) return
    return { at, stamp, key: JSON.stringify([p.id, [p.target, p.partner].sort(), stamp]) }
  }
  if (p.kind === 'delay') {
    const at = p.since + p.minutes * 60000
    return accept(at, String(at))
  }
  const first = p.kind === 'bond' ? cards(settings, p.target).find(c => c.partner === p.partner && c.event === p.event)?.date : p.date
  if (!first) return
  const today = new Date(now)
  const day = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12)
  const daily = p.kind === 'daily' || p.kind === 'weekly'
  for (let i = 0; i <= 8; i++) {
    const offset = next ? i : -i
    const local = new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset, 12)
    if (p.kind === 'weekly' && local.getDay() !== p.weekday) continue
    const date = daily ? dateOf(local) : p.kind === 'once' ? first : String(today.getFullYear() + offset) + first.slice(4)
    if (p.kind === 'bond' && date <= first) continue
    const at = wall(date, p.time)
    const found = at === undefined ? undefined : accept(at, date + 'T' + p.time)
    if (found || p.kind === 'once') return found
  }
}

export function edit(book: Diary, id: string, value?: Plan): Diary {
  return { ...book, plans: [...book.plans.filter(p => p.id !== id), ...(value ? [value] : [])],
    missed: book.missed?.id === id ? undefined : book.missed }
}
export function due(book: Diary, now: number, settings?: Settings) {
  return book.plans.flatMap(p => {
    const found = p.enabled && occurrence(p, now, false, settings)
    return found ? [{ plan: p, ...found, expired: now >= found.at + p.window * 60000 }] : []
  }).sort((a, b) => b.at - a.at)
}
export function record(book: Diary, item: ReturnType<typeof due>[number], now: number) {
  const { plan, at, stamp, expired } = item
  return { plans: book.plans.map(p => p === plan ? { ...p, through: stamp } : p),
    cooldown: expired ? book.cooldown : now + 15000,
    missed: expired && plan.digest && at > (book.missed?.at ?? 0) ? { at, id: plan.id } : book.missed }
}
