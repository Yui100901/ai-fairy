import { drawActorFrame } from '../../appearance/actorFrame'
import { actionPose } from '../../appearance/actions'
import { drawFairy } from '../../appearance/drawFairy'
import { canvasFrame, setFrame } from '../../appearance/frame'
import type { Profile } from '../../profiles/model'
import { sample, type Score } from '../score'
import { stagePlan, type StagePlan } from '../stagePlan'
import { propPosition, type Presented } from '../stageSession'

export interface Program {
  score: Score
  cast: Profile[]
  stage?: StagePlan
  tracks: number[]
  diagnostics: string[]
}

export function arrange(score: Score, selected: Profile[]): Program {
  const cast = score.order?.map(i => selected[i]!) ?? selected
  if (!score.duration || cast.length < 1 || cast.length > 3 || cast.length !== score.actions.length ||
      new Set(cast.map(p => p.id)).size !== cast.length || cast.some(p => !p.enabled)) throw Error('需要一至三只不同的已启用精灵。')
  const licenses = new Set(score.plans?.flatMap((plans, slot) => Array.from(plans.values()).flatMap(plan => {
    const terms = plan.model?.license?.trim()
    return terms ? ['角色 ' + (slot + 1) + ' · ' + terms] : []
  })))
  // A published demo entry does not imply streaming rights. Reject explicit
  // denials; the operator must still attest all other local terms per actor.
  for (const terms of licenses) {
    if (/禁止(?:公开)?直播|不得直播|禁播|不允许直播|(?:no|deny|prohibited) (?:live[ -]?)?(?:streaming|broadcasting)|(?:streaming|broadcast(?:ing)?) (?:is )?(?:forbidden|prohibited)|allow(?:streaming|broadcast)\s*[:=]\s*false/i.test(terms)) {
      throw Error('出场素材声明禁止直播，请更换角色或形象。')
    }
  }
  const marked = score.steps.some(s => s.kind === 'body' && (s.marker || s.action && score.atoms?.get(s.action)?.markers.length))
  const tracks = cast.flatMap((p, i) => p.packId ? [i] : [])
  const diagnostics = [...licenses]
  if (marked) {
    // A calibrated flight must keep every role and exact contact in the plan.
    return { cast, score, tracks, stage: stagePlan(score, cast), diagnostics }
  }
  if (score.steps.some(s => s.kind === 'prop')) diagnostics.push('未校准接点，道具使用剧目的虚拟舞台坐标。')
  if (!tracks.length) return { cast, score, tracks, diagnostics }
  try {
    // Built-in actors and exact strip/GLB/VRM tracks use the very same ms.
    const parts = stagePlan({
      ...score,
      actions: tracks.map(i => score.actions[i]!),
      plans: tracks.map(i => score.plans?.[i] ?? new Map()),
      steps: score.steps.flatMap(s => s.kind === 'body' && s.slot !== undefined && tracks.includes(s.slot)
        ? [{ ...s, slot: tracks.indexOf(s.slot) }] : []),
    }, tracks.map(i => cast[i]!))
    return { cast, score, tracks, stage: parts, diagnostics }
  } catch (error) {
    if (error instanceof Error && error.message.includes('三维画布')) throw error
    diagnostics.push('包含无法按时钟定位的素材，本场全部使用内置形象与姿态替代。')
    return { cast, score, tracks: [], diagnostics }
  }
}

const width = 960, height = 540
export function boxes(count: number) {
  const size = Math.min(374, width / count * .94)
  return Array.from({ length: count }, (_, index) => ({
    left: (index + .5) * width / count - size / 2, top: 450 - size, width: size, height: size,
  }))
}

export function scene(program: Program, ms: number, frame?: Presented) {
  if (frame && frame.ms !== ms) throw Error('舞台时钟已经变化。')
  const actors = boxes(program.cast.length)
  const { roles, prop } = sample(program.score, ms)
  const point = frame && propPosition(frame, { left: 0, top: 0, width, height }, actors, [])
  return { actors, roles, prop: prop && { id: prop.id, ...(point ?? { x: prop.x * width, y: 326 - prop.lift * 126 }) } }
}

// The compositor takes only a public score and committed role canvases.
// No UI tree, house render, microphone or desktop overlay is a source.
export function compose(canvas: HTMLCanvasElement, program: Program, images: HTMLCanvasElement[],
  ms: number, captions: boolean, frame?: Presented) {
  const output = canvas.getContext('2d')
  if (!output || images.length !== program.cast.length) throw Error('无法准备透明舞台。')
  const { actors, roles, prop } = scene(program, ms, frame)
  output.clearRect(0, 0, canvas.width, canvas.height)
  output.save()
  try {
    output.scale(canvas.width / width, canvas.height / height)
    output.textAlign = 'center'
    output.textBaseline = 'middle'
    roles.forEach((role, index) => {
      const img = images[index]!, box = actors[index]!
      if (!program.tracks.includes(index)) {
        if (img.width !== 400) img.width = img.height = 400
        const ctx = img.getContext('2d')
        if (!ctx) throw Error('无法准备角色画布。')
        drawFairy(ctx, { appearance: program.cast[index]!.appearance, pose: actionPose(role.action), size: 400 }, ms / 1000)
        setFrame(img, canvasFrame(img, ctx), false)
      }
      drawActorFrame(output, img, box.left, box.top, box.width, box.height)
    })
    if (prop) {
      output.save()
      output.font = 'bold 46px sans-serif'
      output.shadowColor = '#865122'
      output.shadowBlur = 6
      output.fillStyle = '#ffcd36'
      output.fillText(/plane|paper/.test(prop.id) ? '➤' : /cookie|snack/.test(prop.id) ? '🍪' :
        /star/.test(prop.id) ? '★' : '●', prop.x, prop.y)
      output.restore()
    }
    // Public party effects are deterministic at each seek, including a
    // reconnect during a handoff or a dropped output frame.
    const party = program.score.steps.find(s => (s.action === 'duet:party' || s.id === 'spark') &&
      ms >= s.atMs && ms < s.atMs + s.durationMs)
    if (party) {
      const phase = (ms - party.atMs) / party.durationMs
      for (let i = 0; i < 20; i++) {
        output.fillStyle = ['#ffc83c', '#76d8de', '#fb88bf'][i % 3]!
        output.fillRect((i * 71) % width, (i * 47 + phase * height) % height, 8, 8)
      }
    }
    if (captions) roles.forEach(({ message }, index) => {
      if (!message) return
      const box = actors[index]!
      const text = [...message].slice(0, 60).join('')
      output.font = 'bold 26px sans-serif'
      output.lineWidth = 6
      output.strokeStyle = '#19283d'
      output.fillStyle = 'white'
      const center = box.left + box.width / 2
      output.strokeText(text, center, 48, box.width)
      output.fillText(text, center, 48, box.width)
    })
  } finally { output.restore() }
}
