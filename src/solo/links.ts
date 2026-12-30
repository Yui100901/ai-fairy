import type { VisualCue } from '../work/visual'
import { invoke } from '@tauri-apps/api/core'
import { useCallback, useMemo, useState } from 'react'
import { usePublishQuota } from '../panels/quota/petQuota'
import { useReactionDisplay, type Reaction } from '../pet/reactions'
import type { Builtin, PetId, Provider } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { SourceId, Snapshot } from '../quota/api'
import type { Phase } from '../work/model'
import { useSubscription, type WorkApi } from '../work/subscription'
import { isCapabilityGranted, CAPABILITY_VERSION, type Capability, type CapabilityFlags } from './capabilities'

export interface Surface {
  work: { runtime: Builtin; generation: number } | null
  quota: Omit<Snapshot, 'accountRef'> | null
  reading: boolean
  fault: string | null
}

export interface Links {
  revision: number
  offered: CapabilityFlags
  enabled: CapabilityFlags
  mode: 'manual' | 'resident' | 'follow'
  provider: Provider
  selected: boolean
  login: 'unavailable' | 'moved' | 'on' | 'off'
  code: string | null
  runtime: Builtin | null
  source: SourceId | null
  surface: Surface
}

export type Change =
  | { type: 'follow'; mode: Links['mode']; provider: Provider }
  | { type: 'pick'; clear: boolean }
  | { type: 'autostart'; enabled: boolean; repair: boolean }
  | { type: 'chat'; enabled: boolean }
  | { type: 'quota'; source: SourceId | null }
  | { type: 'work'; runtime: Builtin | null }

// Never derive permission from browser storage. The only grants displayed
// here are the current native release's verified, offered capabilities.
export function granted(links: Links, name: Capability) {
  return isCapabilityGranted({ version: CAPABILITY_VERSION, enabled: links.offered },
    { nonce: String(links.revision), grants: links.enabled[name] ? { [name]: true } : {} }, name)
}

const work: WorkApi = {
  open: async binding => String(binding.generation),
  poll: grant => invoke('solo_work', { grant: Number(grant) }),
  // Revocation drops the native inbox before a new grant can be issued.
  close: async () => {},
}
const noDemo = () => () => {}
const noop = () => {}

export function useLinks(pet: Profile, live: Surface | undefined, shown: boolean) {
  const [effect, set] = useState<Reaction>()
  const change = useCallback((_id: PetId, phase?: Phase, invite?: boolean, workCue?: VisualCue) => {
    set(old => {
      const next: Reaction | undefined = phase ? { action: `work-${phase}`, workCue } : undefined
      return !invite && old?.action === next?.action && old?.workCue?.atom === workCue?.atom &&
        old?.workCue?.slot === workCue?.slot ? old : next
    })
  }, [])
  const binding = live?.work
  useSubscription({
    pet: { id: pet.id, runtime: binding?.runtime ?? 'unbound', generation: binding?.generation ?? 0 },
    api: work, change, register: noDemo, failed: noop, enabled: !!binding,
  })
  useReactionDisplay(pet, binding ? effect : undefined, shown, noop)
  const view = useMemo(() => live?.quota ? {
    busy: live.reading, snapshot: { ...live.quota, accountRef: null },
  } : undefined, [live])
  usePublishQuota(pet, !!view, view)
}
