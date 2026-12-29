import { isPetId } from '../preview/model'
import type { Profile } from '../profiles/model'

export const lunches = ['海苔饭团', '蘑菇三明治', '桂花糖糕'] as const
export const minutes = [1, 5, 20]
export const places = [
  { name: '白帆岛', meal: 0, gift: '海玻璃', note: '涨潮时捡到一颗蓝色的星星。举起来看，里面藏着整个夏天。', reply: '透过它看，云朵都变成小鱼了。' },
  { name: '灯塔湾', meal: 0, gift: '小海螺', note: '在灯塔下等了半小时，终于等到浪花把回信送上岸。', reply: '听，是那晚的潮声！' },
  { name: '松果林', meal: 1, gift: '松果铃', note: '松鼠在枝头给我们带路，松针落在便当盒上，沙沙作响。', reply: '这就是那只松鼠摇过的铃！' },
  { name: '雾山谷', meal: 1, gift: '蕨叶书签', note: '沿着石阶走进雾里，不知是谁在路旁悄悄放了一束花。', reply: '刚好夹在我们迷路的那一页。' },
  { name: '蜜桃镇', meal: 2, gift: '桃子果酱', note: '果园旁的小铺亮着灯。老板让我们自己在罐子上画标签。', reply: '认出来了！这颗歪歪的桃子是我画的。' },
  { name: '星河集市', meal: 2, gift: '月牙糖', note: '走过一百盏纸灯，最后一盏下面，糖果师正在捏月亮。', reply: '那晚的月亮也只剩这么一小块。' },
]

export type Duo = [string, string]
export type Journey = { id: string; duo: Duo; lunch: number; place: number; start: number; due: number }
export type Card = Journey & { returned: number; visited: boolean }
export type Journal = { active?: Journey; cards: Card[] }
export type Order = { type: 'start'; duo: Duo; lunch: number; minutes: number } |
  { type: 'return' | 'visit'; id: string } | { type: 'refresh' | 'clear' }
type Roster = Pick<Profile, 'id' | 'enabled'>[]

export function samePair([a, b]: Duo, [x, y]: Duo) {
  return (a === x && b === y) || (a === y && b === x)
}

export function choosePlace(lunch: number, cards: Card[], draw: number) {
  const recent = cards.slice(0, 3).map(card => card.place)
  const weights = places.map((p, i) => (p.meal === lunch ? 3 : 1) * (recent.includes(i) ? 1 : 4))
  let ticket = weights.reduce((sum, w) => sum + w, 0) * draw
  for (const [i, weight] of weights.entries()) {
    ticket -= weight
    if (ticket < 0) return i
  }
  return places.length - 1
}

function validDuo(duo: unknown): duo is Duo {
  return Array.isArray(duo) && duo.length === 2 && duo.every(isPetId) && duo[0] !== duo[1]
}

function validTrip(t: Journey) {
  return t && typeof t.id === 'string' && t.id.length === 36 && validDuo(t.duo) &&
    Number.isInteger(t.lunch) && !!lunches[t.lunch] && Number.isInteger(t.place) && !!places[t.place] &&
    Number.isSafeInteger(t.start) && t.start >= 0 && Number.isSafeInteger(t.due) &&
    minutes.includes((t.due - t.start) / 60_000)
}

function parse(raw: string | null): Journal {
  if (raw === null) return { cards: [] }
  const book: Journal = JSON.parse(raw)
  if (!book || !Array.isArray(book.cards) || book.cards.length > 24 ||
      (book.active !== undefined && !validTrip(book.active)) ||
      !book.cards.every(c => validTrip(c) && typeof c.visited === 'boolean' && Number.isSafeInteger(c.returned)) ||
      new Set(book.cards.map(c => c.id)).size !== book.cards.length ||
      book.cards.some(c => c.id === book.active?.id)) throw Error('旅行记录无法读取')
  return book
}

const key = 'ai-fairy:journeys:v1'

// The single workbench is the only writer. Read the latest committed version
// and replace the entire journal once, synchronously, before showing a reward.
export function updateJournal(storage: Storage, roster: Roster, command: Order,
  now = Date.now(), random = Math.random): { book: Journal; visit?: Card; error?: string } {
  if (command.type === 'clear') {
    storage.removeItem(key)
    return { book: { cards: [] } }
  }
  const raw = storage.getItem(key)
  const book = parse(raw)
  const known = new Set(roster.map(p => p.id))
  const valid = (trip: Journey) => trip.duo.every(id => known.has(id))
  const enabled = (duo: Duo) => duo.every(id => roster.some(p => p.enabled && p.id === id))
  book.cards = book.cards.filter(valid)
  if (book.active && !valid(book.active)) delete book.active
  const active = book.active
  if (active && (now >= active.due || (command.type === 'return' && command.id === active.id))) {
    book.cards.unshift({ ...active, returned: Math.max(active.start, Math.min(now, active.due)), visited: false })
    book.cards.length = Math.min(24, book.cards.length)
    delete book.active
  }
  let visit: Card | undefined
  let error: string | undefined
  if (command.type === 'start') {
    const { duo, minutes: duration, lunch } = command
    if (book.active) error = '已有一组伙伴在旅行。'
    else if (!validDuo(duo) || !enabled(duo) || !minutes.includes(duration) ||
      !Number.isInteger(lunch) || !lunches[lunch]) error = '请重新选择两只已启用的精灵、便当和时长。'
    else book.active = {
      id: crypto.randomUUID(), duo, lunch, place: choosePlace(lunch, book.cards, random()),
      start: now, due: now + duration * 60_000,
    }
  } else if (command.type === 'visit') {
    const card = book.cards.find(c => c.id === command.id && !c.visited)
    if (card && enabled(card.duo) && !book.active?.duo.some(id => card.duo.includes(id))) {
      card.visited = true
      visit = card
    }
  }
  if (!book.active && !book.cards.length) {
    if (raw !== null) storage.removeItem(key)
  } else {
    const next = JSON.stringify(book)
    if (next !== raw) storage.setItem(key, next)
  }
  return { book, error, visit }
}
