import { isTauri } from '@tauri-apps/api/core'
import registry from './stories.json'
import { exactDuet, isDuet, type DuetAction } from '../appearance/duetCatalog'
import type { Cut } from '../appearance/duetClock'
import { stripRange } from '../appearance/atomic'
import { displayOrder } from '../appearance/model3d'
import { handoff } from './handoff'
import { stagePlan } from './stagePlan'
import type { Score } from './score'
import type { Candidate, Plan } from '../appearance/pack'
import type { Profile } from '../profiles/model'

export type Story = readonly [title: string, left: DuetAction, right: DuetAction, lead: string, reply: string]
const ids = new Set<string>()
export const storyCatalog = registry.map(({ id, name, left, right, lead, reply, slots }) => {
  const a = left.replace('duet:', 'duet-'), b = right.replace('duet:', 'duet-')
  if (!isDuet(a) || !isDuet(b) || id !== 'story:' + a.slice(5) + '-' + b.slice(5) ||
    slots !== 2 || ids.has(id) || !name.trim() || !lead.trim() || !reply.trim()) {
    throw new Error('无效的内置双宠剧目 ' + id)
  }
  ids.add(id)
  const story: Story = [name, a, b, lead, reply]
  return { id, name, slots, story }
})
export const stories = storyCatalog.map(row => row.story)
export type Pair = [Profile, Profile]
export type Plans = [Plan, Plan]

export function animatedStrip(asset: Candidate) {
  return asset.kind === 'strip' && stripRange(asset).last > (asset.cut?.firstFrame ?? 0)
}

interface Production { plans?: Plans; calibration?: Score }

async function pairFor([left, right]: Pair, story: Story): Promise<Production | undefined> {
  if (!left.packId || !right.packId) return
  const [a, b] = await Promise.all([
    exactDuet(left.packId, story[1], left.modelSettings ?? undefined, left.id),
    exactDuet(right.packId, story[2], right.modelSettings ?? undefined, right.id),
  ])
  if (!a || !b || a.catalogRevision != null && b.catalogRevision != null && a.catalogRevision !== b.catalogRevision) return
  const pair: Production = {}
  // Keep the original sheet-based play and its editable timing. The optional
  // contact rehearsal also accepts validated mixed 2D and 3D casts.
  if (story[1] === 'duet-give' && story[2] === 'duet-open') {
    const score = handoff(a, b)
    try {
      stagePlan(score, [left, right])
      pair.calibration = score
    } catch { /* An unmarked sheet can still play the legacy production. */ }
  }
  if (displayOrder(a, left.packId, left.modelSettings ?? undefined)[0] === '2d' &&
    displayOrder(b, right.packId, right.modelSettings ?? undefined)[0] === '2d' &&
    a.candidates.some(animatedStrip) && b.candidates.some(animatedStrip)) pair.plans = [a, b]
  return pair.plans || pair.calibration ? pair : undefined
}

export async function casting(pair: Pair, story: Story, signal: AbortSignal, ordered = false): Promise<Production & { reverse: boolean }> {
  if (isTauri() && pair[0].id !== pair[1].id) {
    const direct = await pairFor(pair, story)
    if (direct) return { ...direct, reverse: false }
    if (!ordered && !signal.aborted && story[1] !== story[2]) {
      const swapped = await pairFor([pair[1], pair[0]], story)
      if (swapped) return { ...swapped, reverse: true }
    }
  }
  return { reverse: false }
}

export interface Take extends Cut { mirror: boolean; x: number; y: number }

export function standardTake(frames: number, side: number): Take {
  return {
    first: 0, key: Math.floor((frames - 1) / 2), last: frames - 1,
    mirror: false, x: side ? 10 : 90, y: 54,
  }
}

// All frame numbers are absolute on the shared sheet. The pivot may be
// calibrated independently, but the stage can never escape the authored cut.
export function sheetTake(asset: Candidate, side: number, action: string): Take {
  const { first, last, start, end } = stripRange(asset)
  const id = action === 'duet:give' ? 'release' : action === 'duet:open' ? 'catch' : undefined
  const marker = asset.cut?.markers.find(m => m.id === id && m.atMs >= start && m.atMs < end)
  const key = marker ? Math.floor(marker.atMs * asset.fps / 1000 + 1e-8) : Math.floor((first + last) / 2)
  return { ...standardTake(asset.frameCount, side), first, key, last }
}

// The calibrated point belongs to the unmirrored square canvas. Place
// either hand at the shared mark, reflecting the horizontal offset once.
export function placement(take: Take) {
  return { transform: 'translate(-' + (take.mirror ? 100 - take.x : take.x) + '%, -' + take.y + '%)' }
}
