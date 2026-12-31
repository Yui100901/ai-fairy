import type { CatalogSnapshot } from '../appearance/catalog'
import type { Profile } from '../profiles/model'
import type { Opportunity } from './opportunity'
import type { NativePlan, NativeScene, SceneFacts } from './nativeScene'
import { prepareExpression } from './expression'
import { acknowledge, stimulate, type FactDetails, type LiveMind, type Plan } from '../psychology/bridge'

export type IdleRecipe = Pick<LiveMind,'revision'|'idleMs'|'catalogRevision'> & {
  plan?: NativeScene['plan']
  catalog?:CatalogSnapshot
  report?:typeof stimulate
  receipt?:typeof acknowledge
}

export interface PlannedScene extends NativePlan {
  ticket: NativePlan['ticket'] & Pick<Plan, 'voice'>
}

export async function planScene(pet:Profile,recipe:IdleRecipe,event:Opportunity,
  detail:FactDetails & SceneFacts,current:()=>boolean):Promise<PlannedScene|undefined> {
  if (!current() || event.petId !== pet.id) return
  if (recipe.plan) return recipe.plan(event,detail,current)
  const ticket = await (recipe.report ?? stimulate)(pet,event.name,event.eventId,detail)
  if (!ticket?.decisionId || ticket.reason !== 'selected') return
  const receipt:PlannedScene['receipt'] = stage => (recipe.receipt ?? acknowledge)(pet,ticket,stage)
  if (!current() || ticket.revision !== recipe.revision || ticket.catalogRevision !== recipe.catalogRevision) {
    void receipt('cancelled')
    return
  }
  const sequence = ticket.chosen ? await prepareExpression(pet,ticket,current,recipe.catalog).catch(()=>undefined) : undefined
  if (!current() || ticket.chosen && !sequence || !sequence && !ticket.single?.action) {
    void receipt('cancelled')
    return
  }
  return {ticket,sequence,receipt}
}
