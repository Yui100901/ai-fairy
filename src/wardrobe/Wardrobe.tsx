import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import { Preview, type Pack, type PublicModules } from './Preview'
import { DisplayOptions } from '../appearance/DisplayOptions'
import type { ModelSettings } from '../appearance/model3d'
import './wardrobe.css'

interface Installed extends Pack {
  inUse: boolean
  protection: 'active' | 'previous' | 'studio' | 'unavailable' | null
  canRemove: boolean
  lastUsedAt: number | null
  defaultLibraryId?: string | null
}

interface Draft extends Pack {
  duplicate: boolean
  maxBytes: number
  maxPacks: number
}

interface Props {
  displaySettings?: ModelSettings
  changeDisplay?: (settings?: ModelSettings) => void
  packId: string | null
  choose: (id: string | null) => void
  creating?: boolean
  onStatus?: (message: string) => void
  onRenaming?: (value: boolean) => void
  onListed?: (ids: string[]) => void
  onRemoved?: (id: string) => void
}

function discard(packId: string) {
  return invoke<void>('cancel_pack', { packId })
}

function displaySize(bytes: number) {
  return bytes < 1024 * 1024
    ? Math.ceil(bytes / 1024) + ' KiB'
    : (bytes / 1024 / 1024).toFixed(1) + ' MiB'
}

function shortId(item: Installed, items: Installed[]) {
  const suffix = item.packId.slice(-6)
  return items.some(p => p.packId !== item.packId && p.packId.endsWith(suffix)) ? item.packId : suffix
}

const keepDesigns = '每只精灵的部位标定和规则会保留。可在「部位互动 → 管理部位设计」单独清理。'

function Cleanup({ items, bytes, full, remove }: {
  items: Installed[]
  bytes: number
  full: boolean
  remove: (item: Installed) => void
}) {
  const [pendingId, setPendingId] = useState<string | null>(null)
  const ordered = [...items].sort((a, b) =>
    (a.lastUsedAt ?? Infinity) - (b.lastUsedAt ?? Infinity) || a.packId.localeCompare(b.packId))
  const candidate = items.find(p => p.packId === pendingId)
  return (
    <div className="wardrobe-cleanup" role="group" aria-label="释放形象空间">
      <strong>本地形象空间不足</strong>
      <p>{full && '已达到数量上限，需移除至少一份。'}
        {bytes > 0 && '还需释放 ' + displaySize(bytes) + '。'}预览已保留，不会自动清理。</p>
      {ordered.length > 0 ? <>
        <p>按上次选用或导入时间从早到晚排列。只列出未绑定、无需撤销且与本次导入不同名的副本。</p>
        <ul>
          {ordered.map(item => <li key={item.packId} className="wardrobe-row">
            <span>{item.displayName} · {shortId(item, items)}
              <small>{displaySize(item.bytes)} · {item.lastUsedAt === null ? '时间未知' :
                new Date(item.lastUsedAt).toLocaleDateString('zh-CN')}</small>
            </span>
            <button type="button" className="remove" onClick={() => setPendingId(item.packId)}
              aria-label={'清理 ' + item.displayName + ' ' + shortId(item, items)}>清理</button>
          </li>)}
        </ul>
        {candidate && <>
          <p className="warning">移除“{candidate.displayName} · {shortId(candidate, items)}”的本地副本？
            原文件会保留。即使取消本次导入，移除也不会撤销。{keepDesigns}</p>
          <div className="wardrobe-actions">
            <button type="button" className="remove" onClick={() => {
              setPendingId(null)
              remove(candidate)
            }}>确认清理此副本</button>
            <button type="button" onClick={() => setPendingId(null)}>不清理</button>
          </div>
        </>}
      </> : <p>没有可直接清理的副本。请取消导入，检查其他精灵的绑定和上次形象。</p>}
    </div>
  )
}

function Protection({ pack }: { pack: Installed }) {
  if (pack.protection === 'studio') return <p>精灵作品、台词或默认库还在使用此包。请先在工作台解除引用。</p>
  if (pack.protection === 'unavailable') return <p>配置不可用，已暂停清理。</p>
  if (pack.protection === 'previous') return <p>此副本保留用于撤销。请在原精灵上选用另一款内置形象并保存，更新上次形象后再移除。</p>
  if (pack.inUse) return <p>正在使用。先给绑定的精灵换装并保存，再选择另一款内置形象保存，即可解除撤销保护。</p>
  return pack.canRemove ? null : <p>副本目录包含异常文件，已暂停移除。</p>
}

