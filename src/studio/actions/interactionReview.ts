import type { ActionId, AtomicAction } from '../../appearance/actionProtocol'
import { builtinLibrary } from '../../appearance/builtinLibrary'
import { interactions, interactionFor, interactionId } from '../../appearance/interactions'
import { displayOrder, modelChoices } from '../../appearance/model3d'
import type { Plan } from '../../appearance/pack'
import type { Profile } from '../../profiles/model'
import type { MediaList } from './api'

export const modules = { edge: '边缘探头', flight: '抛掷落地', ledge: '窗沿', duo: '双宠交接' }
export type Group = keyof typeof modules
export type Side = 'left' | 'right'
export interface Target { key: string; label: string; packId?: string; pet?: Profile }
export interface Finding {
  status: '专用素材' | '复用或替代' | '仅静态' | '缺失或无效'
  detail: string
  plan?: Plan
  contact?: string
}

const duo = [
  { id: 'duet:give', guide: '向伙伴伸手递出道具，在手掌标记 release。', anchor: '递出手' },
  { id: 'duet:open', guide: '手臂靠近道具并收回，在手掌标记 catch。', anchor: '接收手' },
  { id: 'duet:wave', guide: '双方转向伙伴，挥手后回到待机。', anchor: '脚底' },
] as const

const atoms = new Map(builtinLibrary.atoms.map(atom => [atom.id, atom]))
export const rows = [
  ...interactions.flatMap(info => {
    const ids = info.directional ? [info.id, interactionId(info.key, 'left'), interactionId(info.key, 'right')] : [info.id]
    return ids.map(id => ({ id, group: info.group, anchor: info.anchor, guide: info.guide, info }))
  }),
  ...duo.map(info => ({ ...info, group: 'duo' as const, info: undefined })),
].map(row => ({ ...row, atom: atoms.get(row.id)! }))
export type Row = typeof rows[number]

export const fallback = (id: ActionId) => id.startsWith('core:') ? id :
  interactionFor(id)?.fallback ?? (id === 'duet:wave' ? 'core:happy' : 'core:idle')

function describes(name: string, atom: AtomicAction) {
  const key = name.trim().toLowerCase().replace(/\.(png|webp|webm|mp4)$/i, '').replaceAll('_', '-')
  return [atom.name, atom.id, atom.id.split(':')[1], atom.id.replace(':', '-')].includes(key)
}

// Keys and animation names are suggestions, never trusted asset paths.
// In particular do not assume a left-side drawing is safe to mirror.
export function matches(media: MediaList, atom: AtomicAction) {
  const keys = media.assets.filter(item => describes(item.key, atom)).map(item => 'asset/' + item.key)
  media.model?.animations.forEach((clip, index) => {
    if (describes(clip.name, atom)) keys.push('clip/' + index)
  })
  return keys
}

// Describe the same first candidate shown on the stage. Never count a poster,
// a one-frame cut, or an unresolved 3D binding as a complete animation.
export function inspect(plan: Plan, target: Target, request: ActionId): Finding {
  const settings = target.pet?.modelSettings ?? undefined
  const forceFlat = settings?.mode === '2d' && settings.packId === target.packId && plan.requestedAction
  const mode = forceFlat ? '2d' : displayOrder(plan, target.packId!, settings)[0]
  if (mode === '3d' && plan.model && plan.modelBinding) {
    const chosen = modelChoices(plan.model, plan.modelBinding, settings)
    const clip = chosen?.clips[0]
    if (!chosen || !clip) return { plan, status: '仅静态', detail: '没有可用的三维片段，保持静态姿态。' }
    return { plan, status: chosen.action === request ? '专用素材' : '复用或替代',
      detail: (chosen.action !== request ? '缺少可用的专用片段，改用 ' : '') + chosen.action +
        ' · ' + plan.model.type.toUpperCase() + ' 片段 ' + clip.index + ' ' + (plan.model.animations[clip.index]?.name ?? ''),
      contact: clip.cut.markers.find(m => m.node || m.bone)?.id }
  }
  const item = plan.candidates[0]
  if (mode === '2d' && item) {
    const last = item.cut?.lastFrame ?? item.frameCount - 1
    const first = item.cut?.firstFrame ?? 0
    const still = item.kind === 'still' || item.kind === 'strip' && first === last
    const kind = item.kind === 'strip' ? '精灵图 ' + first + '–' + last + ' 帧' : item.kind === 'video' ? '视频' : '静图'
    return { plan, status: still ? '仅静态' : request === plan.resolvedAction ? '专用素材' : '复用或替代',
      detail: [plan.resolvedAction, kind + ' #' + item.assetId, plan.reason].filter(Boolean).join(' · '),
      contact: !still ? item.cut?.markers.find(m => m.x != null && m.y != null)?.id : undefined }
  }
  return { plan, status: plan.posterAvailable ? '仅静态' : '缺失或无效', detail: plan.reason || '没有可播放的候选，仅显示封面或内置形象。' }
}

