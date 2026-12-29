import { builtinLibrary } from '../../appearance/builtinLibrary'
import { useLayoutEffect, useRef, useState } from 'react'
import { validateActionLibrary, type ActionId } from '../../appearance/actionProtocol'
import { readLibrary } from '../../appearance/catalog'
import { failure, type Confirm } from '../LibraryEditor'
import type { ActionDocument, ActionUse, AuthorApi, Authors, Header, Opened, Review } from './api'
import { blankDocument, copyDocument, definitions } from './builder'

export interface Selection extends Opened {
  source: string
  kind: Header['kind']
  dirty: boolean
}
export type Check =
  | { type: 'publish' | 'import'; review: Review }
  | { type: 'switch'; id: string; version: number | null; revision: number; affected: ActionUse[] }

const initial: Authors = { revision: 0, active: {}, versions: {}, sources: [], drafts: [] }
export function versions(index: Authors, id: string) {
  return Object.hasOwn(index.versions, id) ? index.versions[id]! : []
}
export const category: Record<Header['kind'], string> = {
  builtin: '只读内置', pack: '角色包', library: '已安装', studio: '已发布', draft: '本机草稿',
}

// Both schema validation and the desktop media checks return JSON paths.
// Point to the editable cue instead of asking a creator to translate indices.
export function locate(document: ActionDocument, message: string) {
  const location = message.match(/\$\.(atoms|composites|rules|bindings)\[(\d+)\](?:\.segments\[(\d+)\](?:\.steps\[(\d+)\])?)?/)
  if (!location) return
  const [, type, raw, segment, step] = location
  const { library } = document
  const index = Number(raw)
  const binding = type === 'bindings' ? document.bindings[index] : undefined
  const item = type === 'bindings' ? library.atoms.find(a => a.id === binding?.actionId) :
    library[type as 'atoms' | 'composites' | 'rules'][index]
  if (!item) return
  const part = 'segments' in item && segment != null ? item.segments[Number(segment)] : undefined
  const cue = part && step != null ? part.steps[Number(step)] : undefined
  const name = [item.name, binding?.appearanceId, part && '第 ' + (Number(segment) + 1) + ' 段',
    cue && '步骤 ' + cue.id].filter(Boolean).join(' · ')
  return { target: item.id, segment: part?.id, step: cue?.id, appearance: binding?.appearanceId, name }
}

