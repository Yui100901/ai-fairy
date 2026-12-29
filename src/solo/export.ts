import type { CatalogSnapshot } from '../appearance/catalog'
import type { ModelDecision, ModelTerms } from './ModelConsent'
import type { Approval, Feature, Preflight, Receipt, SoloManifest } from './manifest'

export interface Selection {
  source: { kind: 'work' | 'pet'; id: string }
  preset?: 'offline' | 'ai' | 'full'
  program: string
  nickname: string
  edition: string
  model?: ModelDecision
  extras?: string[]
  removeUnavailable?: boolean
  lines: boolean
  audio: boolean
  persona: boolean
  behavior: boolean
}
export type IconChoice = { kind: 'default' } | { kind: 'portrait'; builtin?: string } | { kind: 'local'; token: string }
export interface Icon { token: string; png: string; transparent: boolean }
export interface Template {
  system: string
  arch: string
  build: number
  bytes: number
  capabilities: Feature[]
}
export interface Preview {
  manifest: SoloManifest
  modules: Record<string, unknown>
  excluded: string[]
  report: Preflight
  fileName: string
  icon: Icon
}
export type Phase = 'preparing' | 'writing' | 'checking'
export interface Saved {
  path: string
  bytes: number
  signed: boolean
  signature?: 'adHoc' | 'developer' | 'notarized'
  receipt: Receipt
}
export interface SoloApi {
  actions?(): Promise<CatalogSnapshot>
  template(): Promise<Template>
  icon(): Promise<Icon | null>
  terms(input: Selection): Promise<ModelTerms | null>
  review(input: Selection, icon: IconChoice): Promise<Preview>
  save(approval: Approval, progress: (phase: Phase) => void): Promise<Saved | null>
  cancel(): Promise<void>
  reveal(): Promise<void>
}
