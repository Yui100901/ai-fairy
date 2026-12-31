import { interactions, interactionId, type Interaction } from '../../appearance/interactions'
import { layout } from './sequence'
import { validHotspots, type Hotspot, type Region } from '../../appearance/pack'
import { semanticId } from '../../appearance/hotspots'
import { freeId, type ZoneNote } from './zoneDraft'
import type { BindingCandidate } from '../../appearance/catalog'
import duet from '../../appearance/duetActions.json'
import { utf8, type Resource, type Files } from './wire'

export const groups = { edge: '屏边探头', flight: '抛掷与落地', ledge: '窗沿', hold: '提起与悬摆', mood: '连戳与安抚', nap: '打盹与晚安', duet: '双宠交接' }
export type Group = keyof typeof groups
export type Slot = Pick<Interaction, 'name' | 'mode' | 'guide' | 'anchor' | 'fps' | 'frames' | 'enter' | 'exit'> & {
  id: string; key: string; group?: Group; fallback: string; side?: 'left' | 'right'; base?: string
}
const idle: Slot = {
  id: 'core:idle', key: 'idle', name: '待机', fallback: '', mode: 'hold', frames: 1, fps: 1,
  guide: '画一张透明背景的正面全身图，双脚置于同一基线。仅使用静图', anchor: '脚底', enter: '出场', exit: '开始互动',
}
const partner = (['duet-give', 'duet-open', 'duet-wave'] as const).map((key, i): Slot => ({
  id: key.replace('-', ':'), key, group: 'duet', name: duet[key][0]!, mode: 'once', fallback: 'core:idle',
  guide: ['递出时手靠近伙伴', '接到后把物品收向胸口', '挥手后回到待机姿势'][i]!,
  enter: ['递出', '接收', '回应'][i]!, exit: '阶段结束', anchor: '手心', frames: 8, fps: 12,
}))
export const slots: Slot[] = [idle, ...interactions.flatMap((a): Slot[] => [
  a,
  ...(!a.directional ? [] : (['left', 'right'] as const).map(side => ({
    ...a, side, base: a.id, id: interactionId(a.key, side), key: a.key + '-' + side,
    name: a.name + (side === 'left' ? ' · 左' : ' · 右'),
  }))),
]), ...partner]
export const included = (selection: Group[]) => slots.filter(s => !s.group || selection.includes(s.group))

export interface Picture { file: File; width: number; height: number }
interface Point { x: number; y: number }
export interface Mark extends Point { id: string; frame: number; right?: Point }
export interface Grid { columns: number; rows: number; fps: number; first: number; last: number; sequence?: string; mark?: Mark }
export interface Art { picture: Picture; grid?: Grid; mirror?: boolean; hotspots?: Hotspot[]; zoneNotes?: ZoneNote[] }
export type Artwork = Record<string, Art | undefined>
export type Head = Omit<Region, 'id'>
export function validHead({ x, y, width, height }: Head) {
  return x >= 0 && y >= 0 && width > 0 && height > 0 && x + width <= 1 && y + height <= 1
}
export interface Credit { name: string; author: string; license: string }

