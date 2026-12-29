import type { Builtin, PetId } from '../preview/model'
import { officialNames } from '../profiles/model'

export const sourceNames = { ...officialNames, claude: 'Claude Code', qwen: '千问 · 百炼', glm: '智谱 GLM', zai: 'Z.ai' }
export type SourceId = keyof typeof sourceNames
export function isRuntime(id: SourceId): id is Builtin { return Object.hasOwn(officialNames, id) }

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
  read(runtime: SourceId, petId?: PetId): Promise<Snapshot>
  observe?(listener: (kind: 'account' | 'limits' | 'disconnected') => void): Promise<() => void>
  watch?(listener: (snapshot: Snapshot) => void): Promise<() => void>
}

export type Level = 'low' | 'urgent' | 'empty' | 'restored'
