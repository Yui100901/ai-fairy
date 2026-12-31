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

export type MonitorMetric = import('../metrics/client').Extension | 'cpu' | 'memory' | 'diskUsed' | 'download' | 'upload'
export interface MonitorRule {
  enabled: boolean
  scope: string
  unit: '%' | 'MB/s' | 'MiB/s'
  high: number
  low: number
  highSeconds: number
  lowSeconds: number
  cooldown: number
  quiet: { from: number; until: number } | null
  feedback: Presentation
}
export interface MonitorView {
  id: PetId
  metric: MonitorMetric
  rule: MonitorRule
  high: boolean
  by?: PetId
  reason: string
}

export interface Preferences {
  monitors: MonitorView[]
  monitor(id: PetId, metric: MonitorMetric, value: MonitorRule | null): void
  rules: Rules
  failed: boolean
  unavailable: boolean
  error: string
  present(id: PetId, value: Presentation): void
  route(source: SourceId, value: Route): void
}