export function match(file: File) {
  const key = file.name.toLowerCase().replace(/\.(png|webp)$/, '')
  return slots.find(slot => slot.key === key)
}
export function mirror(art: Art, target?: Slot, reserved: readonly string[] = []): Art {
  const { grid } = art
  const flip = <T extends Point>(p: T) => ({ ...p, x: 1 - p.x })
  const used = [...reserved]
  const hotspots = art.hotspots?.map(zone => {
    const flipped = { ...zone, x: 1 - (zone.x + zone.width), accepts: [...zone.accepts] }
    if (!target) return flipped
    const suffix = '-' + target.side
    const id = freeId(zone.id.slice(0, 64 - suffix.length) + suffix, used)
    used.push(id)
    return { ...flipped, action: target.id, id }
  })
  const zoneNotes = art.zoneNotes?.map(n => ({ ...n }))
  return { ...art, ...(hotspots && { hotspots, zoneNotes }), mirror: !art.mirror, grid: grid?.mark ?
    { ...grid, mark: { ...flip(grid.mark), right: grid.mark.right && flip(grid.mark.right) } } : grid }
}
export function issue(slot: Slot, art?: Art): string | undefined {
  if (!art) return slot === idle ? '请先提供待机图' : undefined
  const { grid: g, picture: { width, height } } = art
  const zones = (first: number, last: number) => {
    if (art.hotspots && !validHotspots(art.hotspots, id => id === slot.id ? { first, last } : undefined))
      return '请检查热区编号、范围、交互类型、优先级与播放帧段'
    if (art.zoneNotes && (art.zoneNotes.length !== (art.hotspots?.length ?? 0) ||
        art.zoneNotes.some(n => n.partId !== undefined && !semanticId.test(n.partId))))
      return '请检查部位编号与热区对应关系'
  }
  if (!g) return zones(0, 0)
  if (slot === idle) return '待机图只接受静图'
  if (![g.columns, g.rows].every(n => Number.isInteger(n) && n > 0) || width % g.columns || height % g.rows ||
    g.columns * g.rows > 4096) return '行列必须能整分图片，总格数至多 4096'
  if (!(g.fps >= 1 && g.fps <= 60)) return '帧率须在 1–60 之间'
  if (!Number.isInteger(g.first) || !Number.isInteger(g.last) || g.first < 0 || g.first > g.last ||
    g.last >= g.columns * g.rows) return '首尾帧越界或顺序错误'
  let range
  try { range = layout(art) } catch (error) { return (error as Error).message }
  const problem = zones(range.first, range.last)
  if (problem) return problem
  const m = g.mark
  if (m?.right && (m.id !== 'left-hand' || ![m.right.x, m.right.y].every(v => v >= 0 && v <= 1))) return '请检查左右手接点'
  if (m && (!/^[a-z][a-z0-9_-]{0,31}$/.test(m.id) || !Number.isInteger(m.frame) ||
    m.frame < range.first || m.frame > range.last || ![m.x, m.y].every(v => v >= 0 && v <= 1))) {
    return '接点编号须以小写字母开头，仅含小写字母、数字、_ 或 -，至多 32 位，帧号须在所选帧段内，坐标须在 0–1 之间'
  }
}
function field(value: string, name: string) {
  const text = value.trim()
  if (!text.replace(/[\s\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '') || [...text].length > 96 ||
    /[\p{Cc}]|:\/\/|^[/\\]{2}|(?:javascript|vbscript|data|file|https?):|<script/iu.test(text)) {
    throw Error('manifest.json · ' + name + ' 需要 1–96 个有效字符，不能包含链接、脚本或控制字符。')
  }
  return text
}
export const json = (value: unknown) => utf8(JSON.stringify(value, null, 2) + '\n')

// Only confirmed, enabled slots are included. Different cuts of one sheet
// share its image and geometry, yet still get separate marker tracks.
export async function pack(credit: Credit, selection: Group[], art: Artwork, rasterize: (a: Art) => Promise<Resource>, head?: Head) {
  if (head && !validHead(head)) throw Error('appearance.json · 头部热区须在画布内，宽度和高度须大于 0。')
  const manifest = {
    format: 'ai-fairy', schemaVersion: 3, name: field(credit.name, 'name'), appearance: 'appearance.json',
    ...(credit.author.trim() && { author: field(credit.author, 'author') }),
    ...(credit.license.trim() && { license: field(credit.license, 'license') }),
  }
  const hotspots = included(selection).flatMap(slot => art[slot.id]?.hotspots ?? [])
  if (!validHotspots(hotspots)) throw Error('appearance.json · 热区编号须全包唯一，最多 64 项，请检查坐标与用途。')
  const assets: Record<string, object> = {}
  const actions: Record<string, string[]> = {}
  const bindings: Record<string, BindingCandidate[]> = {}
  const zones: [string, string][] = []
  const files: Files = new Map()
  const media: { picture: Picture; spec: string; key: string }[] = []
  for (const slot of included(selection)) {
    const item = art[slot.id]
    const problem = issue(slot, item)
    if (problem) throw Error(slot.key + ' · ' + problem)
    if (!item) continue
    item.hotspots?.forEach((spot, i) => {
      const part = item.zoneNotes?.[i]?.partId
      if (part) zones.push([spot.id, part])
    })
    const { grid, picture } = item
    const sheet = layout(item)
    const g = grid && { ...grid, ...sheet }
    const spec = [grid?.columns, grid?.rows, g?.fps, !!item.mirror, sheet.frames?.join(',')].join('/')
    const asset = media.find(r => r.picture === picture && r.spec === spec)?.key ?? slot.key
    if (!assets[asset]) {
      const src = 'art/' + asset + '.png'
      files.set(src, () => rasterize(item))
      assets[asset] = g ? {
        type: 'spritesheet', src, columns: g.columns, rows: g.rows, fps: g.fps,
        frameCount: g.frameCount, frameWidth: g.width, frameHeight: g.height,
      } : { type: 'image', src }
      media.push({ picture, spec, key: asset })
    }
    if (slot === idle || slot.group === 'duet') actions[slot.key] = [asset]
    if (slot === idle) continue
    const m = g?.mark
    // A handoff's release/catch must lie strictly after the first sample,
    // even when the user picked the first frame of a cropped strip.
    const handoff = m && (m.id === 'release' || m.id === 'catch') && m.frame === g?.first
    const atMs = m && g ? Math.ceil(m.frame * 1000 / g.fps) + (handoff ? 1 : 0) : 0
    bindings[slot.id] = [{
      asset, mode: slot.mode,
      ...(g && { firstFrame: g.first, lastFrame: g.last }),
      ...(m && { markers: [
        { id: m.id, atMs, x: m.x, y: m.y },
        // Markers must be strictly ordered. One millisecond still falls
        // inside the same source frame at any supported rate (1–60 FPS).
        ...(m.right ? [{ id: 'right-hand', atMs: atMs + 1, x: m.right.x, y: m.right.y }] : []),
      ] }),
    }]
  }
  if (Object.keys(bindings).length) {
    Object.assign(manifest, { actionBindings: 'bindings.json' })
    files.set('bindings.json', json(bindings))
  }
  files.set('manifest.json', json(manifest))
  const regions = head && [{ id: 'head', x: head.x, y: head.y, width: head.width, height: head.height }]
  const interactions = zones.length ? { zones: Object.fromEntries(zones) } : undefined
  files.set('appearance.json', json({ assets, actions, regions, hotspots: hotspots.length ? hotspots : undefined, interactions }))
  return files
}