function Rename({ original, save, cancel }: {
  original: string
  save: (name: string) => void
  cancel: () => void
}) {
  const [draft, setDraft] = useState(original)
  const name = draft.trim()
  // Match the native Unicode character limit. HTML maxlength counts UTF-16 units.
  const valid = /[^\s\p{Cf}]/u.test(name) && !/\p{Cc}/u.test(draft) && [...name].length <= 96
  const changed = valid && name !== original
  return <>
    <label className="wardrobe-list">形象名称
      <input autoFocus value={draft} aria-invalid={!valid} onChange={e => setDraft(e.target.value)}
        onKeyDown={event => {
          // This control lives inside the profile form. Never submit the nickname
          // or close the whole editor when accepting or dismissing the rename.
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter') {
            event.preventDefault()
            if (changed) save(name)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            cancel()
          }
        }} />
    </label>
    {valid ? <p>只更改本地形象名称，立即生效。精灵昵称和原文件保持不变。</p>
      : <p role="alert">请输入 1–96 个可见字符。</p>}
    <div className="wardrobe-actions">
      <button type="button" className="primary" disabled={!changed} onClick={() => save(name)}>保存名称</button>
      <button type="button" onClick={cancel}>取消重命名</button>
    </div>
  </>
}

function Sharing({ pack, save }: {
  pack: Installed
  save: (libraryId: string, modules: PublicModules) => void
}) {
  const original = pack.lineCount ? pack.packId : 'none'
  const custom = pack.defaultLibraryId
  const [libraryId, setLibrary] = useState(original)
  const [persona, setPersona] = useState(!!pack.persona)
  const [behavior, setBehavior] = useState(!!pack.behavior)
  const conflict = behavior && libraryId === 'none' &&
    Object.values(pack.behavior?.events ?? {}).some(rule => rule.lineIds?.length)
  const modules: PublicModules = {}
  if (persona && pack.persona) modules.persona = pack.persona
  if (behavior && pack.behavior) modules.behavior = pack.behavior
  return <div role="group" aria-label="分享内容">
    {(pack.lineCount || (custom && custom !== 'none')) && <label className="wardrobe-list">分享台词与语音
      <select value={libraryId} onChange={e => setLibrary(e.target.value)}>
        <option value="none">不含台词</option>
        {pack.lineCount && <option value={pack.packId}>原配库 · {pack.lineCount} 句</option>}
        {custom && custom !== original && custom !== 'none' && <option value={custom}>本地指定的默认库</option>}
      </select>
    </label>}
    <div className="wardrobe-actions">
      {pack.persona && <label className="wardrobe-audio">
        <input type="checkbox" checked={persona} onChange={e => setPersona(e.target.checked)} />公开人设
      </label>}
      {pack.behavior && <label className="wardrobe-audio">
        <input type="checkbox" checked={behavior} onChange={e => setBehavior(e.target.checked)} />作者行为
      </label>}
    </div>
    <p>新建子文件夹，写入 manifest.json、appearance.json 与本地副本的素材
      {libraryId !== 'none' && '、lines.json 与引用的语音'}
      {persona && '、persona.json'}{behavior && '、behavior.json'}。不含精灵私有设置、模型和记忆。</p>
    {conflict && <p role="alert">作者行为引用了台词，请选择匹配的库或取消分享行为。</p>}
    <div className="wardrobe-actions">
      <button type="button" disabled={conflict} onClick={() => save(libraryId, modules)}>导出角色包</button>
    </div>
  </div>
}

export function Wardrobe(props: Props) {
  return isTauri() ? <LocalWardrobe {...props} /> : null
}

