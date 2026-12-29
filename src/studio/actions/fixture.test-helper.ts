import { vi } from 'vitest'
import { builtinLibrary } from '../../appearance/builtinLibrary'
import { readLibrary } from '../../appearance/catalog'
import type { ActionDocument, AuthorApi, Authors, Header } from './api'

export function mockAuthor() {
  const index: Authors = { revision: 7, active: {}, versions: {}, drafts: [], sources: [
    { name: '基本动作', version: builtinLibrary.revision, sourceId: 'builtin', kind: 'builtin' },
  ] }
  let draft: ActionDocument | undefined
  const archive: ActionDocument[] = []
  const affected = [{ kind: 'instance', owner: 'pet-codex', id: 'bite' }]
  function header(doc: ActionDocument, kind: Header['kind']): Header {
    return { name: doc.library.name!, version: doc.library.revision, sourceId: doc.library.id, kind }
  }
  function swap(id: string, version: number | null) {
    index.sources = index.sources.filter(row => row.sourceId !== id)
    if (version === null) delete index.active[id]
    else {
      index.active[id] = version
      index.sources.push(header(archive[version - 1]!, 'studio'))
    }
    return ++index.revision
  }
  const api = {
    changes: vi.fn<AuthorApi['changes']>(async () => () => {}),
    list: vi.fn(async () => structuredClone(index)),
    open: vi.fn<AuthorApi['open']>(async (id, saved) => {
      if (saved) return { document: structuredClone(draft!), hash: 'saved' }
      if (id === 'builtin') return { document: { library: await readLibrary('builtin'), bindings: [] } }
      return { document: structuredClone(archive[index.active[id]! - 1]!) }
    }),
    save: vi.fn<AuthorApi['save']>(async document => {
      draft = structuredClone(document)
      index.drafts = [header(draft, 'draft')]
      return 'saved'
    }),
    media: vi.fn<AuthorApi['media']>(async id => id === 'pack-fox' ? {
      nodes: [], bones: [], assets: [{ key: 'cookie', kind: 'strip', frameCount: 24, fps: 20, aliases: ['playing'] }],
    } : { nodes: ['hand'], bones: [], assets: [], model: {
      type: 'glb', assetId: 0, view: { yaw: 0, zoom: 1, x: 0, y: 0 }, clips: {}, expressions: [],
      animations: [{ name: 'Bite', duration: .9 }],
    } }),
    rehearse: vi.fn<AuthorApi['rehearse']>(async doc => ({ library: doc.library, plans: [], warnings: [] })),
    validate: vi.fn<AuthorApi['validate']>(async sourceId => ({
      sourceId, revision: index.revision, version: draft!.library.revision, token: 'approval', warnings: [], affected,
      dependencies: [{ sourceId: 'builtin', major: 1, version: builtinLibrary.revision, contentSha256: 'snapshot' }],
    })),
    publish: vi.fn<AuthorApi['publish']>(async () => {
      const { id, revision } = draft!.library
      archive.push(structuredClone(draft!))
      ;(index.versions[id] ??= []).push(revision)
      return swap(id, revision)
    }),
    switch: vi.fn<AuthorApi['switch']>(async (id, version) => swap(id, version)),
    users: vi.fn<AuthorApi['users']>(async () => affected),
    discard: vi.fn<AuthorApi['discard']>(async () => { draft = undefined; index.drafts = [] }),
    import: vi.fn<AuthorApi['import']>(async () => null),
    export: vi.fn<AuthorApi['export']>(async () => 'tea'),
  } satisfies AuthorApi
  return { api, index, draft: () => draft!, archive }
}
