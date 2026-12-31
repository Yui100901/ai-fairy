import type { ActionId } from '../appearance/actionProtocol'
import { builtinLibrary } from '../appearance/builtinLibrary'
import type { Plan } from '../appearance/pack'
import type { Score } from './score'

const atoms = new Map(builtinLibrary.atoms.map(atom => [atom.id, atom]))

// The two contact times belong to this rehearsal, not to the author’s clips.
// The shared stage maps release/catch onto each selected cut or model joint.
export function handoff(outgoing: Plan, incoming: Plan): Score {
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