export function useAuthor(api: AuthorApi | undefined, confirm: Confirm) {
  const [index, setIndex] = useState(initial)
  const [file, setFile] = useState<Selection>()
  const [selected, select] = useState<ActionId>()
  const [pending, setPending] = useState<Check>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [issue, setIssue] = useState<ReturnType<typeof locate>>()
  const lock = useRef(false)
  const generation = useRef(0)
  const page = useRef(0)

  function accept(next: Selection) {
    setFile(next)
    select(definitions(next.document.library)[0]?.id)
    setPending(undefined)
    setIssue(undefined)
    setError('')
    setMessage('')
  }
  async function refresh() {
    const ticket = ++page.current
    const value = api ? await api.list() : { ...initial, sources: [
      { sourceId: 'builtin', kind: 'builtin' as const, version: builtinLibrary.revision, name: '基础动作' },
    ] }
    if (page.current === ticket) setIndex(value)
    return value
  }
  async function load(row: Header): Promise<Selection> {
    const opened = api ? await api.open(row.sourceId, row.kind === 'draft') :
      { document: { library: await readLibrary('builtin'), bindings: [] } }
    return { ...opened, source: row.sourceId, kind: row.kind, dirty: false }
  }
  async function first() {
    const ticket = ++generation.current
    const list = await refresh()
    const first = list.drafts[0] ?? list.sources.find(row => row.kind === 'builtin') ?? list.sources[0]
    if (!first) throw new Error('暂无可读取的动作库')
    const value = await load(first)
    if (ticket === generation.current) accept(value)
  }

  // Reserve the initial load ticket before this lazily loaded tab is interactive.
  // A new or selected draft must win over a slower first catalog read.
  useLayoutEffect(() => {
    let active = true
    let release: (() => void) | undefined
    const warn = (error: unknown) => { if (active) setError(failure(error)) }
    void first().catch(warn)
    api?.changes(() => {
      if (active) void refresh().catch(warn)
    }).then(stop => { if (active) release = stop; else stop() }, warn)
    return () => {
      active = false
      generation.current++
      page.current++
      release?.()
    }
    // A subscription is tied only to its desktop adapter, never to edits.
  }, [api])

  function run(action: () => Promise<string | void>) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    setMessage('')
    void action().then(text => { if (text) setMessage(text) }, reason => {
      const text = failure(reason)
      const issue = file && locate(file.document, text)
      if (issue) select(issue.target)
      setIssue(issue)
      setError(issue ? issue.name + ' · ' + text : text)
    }).finally(() => { lock.current = false; setBusy(false) })
  }
  function guard(next: () => void) {
    if (file?.dirty) confirm('要放弃本次未保存的动作修改吗？已保存的草稿仍保留。', '放弃并继续', next)
    else next()
  }
  function open(row: Header) {
    guard(() => run(async () => {
      generation.current++
      accept(await load(row))
    }))
  }

  function create(copy = false) {
    if (!api) return
    if (copy && file?.kind === 'draft') return run(async () => {
      const document = copyDocument(file.document)
      const hash = await api.save(document)
      accept({ source: document.library.id, kind: 'draft', document, hash, dirty: false })
      await refresh()
      return '已另存为本机新草稿。原库及引用保持不变。'
    })
    const make = () => {
      const document = copy && file ? copyDocument(file.document) : blankDocument()
      generation.current++
      accept({ source: document.library.id, kind: 'draft', document, dirty: true })
    }
    if (copy) make()
    else guard(make)
  }
  function editReleased() {
    if (!api || !file || file.kind !== 'studio') return
    const draft = index.drafts.find(row => row.sourceId === file.source)
    if (draft) return open(draft)
    const document = structuredClone(file.document)
    document.library.revision = (versions(index, file.source).at(-1) ?? document.library.revision) + 1
    accept({ source: file.source, kind: 'draft', document, dirty: true })
  }
  function edit(update: (document: ActionDocument) => void) {
    if (!file || file.kind !== 'draft' || !api || lock.current) return
    const document = structuredClone(file.document)
    update(document)
    document.library.revision = Math.max(document.library.revision, (versions(index, file.source).at(-1) ?? 0) + 1)
    setFile({ ...file, document, dirty: true })
    setIssue(undefined)
    setError('')
    setMessage('')
    setPending(undefined)
  }
  async function save() {
    if (!api || !file || file.kind !== 'draft') throw new Error('请先打开本机草稿')
    const last = versions(index, file.source).at(-1)
    if (!file.dirty && file.hash && (last == null || file.document.library.revision > last)) return file.hash
    const document = structuredClone(file.document)
    if (last != null && document.library.revision <= last) document.library.revision = last + 1
    const hash = await api.save(document, file.hash)
    setFile({ ...file, document, hash, dirty: false })
    await refresh()
    return hash
  }
  function preflight() {
    if (!api || !file) return
    run(async () => {
      const checked = validateActionLibrary(file.document.library)
      if (!checked.ok) {
        const diagnostic = checked.diagnostics[0]!
        throw new Error(diagnostic.path + ' · ' + diagnostic.message)
      }
      const hash = await save()
      const review = await api.validate(file.source, hash)
      if (review.revision !== index.revision) await refresh()
      setPending({ type: 'publish', review })
    })
  }
  function switchVersion(id: string, version: number | null) {
    if (!api) return
    guard(() => run(async () => {
      const affected = await api.users(id)
      setPending({ type: 'switch', id, version, affected, revision: index.revision })
    }))
  }
  function apply() {
    if (!api || !pending) return
    run(async () => {
      const switching = pending.type === 'switch'
      const id = switching ? pending.id : pending.review.sourceId
      setPending(undefined)
      if (switching) await api.switch(id, pending.version, pending.revision)
      else await api.publish(pending.review.token)
      const latest = await refresh()
      const row = latest.sources.find(row => row.sourceId === id)
      if (row) accept(await load(row))
      else await first()
      return switching ? pending.version == null ? '已下架，历史版本和引用仍保留。' : '已切换到所选历史版本。' :
        '已发布到本机，小屋动作目录已更新。'
    })
  }
  function discard() {
    if (!api || !file || file.kind !== 'draft') return
    confirm('删除本机草稿和本次未保存的修改？已发布版本保持不变。', '删除草稿', () => run(async () => {
      if (file.hash) await api.discard(file.source, file.hash)
      await first()
      return '已删除本机草稿。'
    }))
  }
  function importFile() {
    if (api) guard(() => run(async () => {
      const review = await api.import()
      if (!review) return
      if (review.revision !== index.revision) await refresh()
      setPending({ type: 'import', review })
    }))
  }
  function exportFile() {
    if (api && file) run(async () => {
      const folder = await api.export(file.source, index.revision)
      if (folder) return '已导出 ' + folder + ' / actions.json，仅含公开定义与依赖。'
    })
  }
  return { index, file, selected, select, pending, setPending, busy, message, error, issue,
    open, create, editReleased, edit, preflight, switchVersion, apply, discard, importFile, exportFile,
    reload: () => guard(() => run(first)), save: () => run(async () => {
      await save()
      return '草稿已保存到本机，正式目录保持不变。'
    }) }
}
export type Author = ReturnType<typeof useAuthor>
