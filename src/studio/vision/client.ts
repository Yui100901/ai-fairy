import { invoke } from '@tauri-apps/api/core'
import type { ChatTarget } from '../../panels/chat/api'

export interface Pose {
  action: string
  frame: number
  view: 'flat' | 'front' | 'left' | 'right' | 'back'
}

export interface VisionFrame extends Pose {
  /** Render only the character, without the stage, gizmos, text or overlays. */
  capture: () => HTMLCanvasElement | Promise<HTMLCanvasElement>
}

export interface VisionCandidate extends Pose {
  partId: string
  base: 'head' | 'body'
  shape: 'ellipse' | 'rect'
  x: number
  y: number
  width: number
  height: number
  confidence: number
  uncertain: boolean
  suggestion?: {
    action?: 'touched' | 'happy' | 'playing' | 'talking' | 'listening'
    emotion?: 'joy' | 'curiosity' | 'affection' | 'surprise' | 'embarrassment'
    line?: string
  }
}

export interface Scope {
  target: ChatTarget
  revision: number
  serviceRevision: number
}

export interface Review {
  images: string[]
  token: string
}

export interface Draft {
  candidates: VisionCandidate[]
  discarded: number
  unsafeSuggestions: number
  problems: ('invalidFrame' | 'invalidNode' | 'duplicate' | 'bounds' | 'invalidShape' |
    'invalidConfidence' | 'unknownPart' | 'unknownAction' | 'unknownEmotion' | 'unsafeLine')[]
}

export function preview(scope: Scope, captures: { pose: Pose; png: string }[]) {
  return invoke<Review>('preview_part_vision', { scope, captures })
}

export function annotate(review: Review) {
  const confirm = { ...review, permitted: true, confirmed: true }
  return invoke<Draft>('annotate_parts', { confirm })
}

export function cancel(token: string) {
  return invoke<void>('cancel_part_vision', { token })
}
