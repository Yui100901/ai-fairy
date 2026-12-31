import type { Profile } from './model'
import type { Preferences } from '../social/model'

export interface PsychologyPanelProps {
  pet: Profile
  mode: 'traits' | 'debug'
  visible: boolean
  onBusy: (busy: boolean) => void
  onDirty: (dirty: boolean) => void
  temperament?: Preferences['temperament']
  onEdit?: () => void
}

export function PsychologyPanel({pet,mode}:PsychologyPanelProps) {
  return <p role="status">{pet.name} · {mode === 'traits' ? '性格与心理' : '心理调试器'}尚未接入，当前沿用原互动设置。</p>
}
