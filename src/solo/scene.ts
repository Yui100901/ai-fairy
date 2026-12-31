import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { NativePlan, NativeScene, SceneFacts } from '../runtime/nativeScene'
import type { SoloSelection, bindActions } from './actions'

type View = Omit<NativeScene, 'plan'>
type Ticket = NativePlan['ticket'] & Pick<View, 'revision' | 'catalogRevision'> & {
  reason: string
  decisionId?: string
  chosen?: SoloSelection
}
type SceneRequest =
  | { op: 'view' }
  | { op: 'fact'; revision: number; kind: string; eventId: string; detail: SceneFacts }
  | { op: 'receipt'; revision: number; decisionId: string; stage: Parameters<NativePlan['receipt']>[0] }

function soloScene<R extends SceneRequest>(request: R) {
  type Reply = R['op'] extends 'view' ? View : R['op'] extends 'fact' ? Ticket : boolean
  return invoke<Reply>('solo_scene', { request })
}

// The release has no house connection. Accept only its local, immutable
// catalog and acknowledge the same ticket even if preparation is interrupted.
export function useSoloScene(group: string, resolve: ReturnType<typeof bindActions>['resolveRule']) {
  const [opened, set] = useState<{ group: string; view: View }>()
  useEffect(() => {
    let live = true
    void soloScene({ op: 'view' }).then(view => {
      if (live && view) set({ group, view })
    }).catch(() => {})
    return () => { live = false }
  }, [group])
  if (group !== opened?.group) return null
  const { view } = opened
  const { revision, catalogRevision } = view
  const source: NativeScene = {
    ...view,
    async plan(event, detail, current) {
      if (!current()) return
      const ticket = await soloScene({ op: 'fact', revision, kind: event.name, eventId: event.eventId, detail })
        .catch(() => undefined)
      const decisionId = ticket?.decisionId
      if (!ticket || !decisionId || ticket.reason !== 'selected') return
      const receipt: NativePlan['receipt'] = stage =>
        soloScene({ op: 'receipt', revision, decisionId, stage }).catch(() => false)
      if (!current() || ticket.revision !== revision || ticket.catalogRevision !== catalogRevision) {
        void receipt('cancelled')
        return
      }
      const sequence = ticket.chosen ? await resolve(ticket.chosen, catalogRevision).catch(() => undefined) : undefined
      if (!current() || (ticket.chosen && !sequence) || (!sequence && !ticket.single?.action)) {
        void receipt('cancelled')
        return
      }
      return { ticket, sequence, receipt }
    },
  }
  return source
}
