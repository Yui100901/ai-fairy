import { partById } from './parts'
import { silhouette, type Bounds, type FramePixels, type Silhouette } from './silhouette'
import type { Hotspot } from '../../appearance/hotspots'

export type Template = 'chibi' | 'human' | 'quadruped'
export interface PartCandidate extends Bounds, Pick<Hotspot, 'shape' | 'base'> {
  partId: string
  confidence: 'likely' | 'review'
  reason: string
}
export interface Recognition {
  candidates: PartCandidate[]
  warnings: string[]
  missing: string[]
}

// Look for a sustained constriction between the face and the shoulders.
// A neck is optional, so a plain outline yields a reviewable template split.
function neckline({ widths }: Silhouette, chibi: boolean) {
  const [min, ideal, max] = chibi ? [.30, .45, .67] as const : [.10, .19, .31] as const
  const height = widths.length
  const band = Math.max(1, Math.round(height * .012))
  let best = .13, split = Math.round(height * ideal), found = false
  for (let i = Math.ceil(min * height); i < max * height; i++) {
    const above = Math.max(...widths.slice(Math.max(0, i - Math.round(height * .25)), i))
    const below = Math.max(...widths.slice(i, i + Math.round(height * .18)))
    const span = widths.slice(i - band, i + band + 1)
    const ratio = span.reduce((a, b) => a + b, 0) / span.length / Math.min(above, below)
    const score = 1 - ratio - Math.abs(i / height - ideal) * .5
    if (score > best) {
      best = score
      split = i + 1
      found = true
    }
  }
  return { split, found }
}

// A limb needs a visible gap. Merely putting a pair of rectangles on the
// sides of a single dress, ball or torso would be misleading.
function separated(s: Silhouette, from: number, to: number, outer: boolean, arm: boolean) {
  let left = s.right, right = s.box.x, top = to, bottom = from, rows = 0
  const centre = s.span(.5)
  for (let y = from; y < to; y++) {
    const step = outer ? -1 : 1
    let x = outer ? s.right - 1 : s.box.x
    const within = () => outer ? x >= centre : x < centre
    while (within() && !s.ink(x, y)) x += step
    const start = x
    while (within() && s.ink(x, y)) x += step
    const width = Math.abs(start - x)
    if (width < 2 || width > s.box.width * (arm ? .3 : .45)) continue
    const hasGap = within()
    while (within() && !s.ink(x, y)) x += step
    // For a forelimb, the torso should still be visible on this side.
    // For a leg, the space between feet should extend to the centre.
    if (!hasGap || within() !== arm) continue
    left = Math.min(left, outer ? start + 1 - width : start)
    right = Math.max(right, outer ? start + 1 : start + width)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y + 1)
    rows++
  }
  if (rows < Math.max(3, (to - from) * .16) || bottom - top < (to - from) * .2) return
  return { left, right, top, bottom }
}

const humanoid = ['head', 'body', 'arm-left', 'arm-right', 'hand-left', 'hand-right',
  'leg-left', 'leg-right', 'foot-left', 'foot-right']

// The image is the displayed frame, already mirrored if applicable.
// The flag tells us which anatomical side a visible limb belongs to.
export function recognizeParts(image: FramePixels, template: Template, mirrored = false): Recognition {
  const s = silhouette(image)
  const animal = template === 'quadruped'
  const side = mirrored ? 'right' : 'left'
  const expected = animal ? ['head', 'body', 'arm-' + side, 'hand-' + side, 'leg-' + side, 'foot-' + side] : humanoid
  if ('warning' in s) return { candidates: [], warnings: [s.warning], missing: expected }
  const candidates: PartCandidate[] = [], warnings: string[] = []
  const { box, right, bottom, span, level, normalized } = s
  const add = (id: string, area: Bounds | undefined, likely: boolean, reason: string) => {
    if (!area) return
    const { base } = partById(id)!
    candidates.push({ ...area, partId: id, base, shape: id === 'head' ? 'ellipse' : 'rect',
      confidence: likely ? 'likely' : 'review', reason })
  }

  if (animal) {
    // Side view. The far paws are occluded, so only propose the near pair.
    const front = mirrored ? span(.65) : box.x
    const back = mirrored ? right : span(.35)
    add('head', normalized(front, box.y, back, level(.58)), false, '按头部朝向估算，需检查耳尖和口鼻')
    add('body', normalized(span(mirrored ? .13 : .35), level(.18), span(mirrored ? .65 : .87), level(.68)),
      false, '按四足侧身比例估算，需确认腹线')
    warnings.push('只估计靠近画面的前后肢。腿重叠、尾巴或道具请手动标定。')
  } else {
    const { split, found } = neckline(s, template === 'chibi')
    const neck = box.y + split
    const symmetrical = s.symmetry >= .78
    const plausible = box.width / box.height < (template === 'chibi' ? 1.25 : .9)
    if (!symmetrical) warnings.push('主体左右差异较大，可能是侧身、遮挡或道具。')
    if (!plausible) warnings.push('轮廓偏宽，请检查模板和姿势。')
    if (!found) warnings.push('头肩边界不明显，已按模板估算。')
    const reliable = found && symmetrical && plausible
    add('head', normalized(box.x, box.y, right, neck), reliable, found ? '根据头肩收窄处划分' : '按身高比例估算')
    const hips = neck + Math.round((bottom - neck) * .5)
    add('body', normalized(span(.26), neck, span(.74), hips), reliable, '取头部下方、两臂之间的中段')
    for (const rightSide of [false, true]) {
      const arm = separated(s, neck, hips + Math.round((bottom - hips) * .2), rightSide, true)
      if (!arm) continue
      const side = rightSide !== mirrored ? 'left' : 'right'
      const wrist = arm.bottom - Math.max(2, Math.round((arm.bottom - arm.top) * .31))
      add('arm-' + side, normalized(arm.left, arm.top, arm.right, wrist), false, '手臂与躯干间有空隙，请检查衣袖')
      add('hand-' + side, normalized(arm.left, wrist, arm.right, arm.bottom), false, '按分离轮廓的末端估算手掌')
    }
  }

  const start = animal ? level(.67) : level(template === 'chibi' ? .75 : .61)
  for (const rightSide of [false, true]) {
    const leg = separated(s, start, bottom, rightSide, false)
    if (!leg || leg.bottom < level(.88)) continue
    const near = rightSide !== mirrored
    const front = animal && !near
    const suffix = '-' + (animal ? side : near ? 'left' : 'right')
    const ankle = leg.bottom - Math.max(2, Math.round((leg.bottom - leg.top) * .27))
    add((front ? 'arm' : 'leg') + suffix, normalized(leg.left, leg.top, leg.right, ankle),
      false, animal ? (front ? '侧面前肢' : '侧面后肢') : '下方有分离轮廓，请检查裤脚或裙摆')
    add((front ? 'hand' : 'foot') + suffix, normalized(leg.left, ankle, leg.right, leg.bottom),
      false, animal ? (front ? '近侧前爪' : '近侧后爪') : '按分离轮廓的底端估算脚部')
  }
  const missing = expected.filter(id => !candidates.some(c => c.partId === id))
  return { candidates, warnings, missing }
}