export interface Step { id: ActionId; partner?: ActionId; label: string; ms: number }

// Only this isolated preview supplies a simulated clock. Native physics and
// window observers are never subscribed or driven by the designer.
export function sequence(group: Group, side: Side, hard: boolean): Step[] {
  const body = (key: string) => {
    const id = interactionId(key, side)
    const atom = atoms.get(id)!
    return { id, label: atom.name, ms: Math.max(500, atom.durationMs) }
  }
  switch (group) {
    case 'edge': return ['edge-hide', 'edge-peek', 'edge-show', 'edge-hide', 'edge-peek'].map(body)
    case 'flight': return (hard
      ? ['airborne', 'falling', 'collision', 'airborne', 'falling', 'land-hard', 'dizzy']
      : ['falling', 'land-soft']).map(body)
    case 'ledge': return [body('ledge-sit'), { id: 'core:idle', label: '站立', ms: 700 },
      body('ledge-walk'), body('ledge-jump'), body('ledge-climb'), body('ledge-sit')]
    case 'duo': return [
      { id: 'duet:give', partner: 'core:idle', label: '甲递出', ms: 900 },
      { id: 'duet:give', partner: 'duet:open', label: '乙接收', ms: 900 },
      { id: 'duet:wave', partner: 'duet:wave', label: '双方回应', ms: 1000 },
    ]
  }
}

// The two contact times belong to this rehearsal, not to the author’s clips.
// The shared stage maps release/catch onto each selected cut or model joint.
export function handoff(outgoing: Plan, incoming: Plan): import('../../play/score').Score {
  const give = 'duet:give', open = 'duet:open'
  const cue = (id: ActionId, marker: string, atMs: number) => ({
    ...atoms.get(id)!, durationMs: 1200, markers: [{ id: marker, atMs }],
  })
  return {
    title: '双宠交接 · 校准接点', duration: 1200, lines: {}, sourceId: 'builtin',
    actions: [new Map([[give, give]]), new Map([[open, open]])],
    plans: [new Map([[give, outgoing]]), new Map([[open, incoming]])],
    atoms: new Map([[give, cue(give, 'release', 400)], [open, cue(open, 'catch', 800)]]),
    steps: [
      { id: 'give', kind: 'body', action: give, slot: 0, marker: 'release', atMs: 0, durationMs: 1200 },
      { id: 'open', kind: 'body', action: open, slot: 1, marker: 'catch', atMs: 0, durationMs: 1200 },
      { id: 'hold', kind: 'prop', slot: 0, prop: 'star', atMs: 0, durationMs: 400 },
      { id: 'fly', kind: 'prop', prop: 'star', atMs: 400, durationMs: 400 },
      { id: 'take', kind: 'prop', slot: 1, prop: 'star', atMs: 800, durationMs: 400 },
    ],
  }
}
