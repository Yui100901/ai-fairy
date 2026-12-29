import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import { Preview, type Pack } from './Preview'
import './wardrobe.css'

interface Installed extends Pack {
  inUse: boolean
  protection: 'active' | 'previous' | 'studio' | 'unavailable' | null
  canRemove: boolean
  lastUsedAt: number | null
}

interface Draft extends Pack {
  duplicate: boolean
  maxBytes: number
  maxPacks: number
}

interface Props {
  packId: string | null
  choose: (id: string | null) => void
  onBusy?: (value: boolean) => void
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
            原文件会保留。即使取消本次导入，移除也不会撤销。</p>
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

export function Wardrobe(props: Props) {
  return isTauri() ? <LocalWardrobe {...props} /> : null
}

function LocalWardrobe({ packId, choose, onBusy, onRenaming, onListed, onRemoved }: Props) {
  const [packs, setPacks] = useState<Installed[]>([])
  const [loaded, setLoaded] = useState(false)
  const [selected, setSelected] = useState(packId)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [action, setAction] = useState<'remove' | 'rename'>()
  const confirm = action === 'remove'
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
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
    setError('')
    setNotice('')
  }

  useEffect(() => { select(packId) }, [packId])
  const renaming = !draft && !!current && action === 'rename'
  useEffect(() => { onRenaming?.(renaming) }, [renaming, onRenaming])

