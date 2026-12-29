import { invoke } from '@tauri-apps/api/core'
import type { TtsApi } from './tts'

export const ttsApi: TtsApi = {
  synthesize: request => invoke('synthesize_tts', { request }),
  cancel: requestId => invoke('cancel_tts', { requestId }),
  status: () => invoke('tts_status'),
}
