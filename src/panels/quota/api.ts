import type { PetId } from '../../preview/model'
import { appNames } from '../../profiles/model'

export const sourceNames = { ...appNames, claude: 'Claude Code', qwen: '千问 · 百炼', glm: '智谱 GLM', zai: 'Z.ai' }
export type SourceId = keyof typeof sourceNames
export function isRuntime(id: SourceId): id is PetId { return Object.hasOwn(appNames, id) }

export interface QuotaItem {
  id: string
  group: string
  window: string
  unit: 'percent' | 'count' | 'currency'
  currency?: string | null
  remaining: number | null
  resetAt: number | null
}

export interface Snapshot {
  runtime: SourceId
  accountRef: string | null
  observedAt: number
  items: QuotaItem[]
}

export interface QuotaApi {
  sources?(): Promise<SourceId[]>
  read(runtime: SourceId): Promise<Snapshot>
  observe?(listener: (kind: 'account' | 'limits' | 'disconnected') => void): Promise<() => void>
  watch?(listener: (snapshot: Snapshot) => void): Promise<() => void>
}

export type Level = 'low' | 'urgent' | 'empty' | 'restored'
