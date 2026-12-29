import { isTauri } from '@tauri-apps/api/core'
import { exactDuet, type DuetAction } from '../appearance/duetCatalog'
import type { Cut } from '../appearance/duetClock'
import type { Plan } from '../appearance/pack'
import type { Profile } from '../profiles/model'

export type Story = readonly [title: string, left: DuetAction, right: DuetAction, lead: string, reply: string]
export const stories: Story[] = [
  ['包裹到了', 'duet-give', 'duet-open', '有你的包裹！', '我来拆开看看'],
  ['快看镜头', 'duet-photo', 'duet-wave', '三、二、一…', '茄子！'],
  ['挤一把小伞', 'duet-rain', 'duet-umbrella', '下雨了！', '快到伞下来'],
  ['偷吃被发现', 'duet-snack', 'duet-startle', '就吃一小口…', '被我看见啦！'],
  ['你折，我来飞', 'duet-fold', 'duet-launch', '折好啦', '飞得真远！'],
  ['闻香而来', 'duet-grind', 'duet-smell', '刚磨的咖啡豆', '好香呀！'],
  ['搭个小影棚', 'duet-light', 'duet-photo', '灯光就位', '准备开拍！'],
  ['哈欠传过去了', 'duet-yawn', 'duet-doze', '困了吗？', '就眯一会儿…'],
  ['谁的泡泡更大', 'duet-bubbles', 'duet-bubbles', '看我的泡泡', '我也来！'],
  ['魔方竞速', 'duet-cube', 'duet-cube', '开始！', '还差一面'],
  ['桌边搭档', 'duet-violin', 'duet-beat', '跟上节奏', '咚咚，哒！'],
  ['一起吃火锅', 'duet-dinner', 'duet-dinner', '菜熟啦', '开动！'],
  ['藏着一朵花', 'duet-flower', 'duet-shy', '送给你', '谢谢…'],
  ['忙完伸个懒腰', 'duet-work', 'duet-stretch', '终于忙完了', '来休息一下'],
  ['开箱礼花', 'duet-party', 'duet-open', '惊喜！', '礼物收到啦'],
  ['提灯照路', 'duet-lantern', 'duet-doze', '我来照路', '晚安啦'],
]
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

export async function casting(pair: Pair, story: Story, signal: AbortSignal) {
  if (isTauri() && pair[0].id !== pair[1].id) {
    const plans = await pairFor(pair, story)
    if (plans) return { plans, reverse: false }
    if (!signal.aborted && story[1] !== story[2] && pair[0].packId !== pair[1].packId) {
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
