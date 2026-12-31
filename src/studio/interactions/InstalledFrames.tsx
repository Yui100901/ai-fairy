import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { onCatalogChanged, queryCatalog, type CatalogItem } from '../../appearance/catalog'
import type { Hotspot } from '../../appearance/hotspots'
import type { Pack } from '../../wardrobe/Preview'
import { FrameEditor } from './FrameEditor'
import { builtins, installedActions, resolveMedia, type InstalledAction, type InstalledMedia } from './installedMedia'
import { copyInto, poseDraft, replacePose, reusableParts, type InstalledDraft } from './installedDraft'
import type { Part } from './parts'
import { useInstalledCanvas, type FrameEvents } from './useInstalledCanvas'
import type { ZoneNote } from './zoneDraft'

export interface InstalledFramesProps extends InstalledDraft, FrameEvents {
  pack: Pack
  petId?: string
  revision?: number | string
  partOptions?: readonly Part[]
  reservedIds?: readonly string[]
  onChange: (zones: Hotspot[], parts: Record<string, string>, notes: ZoneNote[]) => void
}

// A replacement, authorization change or catalog update retires all pending
// reads and selected captures. The parent owns the draft and undo history.
export function InstalledFrames(props: InstalledFramesProps) {
  const [catalogVersion, refresh] = useState(0)
  useEffect(() => {
    let active = true
    let unwatch: (() => void) | undefined
    void onCatalogChanged(() => { if (active) refresh(n => n + 1) }).then(close => {
      if (active) unwatch = close
      else close()
    }).catch(() => { /* Reads still carry the plan's catalog revision. */ })
    return () => { active = false; unwatch?.() }
  }, [])
  return <Library key={JSON.stringify([props.pack.packId, props.petId, props.revision, catalogVersion])} {...props} />
}

function Library(props: InstalledFramesProps) {
  const { pack, zones } = props
  const [catalog, setCatalog] = useState<CatalogItem[]>([])
  const [selected, choose] = useState('')
  const [retry, reload] = useState(0)
  const [extra, include] = useState<InstalledAction[]>([])
  const [search, report] = useState<'initial' | 'loading' | 'done'>('initial')
  const [failed, warn] = useState(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    let active = true
    void queryCatalog({ sourceId: pack.packId }).then(result => {
      if (active) setCatalog(result.items)
    }).catch(() => { if (active) warn(true) })
    return () => { active = mounted.current = false }
  }, [pack.packId])

  const listed = installedActions(pack, zones, catalog)
  const actions = [...listed, ...extra.filter(row => !listed.some(item => item.id === row.id))]
  const action = actions.find(item => item.id === selected) ?? actions[0]
  const other = actions.filter(item => item.id !== action?.id)
  async function discover() {
    report('loading')
    // Bindings-only v3 packs can supply builtin poses without publishing a
    // library. Probe metadata on request, never load any of those images here.
    const queue = builtins.filter(item => !actions.some(row => row.id === item.id))
    const found = new Set<string>()
    async function worker() {
      while (mounted.current && queue.length) {
        const row = queue.shift()!
        try {
          await resolveMedia(pack.packId, row)
          found.add(row.id)
        } catch { /* Missing, replaced or non-flat poses are not editable. */ }
      }
    }
    await Promise.all([worker(), worker()])
    if (mounted.current) {
      include(builtins.filter(item => found.has(item.id)))
      report('done')
    }
  }
  return <section className="kit-editor" aria-label="已安装形象的二维部位">
    <small>仅标定角色包的作者原画。精灵改绑素材或使用替代画面时，这些热区暂不生效。</small>
    <div className="kit-fields">
      {action && <label>标定姿势<select value={action.id} onChange={e => choose(e.target.value)}>
        {actions.map(a => <option key={a.id} value={a.id}>{a.name === a.id ? a.id : a.name + ' · ' + a.id}</option>)}
      </select></label>}
      <button type="button" disabled={search === 'loading'} onClick={discover}>
        {search === 'loading' ? '正在检查动作…' : '查找更多绑定动作'}</button>
      <button type="button" onClick={() => reload(n => n + 1)}>重新加载原画</button>
    </div>
    {failed && <small className="fs-warning">读取自定义动作目录失败，仍可编辑已列出的姿势。</small>}
    {search === 'done' && <small>额外找到 {extra.length} 个可标定姿势，仅列出具有专属二维素材的绑定。</small>}
    {action ? <Pose key={JSON.stringify([action.sourceId, action.id, retry])} action={action} targets={other} editor={props} />
      : <small>没有已列出的二维姿势。可查找此角色包的其他动作。</small>}
  </section>
}

