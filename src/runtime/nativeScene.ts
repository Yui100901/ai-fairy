import type { Line } from '../studio/model'
import type { Opportunity } from './opportunity'
import type { SingleSequence } from './single'

export interface SceneFacts {
  partId?: string
  gesture?: import('../appearance/partBindings').PartGesture
  scene: string
  member: number
  awake?: string
  stage?: string
  hotspot?: string
  mapped?: boolean
  specific?: boolean
}

export interface NativePlan {
  ticket: {
    single?: {
      part?: import('../psychology/bridge').PartResponse
      textOnly?: boolean
      stillCaption?: boolean
      action?: string
      line?: Line
      libraryId?: string
      member?: number
      shortcut?: { id: string; durationMs: number }
    }
  }
  sequence?: SingleSequence
  receipt(stage: 'playing' | 'cancelled' | 'completed'): Promise<boolean>
}

export interface NativeScene {
  revision: number
  catalogRevision: number
  idleMs: number
  plan(event: Opportunity, detail: SceneFacts, current: () => boolean): Promise<NativePlan | undefined>
}
