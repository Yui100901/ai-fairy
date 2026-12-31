import type { Action } from '../appearance/actions'
import type { PetId } from '../preview/model'
import type { SourceId } from '../quota/api'

export const modes = { display: '仅显示读数', bubble: '气泡', motion: '动作加气泡' }
export interface Presentation {
  mode: keyof typeof modes
  trigger?: Action
  recovery?: Action
  silent: boolean
  voice: boolean
}
export const standard: Presentation = { mode: 'motion', silent: false, voice: false }
export interface Route { primary?: PetId; backup?: PetId | 'none' }
export interface Rules {
  selected: Partial<Record<PetId, SourceId | 'off'>>
  disabled: SourceId[]
  revision: number
  quota: Partial<Record<PetId, Presentation>>
  routes: Partial<Record<SourceId, Route>>
}

export interface Preferences {
  rules: Rules
  failed: boolean
  unavailable: boolean
  error: string
  present(id: PetId, value: Presentation): void
  route(source: SourceId, value: Route): void
}
