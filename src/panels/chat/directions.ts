import type { Gaze } from '../../appearance/actions'
import type { CatalogSnapshot, CatalogItem } from '../../appearance/catalog'
import type { Visual } from '../../profiles/model'
import { permitted, prepareSingle, reference, resolveSingle, type SingleProp, type SingleSequence } from '../../runtime/single'

export interface Choice {
  key: string
  revision: number
  item: CatalogItem
  description: string
  gaze?: Gaze
  prop?: SingleProp['kind']
}

export function choices(snapshot: CatalogSnapshot, pet: Visual) {
  const options: Choice[] = []
  for (const item of snapshot.items) {
    if (item.sourceKind === 'pack' && item.packId !== pet.packId) continue
    if (!permitted(item, 'shortcut') && !permitted(item, 'rule')) continue
    if (item.composite?.segments.some(s => s.next?.some(t => t.when) ||
      s.steps.some(step => step.slot !== 0 || !['body', 'prop', 'dialogue'].includes(step.kind)))) continue
    const revision = snapshot.revision
    const key = [revision, reference(item), item.version].join('/')
    const name = item.name.replace(/[^\p{L}\p{N} _-]/gu, ' ').trim()
    if (name) options.push({ key, revision, item, description: [...name].slice(0, 24).join('') })
    if (item.sourceKind !== 'builtin') continue
    if (item.actionId === 'core:idle') {
      options.push({ key: key + '/left', revision, item, description: '看向左边', gaze: { x: -1, y: 0 } },
        { key: key + '/right', revision, item, description: '看向右边', gaze: { x: 1, y: 0 } })
    }
    if (item.actionId === 'core:playing') {
      options.push({ key: key + '/star', revision, item, description: '送一颗星星', prop: 'star' },
        { key: key + '/cookie', revision, item, description: '分享饼干', prop: 'cookie' },
        { key: key + '/plane', revision, item, description: '放纸飞机', prop: 'plane' })
    }
  }
  return options
}

export interface Direction extends Choice {
  sequence: SingleSequence
}

export async function resolveDirection(option: Choice, pet: Visual): Promise<Direction> {
  const { item, prop } = option
  const sequence = await prepareSingle(item, pet, permitted(item, 'shortcut') ? 'shortcut' : 'rule', false,
    (actor, source, id) => resolveSingle(actor, source, id, option.revision))
  if (sequence.duration > 12_000) throw Error('超过 12 秒的动作不适合回复')
  // No custom dialogue, effects or other tracks accompany the model's reply.
  const beats = sequence.beats.map(beat => ({
    at: beat.at, action: beat.action, prop: prop ? { kind: prop, at: 0, duration: sequence.duration } : beat.prop,
  }))
  return { ...option, sequence: { ...sequence, beats } }
}

// The direct adapter removes markers before native history is written. Offsets
// count UTF-16 units, shared by JS strings and SpeechSynthesisEvent.charIndex.
export function replyStream(size: number, voice: boolean, play: (slot: number) => void, clear: () => void) {
  const cues: Array<[number, number]> = []
  let sequence = 0
  let length = 0
  let displayed = 0
  let next = 0
  let started = false
  let closed = false
  function advance(offset: number) {
    if (closed || !Number.isSafeInteger(offset) || offset < 0 || offset > length) return
    while (next < cues.length && cues[next]![0] <= offset) play(cues[next++]![1])
  }
  function finish() {
    if (!closed) clear()
    closed = true
  }
  function append(packet: string) {
    const { seq, text, anchors } = JSON.parse(packet)
    if (!Number.isSafeInteger(seq) || typeof text !== 'string' || !Array.isArray(anchors)) throw Error()
    if (seq <= sequence) return ''
    if (seq !== sequence + 1) throw Error()
    sequence = seq
    for (const cue of anchors) {
      if (cues.length === 8 || !Array.isArray(cue) || cue.length !== 2) continue
      const [at, slot] = cue
      if (Number.isSafeInteger(at) && at >= length && at > (cues.at(-1)?.[0] ?? -1) && at <= length + text.length &&
        Number.isSafeInteger(slot) && slot >= 0 && slot < size) cues.push([at, slot])
    }
    length += text.length
    // An anchor-only packet may refer to the last committed character.
    // It won't cause a text render, and must never advance past that commit.
    if (!voice && displayed && !text) advance(displayed)
    return text
  }
  return {
    append, finish,
    get sequence() { return sequence },
    visible(offset: number) {
      if (voice || !Number.isSafeInteger(offset) || offset <= 0 || offset > length) return
      displayed = offset
      advance(offset)
    },
    speech: voice ? {
      start() {
        if (started || closed) return
        started = true
        // With start/end only, play just the first gesture. Never estimate
        // words from audio duration or submit another synthesis request.
        advance(cues[0]?.[0] ?? 0)
      },
      boundary(offset: number) { if (started) advance(offset) },
      finish,
    } : undefined,
  }
}
