import catalog from './duetActions.json'
import { resolveAction, type Plan } from './pack'
import { displayOrder, type ModelSettings } from './model3d'

export type DuetAction = keyof typeof catalog

export function isDuet(action?: string): action is DuetAction {
  return !!action && Object.hasOwn(catalog, action)
}

export const duetName = (action: DuetAction) => catalog[action][0]!

// A resolved idle pose is a useful fallback, but is never evidence that a
// partner can perform a specific part. Honor an explicit 3D preference.
export async function exactDuet(packId: string, action: DuetAction, settings?: ModelSettings): Promise<Plan | undefined> {
  const plan = await resolveAction(packId, action).catch(() => undefined)
  if (plan?.resolvedAction === action && plan.candidates.length && displayOrder(plan, packId, settings)[0] === '2d') {
    return plan
  }
}
