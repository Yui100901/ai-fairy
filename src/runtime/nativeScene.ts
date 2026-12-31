import type { Line } from '../studio/model'
import type { Opportunity } from './opportunity'
import type { SingleSequence } from './single'

export interface SceneFacts {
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
      textOnly?: boolean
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
