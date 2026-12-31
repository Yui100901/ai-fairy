import { invoke } from '@tauri-apps/api/core'
import type { QuotaApi, Snapshot } from '../quota/api'
import { reminders } from '../reminders/client'

export const quota: QuotaApi = {
  reminders,
  read: (runtime, petId) => invoke<Snapshot>('read_quota', { runtime, petId }),
}
