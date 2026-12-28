import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import { PackFrame } from './PackFairy'
import './wardrobe.css'

interface Pack {
  packId: string
  displayName: string
  attribution: string
  bytes: number
  actions: string[]
  warnings: string[]
  regions?: { id: 'head' | 'body' }[]
  videos?: { photo: boolean }
  inUse: boolean
}

type Draft = Omit<Pack, 'inUse'> & { preview: string }

interface Props {
  packId: string | null
  choose: (id: string | null) => void
  onBusy?: (value: boolean) => void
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

function Preview({ pack }: { pack: Pack | Draft }) {
  const [action, setAction] = useState('idle')
  const [listen, setListen] = useState(false)
  const [notice, setNotice] = useState('')
  const poses = [
    ['idle', '待机'],
    [pack.actions.includes('touched') ? 'touched' : 'happy', '摸头'],
    [pack.actions.includes('low') ? 'low' : 'tired', '低额'],
  ] as const
  return (
    <>
      <div className="wardrobe-preview">
        <div className="wardrobe-thumb" role="img" aria-label={pack.displayName + '预览'}>
          <PackFrame key={action} action={action} packId={pack.packId} size={84}
            preview={action === 'idle' && 'preview' in pack ? pack.preview : undefined}
            listen={listen} onNotice={setNotice} fallback={<span>预览不可用</span>} />
        </div>
        <div>
          <strong>{pack.displayName}</strong>
          <p>{displaySize(pack.bytes)} · {pack.actions.length} 个姿态</p>
          <div className="wardrobe-poses" role="group" aria-label="预览姿态">
            {poses.map(([id, label]) => (
              <button type="button" key={id} aria-pressed={action === id}
                onClick={() => setAction(id)}>{label}</button>
            ))}
          </div>
          {!pack.actions.includes(action) &&
            <p>没有专属动作，预览同类姿态或待机。</p>}
        </div>
      </div>
      {pack.videos && <>
        <label className="wardrobe-audio">
          <input type="checkbox" checked={listen} onChange={event => setListen(event.target.checked)} />
          试听动作音轨（仅本次预览）
        </label>
        <p>桌面精灵默认静音。无法显示透明视频时使用{pack.videos.photo ? '随包静态图' : '内置形象'}。</p>
      </>}
      {notice && <p role="status" className="wardrobe-note">{notice}</p>}
      <p>{pack.attribution || '未提供作者或授权说明'}</p>
      {pack.regions?.length ? <p>热区信息 · {pack.regions.map(area =>
        area.id === 'head' ? '头部' : '身体').join('、')}</p> : null}
      {pack.warnings.map((text, i) => <p key={i} className="warning">{text}</p>)}
    </>
  )
}

export function Wardrobe(props: Props) {
  return isTauri() ? <LocalWardrobe {...props} /> : null
}

function LocalWardrobe({ packId, choose, onBusy, onListed, onRemoved }: Props) {
  const [packs, setPacks] = useState<Pack[]>([])
  const [loaded, setLoaded] = useState(false)
  const [selected, setSelected] = useState(packId)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(false)
  const pending = useRef<string | null>(null)
  const locked = useRef(false)
  const revision = useRef(0)
  const current = packs.find(p => p.packId === selected)
  const preview = draft ?? current
  const chosen = packs.find(p => p.packId === packId)

  useEffect(() => {
    setSelected(packId)
    setConfirm(false)
  }, [packId])

  async function refresh() {
    const request = ++revision.current
    try {
      const items = await invoke<Pack[]>('list_packs')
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
    setBusy(true)
    setConfirm(false)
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

  function pick(kind: 'image' | 'folder' | 'dsh') {
    void run(async () => {
      const next = await invoke<Draft | null>('preview_pack', { kind })
      if (!next) return
      if (!alive.current) return discard(next.packId)
      pending.current = next.packId
      setDraft(next)
    })
  }

  function finish(item: Draft, install: boolean) {
    void run(async () => {
      const id = item.packId
      if (install) await invoke<void>('commit_pack', { packId: id })
      else await discard(id)
      pending.current = null
      if (!alive.current) return
      setDraft(null)
      if (install) {
        setSelected(id)
        choose(id)
        await refresh()
      }
    })
  }

  function remove(item: Pack) {
    void run(async () => {
      await invoke<void>('delete_pack', { packId: item.packId })
      if (!alive.current) return
      setPacks(previous => previous.filter(p => p.packId !== item.packId))
      setSelected(packId)
      onRemoved?.(item.packId)
    })
  }

  return (
    <section className="wardrobe" aria-label="本地形象" aria-busy={busy}>
      <fieldset disabled={busy}>
        <div className="wardrobe-row">
          <strong>本地形象</strong>
          {!draft && (
            <div className="wardrobe-row">
              <button type="button" onClick={() => pick('image')}>选择图片</button>
              <button type="button" onClick={() => pick('folder')}>选择文件夹</button>
              <button type="button" onClick={() => pick('dsh')}>选择视频配置</button>
            </div>
          )}
        </div>
        {!draft && <>
          <p>支持 PNG、WebP 和 CrossPet、AboutMe 单角色目录。dsh-pet 请选与动画目录同前缀的 *-config.json。</p>
          {packs.length > 0 &&
            <label className="wardrobe-list">已导入
              <select value={current?.packId ?? ''} onChange={event => {
                setSelected(event.target.value || null)
                setConfirm(false)
                setError('')
              }}>
                <option value="">选择形象预览</option>
                {packs.map(p => (
                  <option key={p.packId} value={p.packId}>
                    {p.displayName} · {p.packId.slice(-6)}
                  </option>
                ))}
              </select>
            </label>}
        </>}
        {preview && <Preview key={preview.packId} pack={preview} />}
        {draft ? <>
          <div className="wardrobe-actions">
            <button type="button" className="primary" onClick={() => finish(draft, true)}>导入并选用</button>
            <button type="button" onClick={() => finish(draft, false)}>取消导入</button>
          </div>
          <p>导入会创建本地副本。保存设置后精灵才会换装。</p>
        </> : current && <>
          {confirm && <p className="warning">移除“{current.displayName}”的本地副本？原文件会保留，之后无法撤销回这个副本。</p>}
          <div className="wardrobe-actions">
            {confirm ? <>
              <button type="button" className="remove" onClick={() => remove(current)}>确认移除</button>
              <button type="button" onClick={() => setConfirm(false)}>取消</button>
            </> : <>
              {packId !== current.packId &&
                <button type="button" className="primary" onClick={() => choose(current.packId)}>选用此形象</button>}
              {!current.inUse && packId !== current.packId &&
                <button type="button" className="remove" onClick={() => setConfirm(true)}>移除副本</button>}
            </>}
          </div>
          {current.inUse && <p>已绑定，暂不可移除。</p>}
        </>}
        {packId && !draft && loaded && !busy && (chosen
          ? <p className="wardrobe-note">已选 {chosen.displayName}，更换后请保存设置。</p>
          : <p className="warning">未找到当前形象，请重新导入或选择内置形象。</p>)}
      </fieldset>
      {busy && <p role="status">正在处理本地形象…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