function LocalWardrobe({ displaySettings, changeDisplay, packId, choose, creating, onStatus, onRenaming, onListed, onRemoved }: Props) {
  const [packs, setPacks] = useState<Installed[]>([])
  const [loaded, setLoaded] = useState(false)
  const [selected, setSelected] = useState(packId)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [action, setAction] = useState<'remove' | 'rename'>()
  const confirm = action === 'remove'
  const [notice, setNotice] = useState('')
  const [error, setError] = useState<{ message: string; location: 'picker' | 'details' }>()
  const pickerAlert = useRef<HTMLParagraphElement>(null)
  const [status, setStatus] = useState('')
  const busy = !!status
  const alive = useRef(false)
  const pending = useRef<string | null>(null)
  const locked = useRef(false)
  const revision = useRef(0)
  const current = packs.find(p => p.packId === selected)
  const preview = draft ?? current
  const chosen = packs.find(p => p.packId === packId)
  const used = packs.reduce((sum, p) => sum + p.bytes, 0)
  const needed = draft ? Math.max(0, used + draft.bytes - draft.maxBytes) : 0
  const full = !!draft && packs.length >= draft.maxPacks
  const blocked = needed > 0 || full
  const removable = packs.filter(p => !p.inUse && p.canRemove && p.packId !== packId &&
    p.displayName !== draft?.displayName)

  function select(id: string | null, action?: 'remove' | 'rename') {
    setSelected(id)
    setAction(action)
    setError(undefined)
    setNotice('')
  }

  useEffect(() => { select(packId) }, [packId])
  const renaming = !draft && !!current && action === 'rename'
  useEffect(() => { onRenaming?.(renaming) }, [renaming, onRenaming])

  function report(message: string) {
    setStatus(message)
    onStatus?.(message)
  }

  async function refresh() {
    if (!alive.current) return
    if (locked.current) report('正在刷新本地形象…')
    const request = ++revision.current
    try {
      const items = await invoke<Installed[]>('list_packs')
      if (request === revision.current) {
        setPacks(items)
        setLoaded(true)
        onListed?.(items.map(item => item.packId))
      }
    } catch {
      if (request === revision.current) setError({ message: '无法读取本地形象，请重新打开设置。', location: 'details' })
    }
  }

  useEffect(() => {
    alive.current = true
    void refresh()
    return () => {
      alive.current = false
      revision.current++
      if (pending.current) void discard(pending.current).catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (error?.location === 'picker') pickerAlert.current?.scrollIntoView?.({ block: 'nearest' })
  }, [error])

  async function run(message: string, job: () => Promise<void>, location: 'picker' | 'details' = 'details') {
    if (locked.current) return
    locked.current = true
    setError(undefined)
    setNotice('')
    report(message)
    if (confirm) setAction(undefined)
    try {
      await job()
    } catch (reason) {
      if (alive.current) setError({ message: typeof reason === 'string' ? reason : '操作未完成，请重试。', location })
    } finally {
      locked.current = false
      if (alive.current) report('')
    }
  }

  function pick(kind: 'model' | 'image' | 'folder' | 'native' | 'dsh') {
    // The native picker and preflight share one request, with no intermediate events.
    void run(creating ? '正在选择或检查本地形象，初始形象尚未更换。' : '正在选择或检查本地形象，当前形象尚未更换。', async () => {
      const next = await invoke<Draft | null>('preview_pack', { kind })
      if (!next) return
      if (!alive.current) return discard(next.packId)
      pending.current = next.packId
      setAction(undefined)
      setDraft(next)
    }, 'picker')
  }

  function finish(item: Draft, choice: 'keep' | 'wear' | 'cancel') {
    const message = choice === 'cancel' ? '正在取消导入…'
      : choice === 'keep' ? '正在安装本地副本，当前选择保持不变。'
      : creating ? '正在安装并选用初始形象，仍需确认创建。' : '正在安装并选用形象，保存设置后生效。'
    void run(message, async () => {
      const id = item.packId
      if (choice === 'cancel') await discard(id)
      else {
        if (!loaded || blocked) return
        try { await invoke<void>('commit_pack', { packId: id }) }
        catch (reason) { await refresh(); throw reason }
      }
      pending.current = null
      if (!alive.current) return
      setDraft(null)
      if (choice !== 'cancel') {
        setSelected(id)
        if (choice === 'wear') {
          choose(id)
          // The creation wizard replaces this picker and rechecks installed packs.
          if (creating) return
        } else if (creating) setNotice('已安装本地副本，初始形象保持不变。')
        await refresh()
      }
    })
  }

  function remove(item: Installed) {
    if (item.inUse || !item.canRemove || item.packId === packId) return
    void run(draft ? '正在清理本地副本…' : '正在移除本地副本…', async () => {
      try { await invoke<void>('delete_pack', { packId: item.packId }) }
      catch (reason) { await refresh(); throw reason }
      if (!alive.current) return
      setPacks(previous => previous.filter(p => p.packId !== item.packId))
      setSelected(packId)
      onRemoved?.(item.packId)
    })
  }

  function rename(item: Installed, name: string) {
    void run('正在重命名本地形象…', async () => {
      await invoke<void>('rename_pack', { packId: item.packId, name })
      if (!alive.current) return
      setAction(undefined)
      setNotice('形象已重命名为“' + name + '”。')
      // The rename has committed even if reloading the sorted list fails.
      setPacks(previous => previous.map(p => p.packId === item.packId ? { ...p, displayName: name } : p))
      await refresh()
    })
  }

  function exportPack(item: Installed, libraryId: string, modules: PublicModules) {
    void run('正在选择导出位置或导出角色包…', async () => {
      const folder = await invoke<string | null>('export_pack', { packId: item.packId, libraryId, modules })
      if (alive.current) setNotice(folder === null ? '已取消导出。' : '已导出到新文件夹“' + folder + '”。')
    })
  }

  function label(item: Installed) {
    return shortId(item, packs) + ' · ' + item.displayName
  }

  return (
    <section className="wardrobe" aria-label="本地形象">
      <fieldset disabled={busy} aria-busy={busy}>
        <div className="wardrobe-row">
          <strong>本地形象</strong>
          {!draft && (
            <div className="wardrobe-import">
              <button type="button" className="wardrobe-import-primary" onClick={() => pick('native')}>选择 manifest.json</button>
              <button type="button" className="wardrobe-import-primary" onClick={() => pick('folder')}>选择文件夹</button>
              <button type="button" onClick={() => pick('image')}>选择图片</button>
              <button type="button" onClick={() => pick('model')}>选择 GLB / VRM</button>
              <button type="button" onClick={() => pick('dsh')}>选择视频配置</button>
            </div>
          )}
        </div>
        {error?.location === 'picker' && <p role="alert" ref={pickerAlert}>{error.message}</p>}
        {loaded && packs.length > 0 && <p>{packs.length} 个本地副本 · 已用 {displaySize(used)}</p>}
        {!draft && <>
          <p>简单 2D 图片通常更省资源，3D 模型可能增加 GPU 和电量消耗。</p>
          <p>可选择 manifest.json 或包所在目录。也可转换 CrossPet、AboutMe 和 dsh-pet。模型支持自包含的 GLB 和 VRM 1.0，无需封面。单图支持 PNG、WebP，视频配置请选择 *-config.json。</p>
          {packs.length > 0 &&
            <label className="wardrobe-list">已导入
              <select value={current?.packId ?? ''} onChange={event => select(event.target.value || null)}>
                <option value="">选择形象预览</option>
                {packs.map(p => <option key={p.packId} value={p.packId}>{label(p)}</option>)}
              </select>
            </label>}
        </>}
        {preview && <Preview key={(draft ? 'draft/' : 'installed/') + preview.packId}
          pack={preview} size={displaySize(preview.bytes)}
          display={!draft && packId === preview.packId ? displaySettings : undefined} />}
        {!draft && current?.model && current === chosen && changeDisplay && !action && <>
          <DisplayOptions pack={current} settings={displaySettings} change={changeDisplay} />
          <p>显示设置只用于这只精灵，保存设置后生效。预览按钮仅临时切换画面。</p>
        </>}
        {draft ? <>
          {blocked && <Cleanup key={draft.packId} items={removable} bytes={needed} full={full} remove={remove} />}
          <div className="wardrobe-actions">
            <button type="button" disabled={!loaded || blocked}
              onClick={() => finish(draft, 'keep')}>{draft.duplicate ? '保留两份' : '仅安装'}</button>
            <button type="button" className="primary" disabled={!loaded || blocked}
              onClick={() => finish(draft, 'wear')}>{draft.duplicate && !creating ? '用新版换装' : '导入并选用'}</button>
            <button type="button" onClick={() => finish(draft, 'cancel')}>取消导入</button>
          </div>
          <p>{creating ? '安装会保留本地副本。选用后返回创建表单，确认创建前不会新增精灵。'
            : draft.duplicate ? '保留两份不会改变当前选择。用新版换装后，保存设置才生效，可选回上次形象。'
            : '导入会创建本地副本。保存设置后精灵才会换装。'}</p>
        </> : current && (action === 'rename' ? <Rename key={current.packId} original={current.displayName}
          save={name => rename(current, name)} cancel={() => select(current.packId)} /> : <>
          {confirm && <p className="warning">移除“{label(current)}”的本地副本？原文件会保留，之后如需使用请重新导入。{keepDesigns}</p>}
          <div className="wardrobe-actions">
            {confirm ? <>
              <button type="button" className="remove" onClick={() => remove(current)}>确认移除</button>
              <button type="button" onClick={() => select(current.packId)}>取消</button>
            </> : <>
              {packId !== current.packId &&
                <button type="button" className="primary" onClick={() => choose(current.packId)}>选用此形象</button>}
              {!creating && <button type="button" onClick={() => select(current.packId, 'rename')}>重命名</button>}
              {!creating && !current.inUse && current.canRemove && packId !== current.packId &&
                <button type="button" className="remove" onClick={() => select(current.packId, 'remove')}>移除副本</button>}
            </>}
          </div>
          {!creating && !confirm && !current.model && <Sharing pack={current} key={current.packId} save={(library, modules) => exportPack(current, library, modules)} />}
          {!creating && <Protection pack={current} />}
        </>)}
        {packId && !draft && loaded && !busy && (chosen
          ? <p className="wardrobe-note">已选 {label(chosen)}{creating ? '。' : '，更换后请保存设置。'}</p>
          : <p className="warning">未找到当前形象，请重新导入或选择内置形象。</p>)}
      </fieldset>
      {!onStatus && busy && <p role="status">{status}</p>}
      {!busy && notice && <p role="status" className="wardrobe-note">{notice}</p>}
      {error?.location === 'details' && <p role="alert">{error.message}</p>}
    </section>
  )
}
