import { actionNames } from '../appearance/actions'
import { validReference } from '../runtime/single'
import type { Settings } from '../social/model'

export const schedules = { once: '一次', daily: '每天', weekly: '指定星期', yearly: '每年', delay: '倒计时', rest: '周期休息', birthday: '生日', holiday: '节日', bond: '伙伴周年' }
export const ornaments = { none: '无装扮', crown: '👑', bow: '🎀', flower: '🌸' }
export type Ornament = keyof typeof ornaments
export interface Rest {
  days: number[]
  start: string
  end: string
  voice: boolean
  bubble: boolean
}
export function breakDefaults(): Pick<Plan, 'kind' | 'minutes' | 'rest'> {
  return { kind: 'rest', minutes: 45, rest: { days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', bubble: true, voice: false } }
}
export interface Plan {
  rest?: Rest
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
  delivered?: boolean
  nextAt?: number
  waiting?: boolean
}
export interface Diary {
  revision: number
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
const time = (s: string) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s)
function validRest({ kind, rest, minutes, program }: Plan, solo?: string) {
  if (kind !== 'rest') return rest === undefined
  const minute = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3))
  return !!rest && !program && typeof rest.bubble === 'boolean' && typeof rest.voice === 'boolean' &&
    (!solo || !rest.voice) && time(rest.start) && time(rest.end) && minute(rest.end) - minute(rest.start) > minutes &&
    Array.isArray(rest.days) && integer(rest.days.length, 1, 7) &&
    rest.days.every((d, i) => integer(d, 0, 6) && (!i || d > rest.days[i - 1]!))
}
export function valid(p: Plan, solo?: string) {
  return !!p && typeof p.id === 'string' && !!p.id && typeof p.enabled === 'boolean' && typeof p.digest === 'boolean' &&
    typeof p.target === 'string' && !!p.target && typeof p.partner === 'string' && typeof p.event === 'string' &&
    (p.kind !== 'bond' ? !p.partner && !p.event : !!p.partner && p.partner !== p.target && !!p.event) &&
    (!solo || (p.target === solo && !p.partner)) && typeof p.kind === 'string' && Object.hasOwn(schedules, p.kind) &&
    typeof p.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(p.date) && dateOf(new Date(p.date + 'T12:00')) === p.date &&
    time(p.time) && validRest(p, solo) &&
    integer(p.weekday, 0, 6) && integer(p.minutes, 1, 525600) && integer(p.window, 1, 120) &&
    integer(p.since, 0, 8e15) && (p.through === undefined || typeof p.through === 'string') &&
    (p.delivered === undefined || typeof p.delivered === 'boolean') &&
    typeof p.message === 'string' && p.message.trim().length > 0 && p.message.length <= 160 &&
    (p.program === undefined || typeof p.program === 'boolean') &&
    (!p.program || (!solo && typeof p.action === 'string' && validReference(p.action))) &&
    typeof p.action === 'string' && (Object.hasOwn(actionNames, p.action) || (!solo && validReference(p.action))) &&
    typeof p.ornament === 'string' && p.ornament.length <= 32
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
