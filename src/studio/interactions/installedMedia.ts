import { ACTION_ID, LEGACY_ACTION_ALIASES } from '../../appearance/actionProtocol'
import { stripRange } from '../../appearance/atomic'
import { builtinLibrary } from '../../appearance/builtinLibrary'
import { isDuet, duetName } from '../../appearance/duetCatalog'
import { resolveAction, type Candidate, type Plan } from '../../appearance/pack'
import { readPng } from '../../appearance/png'
import { readStrip } from '../../appearance/strips'
import type { Hotspot } from '../../appearance/hotspots'
import type { CatalogItem } from '../../appearance/catalog'
import type { Pack } from '../../wardrobe/Preview'

export interface InstalledAction { id: string; name: string; sourceId: string }
export interface InstalledMedia {
  packId: string
  action: string
  plan: Plan
  first: number
  last: number
  frameScoped: boolean
}

export const builtins: InstalledAction[] = builtinLibrary.atoms.map(({ id, name }) => ({ id, name, sourceId: 'builtin' }))
const dictionary = new Map(builtins.map(item => [item.id, item]))
function canonical(raw: string) {
  if (Object.hasOwn(LEGACY_ACTION_ALIASES, raw)) return LEGACY_ACTION_ALIASES[raw]!
  return isDuet(raw) ? raw.replace('-', ':') : raw
}

export function installedActions(pack: Pack, zones: readonly Hotspot[], catalog: readonly CatalogItem[]) {
  const actions = new Map<string, InstalledAction>()
  function include(raw: string) {
    const id = canonical(raw)
    if (!ACTION_ID.test(id)) return
    const registered = dictionary.get(id)
    actions.set(id, registered ?? { id, name: isDuet(raw) ? duetName(raw) : id, sourceId: pack.packId })
  }
  for (const action of pack.actions) include(action)
  if (!actions.size && pack.kinds.some(kind => kind === 'still' || kind === 'strip')) include('idle')
  for (const zone of [...(pack.hotspots ?? []), ...zones]) if (!actions.has(zone.action)) include(zone.action)
  for (const item of catalog) {
    if (item.kind !== 'atom' || item.reason || item.packId !== pack.packId || item.sourceId !== pack.packId ||
      !ACTION_ID.test(item.actionId)) continue
    actions.set(item.actionId, { id: item.actionId, name: item.name, sourceId: item.sourceId })
  }
  return [...actions.values()].sort((a, b) => Number(b.id === 'core:idle') - Number(a.id === 'core:idle'))
}

// Hotspots refer to an action, not to a specific random candidate. A frame
// range must therefore be valid for every authorized cut of the action.
export async function resolveMedia(packId: string, action: Pick<InstalledAction, 'id' | 'sourceId'>): Promise<InstalledMedia> {
  const { id, sourceId } = action
  if (sourceId !== packId && sourceId !== 'builtin') throw Error('只能标定当前角色包的作者原画。')
  // Some old duet slots predate the atomic library and only accept their
  // original flat slot name. Never retry an explicit skip as a legacy request.
  const legacy = id.replace(':', '-')
  const raw = isDuet(legacy) && !dictionary.has(id)
  // A wearer override may resolve to the very same action id but draw
  // another asset. Only ask for the immutable author surface, even for
  // discovery and copy targets. The wearer's id is a UI lifetime key only.
  const plan = await resolveAction(packId, raw ? legacy : id, raw ? undefined : { sourceId })
  if (canonical(plan.resolvedAction) !== id || plan.reason || plan.requestedAction && canonical(plan.requestedAction) !== id)
    throw Error('当前动作使用替代画面，请选择有专属素材的姿势。')
  if (!plan.candidates.length || plan.candidates.some(item => item.kind !== 'still' && item.kind !== 'strip'))
    throw Error('局部热区仅适用于全部候选都是静图或精灵图的姿势。')
  let first = 0, last = 4095, frameScoped = false
  for (const item of plan.candidates) {
    if (!Number.isInteger(item.assetId) || item.assetId < 0 || !Number.isInteger(item.frameCount) || item.frameCount < 1)
      throw Error('素材编号或帧数无效。')
    if (item.kind === 'still') { last = 0; continue }
    if (!Number.isInteger(item.perStrip) || item.perStrip < 1 || item.perStrip > 6)
      throw Error('精灵图分片无效。')
    const range = stripRange(item)
    first = Math.max(first, range.first)
    last = Math.min(last, range.last)
    frameScoped = true
  }
  if (first > last) throw Error('候选帧段没有共同播放帧，请先调整动作映射。')
  return { packId, action: id, plan, first, last, frameScoped }
}

export interface Cells { bitmap: ImageBitmap; frames: number; first: number }

export async function loadCells(media: InstalledMedia, asset: Candidate, index: number, current: () => boolean) {
  const revision = media.plan.catalogRevision
  if (asset.kind === 'strip') {
    const cells = await readStrip(media.packId, asset, index, current, revision)
    if (cells) return { ...cells, first: index * asset.perStrip }
  } else if (asset.kind === 'still') {
    const bitmap = await readPng(media.packId, asset.assetId, revision, current)
    if (bitmap) return { bitmap, frames: 1, first: 0 }
  }
  throw Error('无法读取原画，素材可能已更新。')
}

// The kit's DOM draws labels above the canvas. Copy only raw cells, keeping
// the original aspect ratio, transparent margins and absolute frame index.
export function paintCell(canvas: HTMLCanvasElement, cells: Cells, frame: number) {
  const { bitmap, frames, first } = cells
  const width = bitmap.width / frames
  if (!Number.isInteger(width) || width <= 0 || !bitmap.height || frame < first || frame >= first + frames)
    throw Error('原画尺寸或帧编号无效。')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('当前环境无法绘制原画。')
  canvas.width = width
  canvas.height = bitmap.height
  ctx.drawImage(bitmap, (frame - first) * width, 0, width, bitmap.height, 0, 0, width, bitmap.height)
  return canvas
}

export async function captureCell(media: InstalledMedia, asset: Candidate, cells: Cells, frame: number, current: () => boolean) {
  if (!current() || frame < media.first || frame > media.last) throw Error('标注画面已失效。')
  const canvas = document.createElement('canvas')
  if (frame >= cells.first && frame < cells.first + cells.frames) return paintCell(canvas, cells, frame)
  const extra = await loadCells(media, asset, Math.floor(frame / asset.perStrip), current)
  try {
    if (!current()) throw Error('标注画面已失效。')
    return paintCell(canvas, extra, frame)
  } finally { extra.bitmap.close() }
}
