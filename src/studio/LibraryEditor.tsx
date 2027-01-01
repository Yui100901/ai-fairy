import { useEffect, useRef, useState } from 'react'
import { useLineAtoms } from './lineActions'
import { validReference } from '../runtime/single'
import type { Pack } from '../wardrobe/Preview'
import { LineAudio, type AudioProps, type Run } from './LineAudio'
import { lineLabel, lineStages, validCondition, actions, bookId, lookKey, newId, scenes, voiceModes, type Book, type BookSummary,
  type Library, type Line, type Scene, type Studio, type StudioApi, type Work } from './model'

export type Confirm = (question: string, yes: string, proceed: () => void) => void
export const failure = (reason: unknown) => typeof reason === 'string' ? reason :
  reason instanceof Error ? reason.message : '操作失败，请稍后重试。'

const fresh = (scene: Scene): Line => ({
  id: newId(), text: '', scene, voice: 'silent', priority: 0, weight: 1, cooldown: 0,
})

function validNumber(n: number, min: number, max: number) {
  return Number.isInteger(n) && n >= min && n <= max
}

function check(book: Book) {
  if (!book.name.trim() || [...book.name.trim()].length > 48) return '请填写 1–48 个字符的库名。'
  if (!book.lines.length) return '至少添加一句台词。'
  for (const [i, line] of book.lines.entries()) {
    const prefix = '第 ' + (i + 1) + ' 句 · ' + scenes[line.scene]
    if (!validCondition(line.scene, line)) return prefix + '的阶段或热区无效。热区编号限 1–64 位字母、数字、短横线或下划线。'
    if (!line.text.trim() || [...line.text.trim()].length > 200) return prefix + '需要 1–200 个字符。'
    if (!validNumber(line.priority, 0, 100) || !validNumber(line.weight, 1, 100) ||
      !validNumber(line.cooldown, 0, 3600)) return prefix + '的优先级、权重或冷却时间超出范围。'
  }
}

export function useLibrary(api: StudioApi | undefined, work: Work, studio: Studio,
  select: (id?: string) => void, run: Run, confirm: Confirm) {
  const [catalog, setCatalog] = useState<{ packs: Pack[]; books: BookSummary[] }>()
  const [issue, setIssue] = useState('')
  const [attempt, refresh] = useState(0)
  const [source, setSource] = useState<{ id: string; library?: Library; error?: string }>()
  const [draft, setDraft] = useState<Book>()
  const [filter, setFilter] = useState<Scene | ''>('')
  const [selected, setSelected] = useState('')
  const staged = useRef(new Set<string>())
  const packs = catalog?.packs ?? []
  const books = catalog?.books ?? []
  const id = bookId(work, studio)
  const original = work.dialogue.libraryId ?? studio.defaults[lookKey(work)]
  const missingPack = !!work.packId && !packs.some(pack => pack.packId === work.packId)
  const current = id && id === source?.id ? source : undefined
  const library = current?.library
  const book = draft ?? library
  const lines = book?.lines.filter(line => !filter || line.scene === filter) ?? []
  const line = lines.find(item => item.id === selected) ?? lines[0]
  const atoms = useLineAtoms(!!api && !!line)
  const loading = !!api && (!catalog || (!!id && !current)) && !issue
  const error = issue || (catalog && missingPack ? '找不到作品形象，请重新选择。' : '') ||
    current?.error || (current && !library && original ? '找不到指定台词库，请重新选择。' : '')

  useEffect(() => {
    if (!api) return
    let live = true
    void Promise.all([api.listPacks(), api.listBooks()]).then(([packs, books]) => {
      if (live) setCatalog({ packs, books })
    }).catch(reason => { if (live) setIssue(failure(reason)) })
    return () => { live = false }
  }, [api, attempt])

  useEffect(() => {
    if (!api || !id) return
    let live = true
    void api.loadBook(id).then(value => {
      if (live) setSource({ id, library: value ?? undefined })
    }).catch(reason => { if (live) setSource({ id, error: failure(reason) }) })
    return () => { live = false }
  }, [api, id, attempt])

  // Two copied sentences can share a staged clip. Release it only when the
  // last reference leaves the draft or the whole workspace is closed.
  useEffect(() => {
    for (const token of staged.current) {
      if (draft?.lines.some(line => line.audio === token)) continue
      staged.current.delete(token)
      void api?.discardAudio(token).catch(() => {})
    }
  }, [draft, api])
  useEffect(() => () => {
    for (const token of staged.current) void api?.discardAudio(token).catch(() => {})
    staged.current.clear()
  }, [api])

  function reset() {
    setDraft(undefined)
    setFilter('')
    setSelected('')
  }

  function switchTo(next?: string) {
    reset()
    select(next)
  }

  function adopt(value: Library) {
    const item = { id: value.id, name: value.name, count: value.lines.length,
      audioCount: new Set(value.lines.map(line => line.audio).filter(Boolean)).size }
    setCatalog({ packs, books: [...books.filter(book => book.id !== value.id), item] })
    setSource({ id: value.id, library: value })
    switchTo(value.id)
  }

  function copy(lines: Line[], name?: string) {
    const base = library?.name ?? work.name.trim()
    setDraft({ lines, name: name ?? draft?.name ?? [...base].slice(0, 45).join('') + '·副本' })
  }

  function update(patch: Partial<Line>) {
    if (!book || !line) return
    copy(book.lines.map(item => item.id === line.id ? { ...item, ...patch } : item))
    if (patch.scene && filter) setFilter(patch.scene)
    setSelected(line.id)
  }

  function add(duplicate: boolean) {
    if (!book || book.lines.length >= 256) return
    const value = duplicate && line ? { ...line, id: newId() } : fresh(filter || line?.scene || 'summon')
    copy([...book.lines, value])
    setSelected(value.id)
  }

  return {
    packsReady: !!catalog && !issue,
    hotspots: packs.find(p => p.packId === work.packId)?.hotspots,
    packs, books, loading, error, book, draft, library, lines, line, atoms, filter, setFilter, setSelected, update, add,
    reset, switchTo, invalid: draft && check(draft),
    reload: () => { setIssue(''); setCatalog(undefined); setSource(undefined); refresh(n => n + 1) },
    create: () => {
      reset()
      setDraft({ name: (work.name.trim() || '新精灵') + '的台词', lines: [fresh('summon')] })
    },
    rename: (name: string) => { if (book) copy(book.lines, name) },
    remove: () => {
      if (book && line) copy(book.lines.filter(item => item.id !== line.id))
    },
    bind: (audio?: string) => {
      if (audio) staged.current.add(audio)
      update(audio ? { audio, voice: 'audio' } : { audio, voice: line?.voice === 'audio' ? 'silent' : line?.voice })
    },
    save: () => run(async () => {
      if (!api || !draft || check(draft)) return
      const value = await api.saveBook({ name: draft.name.trim(),
        lines: draft.lines.map(item => ({ ...item, text: item.text.trim() })) })
      adopt(value)
      return '已保存独立台词库。保存作品后才会记住本次选择。'
    }),
    importBook: () => run(async () => {
      const value = await api?.importBook()
      if (!value) return
      adopt(value)
      return '已导入并选用台词库。'
    }),
    deleteBook: () => {
      if (!api || !library) return
      confirm('删除独立库“' + library.name + '”及其音频？被作品、精灵实例或形象引用的库会保留。',
        '删除台词库', () => run(async () => {
          await api.deleteBook(library.id)
          setCatalog({ packs, books: books.filter(book => book.id !== library.id) })
          setSource(undefined)
          switchTo()
          return '已删除台词库。'
        }))
    },
  }
}

