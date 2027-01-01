import type { PartApproval, PartExportInput, PartReview } from './interactions/PartExportReview'
import { semanticId } from '../appearance/hotspots'
import type { AuthorApi } from './actions/api'
import type { ModelSettings } from '../appearance/model3d'
import type { PartDesign } from '../appearance/partBindings'
import { actionNames } from '../appearance/actions'
import type { PetId, Builtin } from '../preview/model'
export type { Rule, Behavior } from '../wardrobe/Preview'
import type { Pack, PublicModules } from '../wardrobe/Preview'
import type { Request } from '../voice/tts'

export type Scene = 'summon' | 'head' | 'idle' | 'play' | 'land'
// Stable protocol keys. Display names never cross a window boundary.
export const lineStages = {
  head: ['head', '摸头'], body: ['play', '轻点身体'],
  curious: ['play', '好奇'], weary: ['play', '疲惫'], upset: ['play', '不悦'], angry: ['play', '生气'],
  clingy: ['head', '依恋'], soothed: ['head', '安抚'],
  lift: ['play', '提起'], long: ['play', '久提'], swing: ['play', '悬摆'], shake: ['play', '摇晃'],
  release: ['play', '松手'], airborne: ['play', '腾空'], falling: ['play', '下落'],
  collision: ['land', '碰撞'], land: ['land', '落地'], dizzy: ['land', '重落'],
  'sleep-enter': ['idle', '入睡'], 'sleep-deep': ['idle', '熟睡'],
  'sleep-call': ['idle', '轻唤'], 'sleep-rise': ['idle', '醒来'],
} as const satisfies Record<string, readonly [Scene, string]>
export type LineStage = keyof typeof lineStages
export interface LineCondition { stage?: LineStage; hotspot?: string }
export function validCondition(scene: Scene, { stage, hotspot }: LineCondition) {
  return (stage === undefined || (typeof stage === 'string' && Object.hasOwn(lineStages, stage) &&
      lineStages[stage][0] === scene)) &&
    (hotspot === undefined || ((scene === 'head' || scene === 'play') && typeof hotspot === 'string' &&
      semanticId.test(hotspot) && (!stage || ['head', 'body', 'curious', 'weary', 'upset', 'angry', 'clingy', 'soothed'].includes(stage))))
}
export function lineLabel(line: Line) {
  const scene = scenes[line.scene]
  const phase = line.stage && lineStages[line.stage]?.[1]
  return [scene, phase !== scene && phase, line.hotspot].filter(Boolean).join(' · ')
}
export type VoiceMode = 'silent' | 'audio' | 'tts' | 'preferAudio' | 'preferTts'
export interface Line extends LineCondition {
  id: string
  scene: Scene
  text: string
  action?: string
  priority: number
  weight: number
  cooldown: number
  voice: VoiceMode
  audio?: string
}
export interface Book {
  name: string
  lines: Line[]
}
export interface BookSummary {
  id: string
  name: string
  count: number
  audioCount: number
}
export interface Library extends Book {
  id: string
}
export interface Dialogue {
  libraryId?: string
  voice: VoiceMode | 'line'
  idleSeconds: number
}
export interface Grant {
  expressive?: boolean
  libraryId: string
  serviceId: string
  revision: number
}
export interface Work extends PublicModules {
  id: string
  name: string
  appearance: Builtin
  packId: string | null
  modelSettings?: ModelSettings
  partDesign?: PartDesign
  scale: number
  shortcuts: string[]
  dialogue: Dialogue
}
export interface Studio {
  revision: number
  works: Work[]
  defaults: Record<string, string>
}
export type StudioEdit =
  | { type: 'save'; work: Work }
  | { type: 'delete'; id: string }
  | { type: 'default'; key: string; libraryId?: string }
  | { type: 'apply'; id: string; petId: PetId; revision: number; grant?: Grant; details?: boolean; dialogue?: boolean; behavior?: boolean; parts?: boolean }
  | { type: 'revoke'; petId: PetId; revision: number }
export interface StudioApi {
  author?: AuthorApi
  solo?: import('../solo/export').SoloApi
  listPacks(): Promise<Pack[]>
  listBooks(): Promise<BookSummary[]>
  loadBook(id: string): Promise<Library | null>
  saveBook(book: Book): Promise<Library>
  deleteBook(id: string): Promise<void>
  importBook(): Promise<Library | null>
  pickAudio(): Promise<string | null>
  readAudio(audio: string): Promise<ArrayBuffer>
  exportAudio(audio: string): Promise<boolean>
  discardAudio(audio: string): Promise<void>
  generate(request: Request): Promise<string>
  exportBook(id: string): Promise<string | null>
  reviewParts?(input: PartExportInput): Promise<PartReview>
  exportPack(packId: string, libraryId?: string, modules?: PublicModules, partReview?: PartApproval): Promise<string | null>
}

export const scenes: Record<Scene, string> = {
  summon: '召唤',
  head: '摸头',
  idle: '空闲',
  play: '玩耍',
  land: '落地',
}
export const voiceModes: Record<VoiceMode, string> = {
  silent: '仅文字',
  audio: '仅原音',
  tts: '仅 TTS',
  preferAudio: '优先原音',
  preferTts: '优先 TTS',
}
export const newId = () =>
  crypto.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
export const defaultStudio = (): Studio => ({ revision: 0, works: [], defaults: {} })
export const defaultDialogue = (): Dialogue => ({ voice: 'line', idleSeconds: 90 })
export const lookKey = (p: Pick<Work, 'packId' | 'appearance'>) => p.packId ?? p.appearance
export function bookId(
  p: Pick<Work, 'packId' | 'appearance' | 'dialogue'>,
  studio: Studio,
): string | undefined {
  const id = p.dialogue.libraryId ?? studio.defaults[lookKey(p)] ?? p.packId
  return !id || id === 'none' ? undefined : id
}
export const actions: Record<string, string> = actionNames
