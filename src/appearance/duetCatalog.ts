import catalog from './duetActions.json'
import { resolveAction, type Plan } from './pack'
import { displayOrder, modelChoices, type ModelSettings } from './model3d'

export type DuetAction = keyof typeof catalog

export function isDuet(action?: string): action is DuetAction {
  return !!action && Object.hasOwn(catalog, action)
}

export const duetName = (action: DuetAction) => catalog[action][0]!

// The interaction editor writes these three builtin bindings. An atomic
// request already includes old flat slots. Retrying the flat key on a miss
// would ignore an explicit skip, or play the wrong cut of a shared sheet.
export function mappedDuet(action?: string) {
  return action === 'duet-give' || action === 'duet-open' || action === 'duet-wave'
}

export async function exactDuet(packId: string, action: DuetAction, settings?: ModelSettings,
  petId?: string): Promise<Plan | undefined> {
  const owner = petId && mappedDuet(action) ? { petId, sourceId: 'builtin' } : undefined
  const requested = owner ? action.replace('-', ':') : action
  const plan = await resolveAction(packId, requested, owner).catch(() => undefined)
  if (!plan) return
  const mode = displayOrder(plan, packId, settings)[0]
  if (mode === '2d' && plan.resolvedAction === requested && plan.candidates.length) return plan
  if (owner && mode === '3d' && plan.model && plan.modelBinding?.packId === packId && plan.modelBinding.revision &&
    !(settings?.packId === packId && settings.mode === '2d') &&
    modelChoices(plan.model, plan.modelBinding, settings)?.action === requested) return plan
}