export type Shelf = ReturnType<typeof useLibrary>

export function BookSelect({ shelf, work, studio }: { shelf: Shelf; work: Work; studio: Studio }) {
  const { books, packs, library, draft } = shelf
  const chosen = work.dialogue.libraryId
  const automatic = studio.defaults[lookKey(work)] ?? work.packId
  const defaultName = books.find(book => book.id === automatic)?.name
  const label = (id: string) => packs.find(pack => pack.packId === id)?.displayName ?? id.slice(-6)
  return <label>台词来源
    <select aria-label="台词来源" value={chosen ?? ''} disabled={!!draft || shelf.loading}
      onChange={event => shelf.switchTo(event.target.value || undefined)}>
      <option value="">跟随形象 · {defaultName ?? '原有互动提示'}</option>
      <option value="none">关闭自定义台词</option>
      {chosen && chosen !== 'none' && !books.some(b => b.id === chosen) &&
        <option value={chosen}>{library?.name ?? '台词库不可用'}</option>}
      {['pack-', 'lib-'].map(prefix => <optgroup key={prefix}
        label={prefix === 'pack-' ? '形象原配库' : '独立台词库'}>
        {books.filter(b => b.id.startsWith(prefix)).map(b => <option key={b.id} value={b.id}>
          {b.name} · {label(b.id)} · {b.count} 句 / {b.audioCount} 原音
        </option>)}
      </optgroup>)}
    </select>
  </label>
}

const fields = [
  ['priority', '优先级', 0, 100], ['weight', '随机权重', 1, 100], ['cooldown', '冷却秒数', 0, 3600],
] as const

