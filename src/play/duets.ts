import { isTauri } from '@tauri-apps/api/core'
import registry from './stories.json'
import { exactDuet, isDuet, type DuetAction } from '../appearance/duetCatalog'
import type { Cut } from '../appearance/duetClock'
import type { Plan } from '../appearance/pack'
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

async function pairFor([left, right]: Pair, story: Story): Promise<Plans | undefined> {
  if (!left.packId || !right.packId) return
  const [a, b] = await Promise.all([
    exactDuet(left.packId, story[1], left.modelSettings ?? undefined),
    exactDuet(right.packId, story[2], right.modelSettings ?? undefined),
  ])
  // Only a normalized sheet has a validated frame index. Do not pretend
  // that seeking a video, still image or model will hit the same instant.
  if (a?.candidates.some(c => c.kind === 'strip') && b?.candidates.some(c => c.kind === 'strip')) return [a, b]
}

export async function casting(pair: Pair, story: Story, signal: AbortSignal, ordered = false) {
  if (isTauri() && pair[0].id !== pair[1].id) {
    const plans = await pairFor(pair, story)
    if (plans) return { plans, reverse: false }
    if (!ordered && !signal.aborted && story[1] !== story[2] && pair[0].packId !== pair[1].packId) {
      const swapped = await pairFor([pair[1], pair[0]], story)
      if (swapped) return { plans: swapped, reverse: true }
    }
  }
  return { plans: undefined, reverse: false }
}

export interface Take extends Cut { mirror: boolean; x: number; y: number }

export function standardTake(frames: number, side: number): Take {
  return {
    first: 0, key: Math.floor((frames - 1) / 2), last: frames - 1,
    mirror: false, x: side ? 10 : 90, y: 54,
  }
}

// The calibrated point belongs to the unmirrored square canvas. Place
// either hand at the shared mark, reflecting the horizontal offset once.
export function placement(take: Take) {
  return { transform: 'translate(-' + (take.mirror ? 100 - take.x : take.x) + '%, -' + take.y + '%)' }
}