function Pose({ action, targets, editor }: {
  action: InstalledAction; targets: InstalledAction[]; editor: InstalledFramesProps
}) {
  const { id, sourceId } = action
  const { pack: { packId } } = editor
  const [media, loaded] = useState<InstalledMedia>()
  const [problem, fail] = useState('')
  const [index, choose] = useState(0)
  const [cursor, seek] = useState(0)
  useEffect(() => {
    let active = true
    void resolveMedia(packId, { id, sourceId }).then(result => {
      if (active) loaded(result)
    }).catch(error => {
      if (active) fail(error instanceof Error ? error.message : '无法读取当前姿势，请检查已安装的素材。')
    })
    return () => { active = false }
  }, [id, sourceId, packId])
  if (!media) return <small role="status">{problem || '正在读取动作…'}</small>
  const { first, last, plan: { candidates } } = media
  const frame = Math.max(first, Math.min(cursor, last))
  return <>
    {candidates.length > 1 && <>
      <label>候选素材<select value={index} onChange={e => choose(+e.target.value)}>
        {candidates.map((item, i) => <option key={i} value={i}>{i + 1} · {item.kind === 'strip' ? '精灵图' : '静图'}
          {item.kind === 'strip' && ' · ' + (item.cut?.firstFrame ?? 0) + '–' + (item.cut?.lastFrame ?? item.frameCount - 1)}</option>)}
      </select></label>
      <small>同一姿势的所有候选共用热区。请选择各素材核对位置，只能标定共同帧段 {first}–{last}。</small>
    </>}
    {media.frameScoped && <div className="fs-row">
      <button type="button" disabled={frame === first} onClick={() => seek(frame - 1)}>前一帧</button>
      <label>原画帧 {frame} · {first}–{last}<input type="range" min={first} max={last} value={frame}
        disabled={first === last} onChange={e => seek(+e.target.value)} /></label>
      <button type="button" disabled={frame === last} onClick={() => seek(frame + 1)}>后一帧</button>
    </div>}
    <Board key={index} media={media} index={index} frame={frame} editor={editor} targets={targets} />
  </>
}

function Board({ media, index, frame, editor, targets }: {
  media: InstalledMedia; index: number; frame: number; editor: InstalledFramesProps; targets: InstalledAction[]
}) {
  const { action, first, last, frameScoped, plan } = media
  const asset = plan.candidates[index]!
  const current = poseDraft(editor, action)
  const board = useInstalledCanvas(media, asset, frame, current.zones, editor)
  const [mirror, flip] = useState(false)
  const [status, report] = useState('')
  const live = useRef(editor)
  const version = useRef(0)
  useLayoutEffect(() => { live.current = editor })
  useLayoutEffect(() => {
    report('')
    return () => { version.current++ }
  }, [frame, media])
  async function copy(zone: Hotspot, note: ZoneNote, to: string) {
    const target = targets.find(t => t.id === to)
    if (!target) return
    const token = ++version.current
    const stamp = ({ zones, parts, notes, reservedIds }: InstalledFramesProps) => JSON.stringify([zones, parts, notes, reservedIds])
    const baseline = stamp(editor)
    report('正在核对目标帧段…')
    try {
      const dest = await resolveMedia(media.packId, target)
      if (token !== version.current) return
      if (stamp(live.current) !== baseline) return report('草稿已更新，未复制。请重试。')
      const changed = copyInto(editor, mirror ? { ...zone, x: 1 - (zone.x + zone.width) } : zone, note, to,
        dest.frameScoped ? dest.first : undefined, editor.reservedIds)
      live.current.onChange(changed.zones, changed.parts, changed.notes)
      report('已复制到' + target.name + '的第 ' + dest.first + ' 帧，请切换姿势校准。')
    } catch (error) {
      if (token === version.current) report(error instanceof Error ? error.message : '目标姿势不可用，未复制。')
    }
  }
  return <>
    {!board.ready && <small role="status">{board.problem || '正在读取原画…'}</small>}
    <div hidden={!board.ready} onPointerDownCapture={board.onPointerDownCapture} onPointerUpCapture={board.onPointerUpCapture}>
      <FrameEditor canvasRef={board.canvasRef} ready={board.ready} action={action} frame={frame}
        first={first} last={last} frameScoped={frameScoped} head={plan.regions.find(r => r.id === 'head')}
        reservedIds={editor.reservedIds} partOptions={reusableParts(editor, editor.partOptions)}
        {...current} targets={targets} onCopy={copy} onChange={(zones, notes) => {
          const changed = replacePose(editor, action, zones, notes)
          editor.onChange(changed.zones, changed.parts, changed.notes)
        }} />
      {!!targets.length && current.zones.length > 0 &&
        <label><input type="checkbox" checked={mirror} onChange={e => flip(e.target.checked)} />复制到其他姿势时水平镜像</label>}
      {status && <small role="status">{status}</small>}
    </div>
  </>
}