export function LibraryEditor({ shelf, confirm, ...audio }: AudioProps & { shelf: Shelf; confirm: Confirm }) {
  const { book, draft, library, line, lines, filter, update } = shelf
  const options = Object.entries(scenes).map(([id, label]) => <option key={id} value={id}>{label}</option>)
  return <>
    {!draft && <div className="fs-row">
      <button className="fs-primary" onClick={shelf.create}>新建台词库</button>
      {audio.api && <button onClick={shelf.importBook}>导入台词库</button>}
      {library?.id.startsWith('lib-') && <button className="fs-danger" onClick={shelf.deleteBook}>删除独立库</button>}
    </div>}
    {!book ? <p>新建台词，或从本机导入 lines.json。未设置的场景继续使用原有互动提示。</p> : <>
      <div className="fs-fields">
        <label>台词库名称<input value={book.name} onChange={event => shelf.rename(event.target.value)} /></label>
        <label>筛选场景<select aria-label="筛选场景" value={filter} onChange={event => {
          shelf.setFilter(event.target.value as Scene | '')
          shelf.setSelected('')
        }}><option value="">全部场景</option>{options}</select></label>
      </div>
      <div className="fs-row">
        <select className="fs-grow" aria-label="选择台词" value={line?.id ?? ''}
          onChange={event => shelf.setSelected(event.target.value)}>
          {!lines.length && <option value="">还没有台词</option>}
          {lines.map(item => <option key={item.id} value={item.id}>
          {book.lines.indexOf(item) + 1} · {lineLabel(item)} · {item.text || '待输入'}
          </option>)}
        </select>
        <button disabled={book.lines.length >= 256} onClick={() => shelf.add(false)}>添加一句</button>
        {line && <>
          <button disabled={book.lines.length >= 256} onClick={() => shelf.add(true)}>复制</button>
          <button onClick={() => confirm('移除当前台词？另存前原库不受影响。', '移除台词', shelf.remove)}>移除</button>
        </>}
      </div>
      <p>{book.lines.length} / 256 句 · {library || !draft ? '编辑后另存独立副本，原库保持不变。' : '保存后可供多份作品共用。'}</p>
      {line && <>
        <label>心理表现的台词标签<input readOnly value={line.id} onFocus={e=>e.target.select()} /></label>
        <label>台词正文
          <textarea rows={2} placeholder="写下这只精灵会说的话" value={line.text}
            onChange={event => update({ text: event.target.value })} />
        </label>
        <div className="fs-fields fs-three">
          <label>触发场景<select aria-label="触发场景" value={line.scene}
            onChange={event => update({ scene: event.target.value as Scene, stage: undefined, hotspot: undefined })}>{options}</select></label>
          <label>对应动作<select aria-label="对应动作" value={line.action ?? ''}
            onChange={event => update({ action: event.target.value || undefined })}>
            <option value="">场景默认</option>
            {Object.entries(actions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            {line.action && validReference(line.action) && !shelf.atoms?.has(line.action) &&
              <option value={line.action}>{shelf.atoms ? '不可用，将用场景默认' : '读取中'} · {line.action}</option>}
            {shelf.atoms && <optgroup label="动作库单宠原子">
              {[...shelf.atoms].filter(([id, item]) => item.sourceKind !== 'builtin' || id === line.action)
                .map(([id, item]) => <option key={id} value={id}>{item.name} · {id}</option>)}
            </optgroup>}
          </select></label>
          <label>本句语音<select aria-label="本句语音" value={line.voice}
            onChange={event => update({ voice: event.target.value as Line['voice'] })}>
            {Object.entries(voiceModes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
        </div>
        {line.scene !== 'summon' && <div className="fs-fields">
          <label>互动阶段<select aria-label="互动阶段" value={line.stage ?? ''} onChange={e => {
            const stage = (e.target.value || undefined) as Line['stage']
            update({ stage, hotspot: validCondition(line.scene, { stage, hotspot: 'id' }) ? line.hotspot : undefined })
          }}>
            <option value="">场景通用</option>
            {Object.entries(lineStages).filter(([, [scene]]) => scene === line.scene).map(([key, [, name]]) =>
              <option key={key} value={key}>{name}</option>)}
          </select></label>
          {validCondition(line.scene, { stage: line.stage, hotspot: 'id' }) && <label>触摸热区编号（可选）
            <input aria-label="触摸热区编号" maxLength={64} list="line-hotspots" placeholder="例如 ear-left" value={line.hotspot ?? ''}
              onChange={e => update({ hotspot: e.target.value || undefined })} />
            <datalist id="line-hotspots">{shelf.hotspots?.filter(h => h.accepts.includes('touch') || h.accepts.includes('grip')).map(h =>
              <option key={h.id} value={h.id}>{h.action}</option>)}</datalist>
          </label>}
        </div>}
        {(line.stage || line.hotspot) && <p>优先匹配互动阶段和热区。拖放、睡醒与连续互动保留当前身体动作。仅文字无需语音服务。</p>}
        <details>
          <summary>触发规则 · 优先级 {line.priority || 0} / 权重 {line.weight || 0} / 冷却 {line.cooldown || 0} 秒</summary>
          <p>优先选未冷却的最高级台词。同级按权重随机，有其他候选时避免连说两次。</p>
          <div className="fs-fields fs-three">
            {fields.map(([key, label, min, max]) => <label key={key}>{label}（{min}–{max}）
              <input aria-label={label} type="number" min={min} max={max} step={1}
                value={Number.isFinite(line[key]) ? line[key] : ''}
                onChange={event => update({ [key]: event.target.valueAsNumber })} />
            </label>)}
          </div>
        </details>
        {line.voice === 'audio' && !line.audio && <p className="fs-warning">缺少原音，这句将只显示文字。</p>}
        <LineAudio {...audio} line={line} bind={shelf.bind} />
      </>}
    </>}
  </>
}
