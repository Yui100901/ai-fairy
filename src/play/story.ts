import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Segment } from '../appearance/actionProtocol'
import type { PetId } from '../preview/model'
import { validReference, type ActionRef } from '../runtime/single'

export interface Ticket { session: number; segment: number; round: number }
export interface StoryFrame {
  ticket: Ticket; revision: number; slot: number; source: string
  elapsed: number | null; segment: Segment | null
}
export type Input = { kind: 'ready' | 'done' | 'near' | 'refuse' } | { kind: 'answer'; id: string | null }
  | { kind: 'receive'; hotspot: string }
export interface StoryApi {
  watch: (start: (session: number) => void) => Promise<() => void>
  poll: (session: number, message?: { ticket: Ticket; input: Input }) => Promise<StoryFrame | null>
}

export const storyApi: StoryApi = {
  watch: start => listen<number>('story-wake', event => start(event.payload), { target: getCurrentWindow().label }),
  poll: (session, message) => invoke('story_poll', { session, message }),
}

// The host compiles a published definition against live native windows and
// returns an expiring, single-use reservation, never a renderer-authored plan.
export async function startStory(key: ActionRef, cast: PetId[], claim?: () => boolean | Promise<boolean>): Promise<boolean> {
  if (!validReference(key) || !cast.length || cast.length > 3 || new Set(cast).size !== cast.length) return false
  try {
    const token = await invoke<number>('story_prepare', { key, cast })
    if (!Number.isSafeInteger(token) || (claim && !await claim())) return false
    await invoke('story_begin', { token })
    return true
  } catch { return false }
}
