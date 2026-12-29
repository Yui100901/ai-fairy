import { invoke } from '@tauri-apps/api/core'
import type { ActionId, ActionLibrary } from '../../appearance/actionProtocol'
import { onCatalogChanged, type BindingCandidate, type SourceKind } from '../../appearance/catalog'
import type { Plan } from '../../appearance/pack'
import type { ModelInfo } from '../../appearance/model3d'

export interface AuthorBinding {
  appearanceId: string
  actionId: ActionId
  /** Missing row means inherit. Explicit null suppresses this mapping. */
  candidates: BindingCandidate[] | null
}

export interface ActionDocument {
  library: ActionLibrary
  bindings: AuthorBinding[]
}

export interface Opened { document: ActionDocument; hash?: string }
export interface Header {
  sourceId: string
  kind: SourceKind | 'draft'
  version: number
  name: string
}
export interface Authors {
  revision: number
  versions: Record<string, number[]>
  active: Record<string, number>
  drafts: Header[]
  sources: Header[]
}
export interface ActionUse { kind: string; owner: string; id: string }
export interface Review {
  token: string
  sourceId: string
  version: number
  revision: number
  warnings: string[]
  affected: ActionUse[]
  dependencies: { sourceId: string; major: number; version: number; contentSha256: string }[]
}
export interface Media {
  key: string
  kind: 'still' | 'strip' | 'video'
  frameCount: number
  fps: number
  aliases: string[]
}
export interface MediaList { assets: Media[]; model?: ModelInfo; nodes: string[]; bones: string[] }
export interface PreviewRequest { appearanceId: string; actionId: ActionId }
export interface Rehearsal {
  library: ActionLibrary
  warnings: string[]
  plans: Plan[]
}

export interface AuthorApi {
  changes: typeof onCatalogChanged
  list(): Promise<Authors>
  open(id: string, draft: boolean): Promise<Opened>
  discard(id: string, expected: string): Promise<void>
  save(document: ActionDocument, expected?: string): Promise<string>
  validate(id: string, expected: string): Promise<Review>
  import(): Promise<Review | null>
  publish(token: string): Promise<number>
  users(sourceId: string): Promise<ActionUse[]>
  switch(id: string, version: number | null, revision: number): Promise<number>
  export(id: string, revision: number): Promise<string | null>
  media(packId: string): Promise<MediaList>
  rehearse(document: ActionDocument, requests: PreviewRequest[]): Promise<Rehearsal>
}

export const authorApi: AuthorApi = {
  changes: onCatalogChanged,
  list: () => invoke('action_authors'),
  open: (id, draft) => invoke('open_action_document', { id, draft }),
  discard: (id, expected) => invoke('discard_action_draft', { id, expected }),
  save: ({ library, bindings }, expected) => invoke('save_action_draft', { library, bindings, expected }),
  validate: (id, expected) => invoke('validate_action_library', { id, expected }),
  import: () => invoke('import_action_library'),
  publish: token => invoke('publish_action_library', { token }),
  users: sourceId => invoke('action_library_users', { sourceId }),
  switch: (id, version, revision) => invoke('switch_action_library', { id, version, revision }),
  export: (id, revision) => invoke('export_action_library', { id, revision }),
  media: packId => invoke('action_media', { packId }),
  rehearse: (document, requests) => invoke('rehearse_action_document', { document, requests }),
}