  async function refresh() {
    const request = ++revision.current
    try {
      const items = await invoke<Installed[]>('list_packs')
      if (request === revision.current) {
        setPacks(items)
        setLoaded(true)
        onListed?.(items.map(item => item.packId))
      }
    } catch {
      if (request === revision.current) setError('无法读取本地形象，请重新打开设置。')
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

  async function run(job: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setError('')
    setNotice('')
    setBusy(true)
    if (confirm) setAction(undefined)
    onBusy?.(true)
    try {
      await job()
    } catch (reason) {
      if (alive.current) setError(typeof reason === 'string' ? reason : '操作未完成，请重试。')
    } finally {
      locked.current = false
      if (alive.current) {
        setBusy(false)
        onBusy?.(false)
      }
    }
  }

  function pick(kind: 'image' | 'folder' | 'native' | 'dsh') {
    void run(async () => {
      const next = await invoke<Draft | null>('preview_pack', { kind })
      if (!next) return
      if (!alive.current) return discard(next.packId)
      pending.current = next.packId
      setAction(undefined)
      setDraft(next)
    })
  }

  function finish(item: Draft, choice: 'keep' | 'wear' | 'cancel') {
    void run(async () => {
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
        if (choice === 'wear') choose(id)
        await refresh()
      }
    })
  }

  function remove(item: Installed) {
    if (item.inUse || !item.canRemove || item.packId === packId) return
    void run(async () => {
      try { await invoke<void>('delete_pack', { packId: item.packId }) }
      catch (reason) { await refresh(); throw reason }
      if (!alive.current) return
      setPacks(previous => previous.filter(p => p.packId !== item.packId))
      setSelected(packId)
      onRemoved?.(item.packId)
    })
  }

  function rename(item: Installed, name: string) {
    void run(async () => {
      await invoke<void>('rename_pack', { packId: item.packId, name })
      if (!alive.current) return
      setAction(undefined)
      setNotice('形象已重命名为“' + name + '”。')
      // The rename has committed even if reloading the sorted list fails.
      setPacks(previous => previous.map(p => p.packId === item.packId ? { ...p, displayName: name } : p))
      await refresh()
    })
  }

  function exportPack(item: Installed) {
    void run(async () => {
      const folder = await invoke<string | null>('export_pack', { packId: item.packId })
      if (alive.current) setNotice(folder === null ? '已取消导出。' : '已导出到新文件夹“' + folder + '”。')
    })
  }

  function label(item: Installed) {
    return shortId(item, packs) + ' · ' + item.displayName
  }

  return (
    <section className="wardrobe" aria-label="本地形象" aria-busy={busy}>
      <fieldset disabled={busy}>
        <div className="wardrobe-row">
          <strong>本地形象</strong>
          {!draft && (
            <div className="wardrobe-import">
              <button type="button" onClick={() => pick('native')}>选择 fairy.json</button>
              <button type="button" onClick={() => pick('folder')}>选择文件夹</button>
              <button type="button" onClick={() => pick('image')}>选择图片</button>
              <button type="button" onClick={() => pick('dsh')}>选择视频配置</button>
            </div>
          )}
        </div>
        {loaded && packs.length > 0 && <p>{packs.length} 个本地副本 · 已用 {displaySize(used)}</p>}
        {!draft && <>
          <p>可选择 AI精灵原生包 fairy.json 或包所在目录。文件夹优先识别原生包，也支持 CrossPet、AboutMe 和 dsh-pet。单图支持 PNG、WebP，视频配置请选择 *-config.json。</p>
          {packs.length > 0 &&
            <label className="wardrobe-list">已导入
              <select value={current?.packId ?? ''} onChange={event => select(event.target.value || null)}>
                <option value="">选择形象预览</option>
                {packs.map(p => <option key={p.packId} value={p.packId}>{label(p)}</option>)}
              </select>
            </label>}
        </>}
        {preview && <Preview key={(draft ? 'draft/' : 'installed/') + preview.packId}
          pack={preview} size={displaySize(preview.bytes)} />}
        {draft ? <>
          {blocked && <Cleanup key={draft.packId} items={removable} bytes={needed} full={full} remove={remove} />}
          <div className="wardrobe-actions">
            {draft.duplicate && <button type="button" disabled={!loaded || blocked}
              onClick={() => finish(draft, 'keep')}>保留两份</button>}
            <button type="button" className="primary" disabled={!loaded || blocked}
              onClick={() => finish(draft, 'wear')}>{draft.duplicate ? '用新版换装' : '导入并选用'}</button>
            <button type="button" onClick={() => finish(draft, 'cancel')}>取消导入</button>
          </div>
          <p>{draft.duplicate ? '保留两份不会改变当前选择。用新版换装后，保存设置才生效，可选回上次形象。'
            : '导入会创建本地副本。保存设置后精灵才会换装。'}</p>
        </> : current && (action === 'rename' ? <Rename key={current.packId} original={current.displayName}
          save={name => rename(current, name)} cancel={() => select(current.packId)} /> : <>
          {confirm && <p className="warning">移除“{label(current)}”的本地副本？原文件会保留，之后如需使用请重新导入。</p>}
          <div className="wardrobe-actions">
            {confirm ? <>
              <button type="button" className="remove" onClick={() => remove(current)}>确认移除</button>
              <button type="button" onClick={() => select(current.packId)}>取消</button>
            </> : <>
              {packId !== current.packId &&
                <button type="button" className="primary" onClick={() => choose(current.packId)}>选用此形象</button>}
              <button type="button" onClick={() => select(current.packId, 'rename')}>重命名</button>
              <button type="button" onClick={() => exportPack(current)}>导出角色包</button>
              {!current.inUse && current.canRemove && packId !== current.packId &&
                <button type="button" className="remove" onClick={() => select(current.packId, 'remove')}>移除副本</button>}
            </>}
          </div>
          {!confirm && <p>导出时选择目录，程序会新建子文件夹，写入 fairy.json 和本地副本的素材。如有默认台词库，也会带上该库及其语音。
            导入时缩小的图片会保留当前分辨率，原文件不变。</p>}
          <Protection pack={current} />
        </>)}
        {packId && !draft && loaded && !busy && (chosen
          ? <p className="wardrobe-note">已选 {label(chosen)}，更换后请保存设置。</p>
          : <p className="warning">未找到当前形象，请重新导入或选择内置形象。</p>)}
      </fieldset>
      {busy && <p role="status">正在处理本地形象…</p>}
      {!busy && notice && <p role="status" className="wardrobe-note">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
