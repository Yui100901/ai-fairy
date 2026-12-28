import type { PetId } from '../../preview/model'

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
  runtime: PetId
  accountRef: string | null
  observedAt: number
  items: QuotaItem[]
}

export interface QuotaApi {
  read(runtime: PetId): Promise<Snapshot>
  observe?(listener: (kind: 'account' | 'limits' | 'disconnected') => void): Promise<() => void>
  watch?(listener: (snapshot: Snapshot) => void): Promise<() => void>
}

export type Level = 'low' | 'urgent' | 'empty' | 'restored'
