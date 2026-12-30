import type { ActionId, CompositeAction } from '../appearance/actionProtocol'
import { type CatalogItem, type CatalogSnapshot, type SourceKind } from '../appearance/catalog'
import { shortcutCatalog, type Shortcut } from '../pet/shortcutCatalog'
import type { Profile } from '../profiles/model'
import { storyCatalog } from './duets'
import type { Support } from './inspectDemo'
import { starMail } from './score'

export type Controller = { kind: 'toy'; id: Shortcut }
  | { kind: 'sling' | 'pass' | 'clap' | 'comfort' | 'gather' | 'work' | 'quota' | 'toss' | 'relay' }
  | { kind: 'duet'; story?: number }
export const kinds = { atom: '原子动作', composite: '组合剧目', controller: '互动玩法' }
export const sources = { builtin: '内置', pack: '角色包', library: '动作库', studio: '工作台' }
export interface DemoEntry {
  key: string; label: string; tags: string[]; slots: number; max: number
  kind: keyof typeof kinds; source: SourceKind; controller?: Controller
  item?: CatalogItem; mail?: CompositeAction
}

// Only local code registers controllers. A pack containing the same ID or
// display name can never acquire a gesture, a host channel or a work sender.
function host(id: string, label: string, slots: number, max: number, controller: Controller, tags: string[]): DemoEntry {
  return { key: 'host/' + id, label, slots, max, controller, tags, kind: 'controller', source: 'builtin' }
}
export const registered = [
  ...shortcutCatalog.map(row => host(row.id, row.name, row.slots, 3, { kind: 'toy', id: row.key }, ['基础', '快捷'])),
  host('quota', '模拟低额', 1, 3, { kind: 'quota' }, ['额度', '提醒', '恢复']),
  host('relay', '伙伴接救', 2, 2, { kind: 'relay' }, ['抛掷', '救援', '接住', '反抛', '躲避']),
  host('toss', '重力试抛', 1, 1, { kind: 'toss' }, ['拖动', '重力', '弹跳', '滑翔']),
  host('sling', '抛纸团', 1, 1, { kind: 'sling' }, ['投掷', '小游戏']),
  host('pass', '传纸团', 2, 2, { kind: 'pass' }, ['传球', '双宠']),
  host('duet', '双宠小剧场', 2, 2, { kind: 'duet' }, ['短剧', '双宠']),
  host('clap', '击掌', 2, 2, { kind: 'clap' }, ['庆祝', '双宠']),
  host('comfort', '安慰', 2, 2, { kind: 'comfort' }, ['鼓励', '双宠']),
  host('gather', '叫大家过来', 2, 3, { kind: 'gather' }, ['聚会', '多人']),
  host('work', '工作状态模拟', 1, 3, { kind: 'work' }, ['思考', '忙碌', '等待', '完成', '失败']),
  ...storyCatalog.map((row, story) =>
    host(row.id, row.name, row.slots, row.slots, { kind: 'duet', story }, ['小剧场', '双宠', '短剧'])),
]
// Translate only old, locally registered controller IDs. A published
// library that happens to use the same text remains in its own namespace.
const aliases = new Map<string, string>()
for (const row of shortcutCatalog) aliases.set('host/toy-' + row.key, 'host/' + row.id)
for (const { id, story: [, a, b] } of storyCatalog) aliases.set('host/story-' + a + '-' + b, 'host/' + id)
export function favoriteKey(key: string) { return aliases.get(key) ?? key }

export const mail = starMail.composites.filter(c => c.entries.includes('demo')).map((c): DemoEntry => ({
  key: 'starmail/' + c.id, label: c.name, slots: c.slots, max: c.slots,
  tags: ['星邮局', ...c.tags], mail: c, source: 'builtin', kind: 'composite',
}))

export interface Filters {
  search: string; kind: string; count: string; source: string; support: string; favorite: boolean
}
export const initialFilters: Filters = { search: '', kind: '', count: '', source: '', support: '', favorite: false }
interface Query {
  entry: 'demo'
  cast: Pick<Profile, 'id' | 'packId' | 'modelSettings'>[]
  revision: number
  filters: Filters
  favorites: ReadonlySet<string>
  checked: ReadonlyMap<string, Support>
  linked: boolean
}

export function actorsNeeded(entry: DemoEntry) {
  return entry.slots === entry.max ? entry.slots + ' 只' : entry.slots + '–' + entry.max + ' 只'
}
export function fits(entry: DemoEntry, n: number) { return n >= entry.slots && n <= entry.max }
export function allowed(item: CatalogItem) {
  return item.kind !== 'rule' && item.entries.includes('demo') && item.slots >= 1 && item.slots <= 3
}
export function catalogKey(source: string, action: ActionId) { return 'published/' + source + '/' + action }

function estimate(e: DemoEntry, q: Query): Support {
  if (!fits(e, q.cast.length) || (q.linked && e.controller?.kind === 'quota')) return 'unavailable'
  if (e.item?.reason) return 'review'
  if (e.controller) return 'full'
  if (e.item?.sourceKind === 'builtin' && e.item.actionId.startsWith('core:') && q.cast.every(p => !p.packId)) return 'full'
  if (e.mail && q.cast.every(p => !p.packId)) return 'substitute'
  if (e.item?.atom && q.cast.some(p => !p.packId) && !e.item.actionId.startsWith('core:')) {
    if (!e.item.atom.fallback) return 'unavailable'
    if (e.item.atom.fallback.startsWith('core:') && q.cast.every(p => !p.packId)) return 'substitute'
  }
  return 'review'
}

// Filter the detached metadata snapshot in memory. A keystroke never opens a
// model, decodes a frame or forces a second native catalog scan.
export function demoQuery(snapshot: CatalogSnapshot, q: Query) {
  const entries = new Map([...registered, ...mail].map(e => [e.key, e]))
  if (q.revision === snapshot.revision) for (const item of snapshot.items) {
    if (!allowed(item) || !item.entries.includes(q.entry)) continue
    const key = catalogKey(item.sourceId, item.actionId)
    if (!entries.has(key)) entries.set(key, {
      key, label: item.name, tags: item.tags, slots: item.slots, max: item.kind === 'atom' && item.broadcast ? 3 : item.slots,
      item, kind: item.kind === 'atom' ? 'atom' : 'composite', source: item.sourceKind,
    })
  }
  const f = q.filters
  const needle = f.search.trim().toLocaleLowerCase()
  return [...entries.values()].flatMap(e => {
    if (f.kind && f.kind !== e.kind || f.count && !fits(e, Number(f.count)) || f.source && f.source !== e.source ||
      f.favorite && !q.favorites.has(e.key)) return []
    const haystack = [e.label, e.key, ...e.tags, e.item?.actionId, e.item?.sourceId, sources[e.source], kinds[e.kind]]
    if (needle && !haystack.join(' ').toLocaleLowerCase().includes(needle)) return []
    const support = q.checked.get(e.key) ?? estimate(e, q)
    if (f.support && f.support !== support) return []
    return [{ ...e, support }]
  })
}
