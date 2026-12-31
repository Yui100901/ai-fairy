import { useEffect, useRef, useState } from 'react'
import { download } from './archive'
import { guide, sampleHead, starter } from './example'
import {
  groups, included, issue, match, mirror, pack, validHead, type Head, type Art, type Artwork, type Credit, type Grid, type Group, type Slot,
} from './kit'
import { Rehearsal } from './Rehearsal'
import { Zones } from './Zones'
import { capacity, duplicate, noteFor } from './zoneDraft'
import { layout, order } from './sequence'
import { inspect, rasterize } from './paint'
import './kit.css'

interface Props {
  onBusy?: (busy: boolean) => void
  onDirty?: (dirty: boolean) => void
  visible?: boolean
}
interface Project {
  credit: Credit
  modules: Group[]
  art: Artwork
  head?: Head
}
const initial: Project = {
  credit: { name: '', author: '', license: '' },
  modules: ['edge', 'flight'],
  art: {},
}

function NumberInput({ name, value, set, min = 0, max = 4096, step = 1 }: {
  name: string; value: number; set: (v: number) => void; min?: number; max?: number; step?: number
}) {
  return <label>{name}<input type="number" min={min} max={max} step={step} value={Number.isFinite(value) ? value : ''}
    onChange={event => set(event.target.valueAsNumber)} /></label>
}

function contact(slot: Slot) {
  if (slot.group === 'edge' || slot.key === 'ledge-climb') return 'hand'
  if (slot.key === 'ledge-hang') return 'left-hand'
  if (slot.key === 'ledge-sit') return 'sit'
  if (slot.key.startsWith('land-')) return 'ground'
  if (slot.key === 'duet-give') return 'release'
  if (slot.key === 'duet-open') return 'catch'
  return 'foot'
}

function Sheet({ slot, grid, change }: { slot: Slot; grid: Grid; change: (grid: Grid) => void }) {
  const edit = (patch: Partial<Grid>) => change({ ...grid, ...patch })
  const max = grid.columns * grid.rows - 1
  const resize = (columns: number, rows: number) => {
    const last = grid.last === max ? columns * rows - 1 : grid.last
    edit({ columns, rows, last })
  }
  let compiled
  try { compiled = order(grid) } catch { /* issue() explains invalid input below the editor. */ }
  const first = compiled ? 0 : grid.first
  const last = compiled ? compiled.length - 1 : grid.last
  const mark = grid.mark
  const hands = slot.key === 'ledge-hang'
  return <>
    <div className="kit-fields">
      <NumberInput name="列数" min={1} value={grid.columns} set={n => resize(n, grid.rows)} />
      <NumberInput name="行数" min={1} value={grid.rows} set={n => resize(grid.columns, n)} />
      <NumberInput name="帧/秒" value={grid.fps} set={fps => edit({ fps })} min={1} max={60} step={.1} />
      <NumberInput name="首帧" value={grid.first} set={first => edit({ first })} max={max} />
      <NumberInput name="末帧" value={grid.last} set={last => edit({ last })} max={max} />
    </div>
    <small>从 0 逐行编号，末帧也会播放。接点按{compiled ? `编排后的播放帧号（0–${last}）` : '原图帧号'}定位，开启后停在接点帧，红线按当前帧的可见范围定位。</small>
    <label className="fs-check"><input type="checkbox" checked={!!mark}
      onChange={e => edit({ mark: e.target.checked ? {
        id: contact(slot), frame: slot.group === 'duet' ? Math.floor((first + last) / 2) : first, x: .5, y: .9,
        ...(hands && { x: .25, y: .2, right: { x: .75, y: .2 } }),
      } : undefined })} />
      添加接点</label>
    {mark && <div className="kit-fields">
      <label>接点编号<input readOnly={!!mark.right} value={mark.id} maxLength={32} onChange={e => edit({ mark: { ...mark, id: e.target.value } })} /></label>
      <NumberInput name="接点帧" value={mark.frame} set={frame => edit({ mark: { ...mark, frame } })} min={first} max={last} />
      <NumberInput name="横坐标" value={mark.x} set={x => edit({ mark: { ...mark, x } })} max={1} step={.01} />
      <NumberInput name="纵坐标" value={mark.y} set={y => edit({ mark: { ...mark, y } })} max={1} step={.01} />
    </div>}
    {mark?.right && <div className="kit-fields">
      <NumberInput name="右手横坐标" value={mark.right.x} set={x => edit({ mark: { ...mark, right: { x, y: mark.right!.y } } })} max={1} step={.01} />
      <NumberInput name="右手纵坐标" value={mark.right.y} set={y => edit({ mark: { ...mark, right: { x: mark.right!.x, y } } })} max={1} step={.01} />
    </div>}
  </>
}

const accept = '.png,.webp'
function state(slot: Slot, art: Artwork) {
  const item = art[slot.id]
  if (issue(slot, item)) return item ? '无效' : '必需'
  if (!item) return slot.base && art[slot.base] ? '复用通用图' : '使用替代'
  if (slot.key === 'ledge-hang' && !item.grid?.mark?.right) return '缺双手接点'
  if (!item.grid || item.grid.first === item.grid.last) return '静图'
  return item.mirror ? '镜像' : '专用帧段'
}

export function InteractionKit({ onBusy, onDirty, visible = true }: Props) {
  const [project, set] = useState(initial)
  const { credit, modules, art, head } = project
  const [saved, remember] = useState(initial)
  const [history, save] = useState<Project[]>([])
  const [future, pending] = useState<Project[]>([])
  const [selected, select] = useState('core:idle')
  const [busy, wait] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const [progress, report] = useState<number>()
  useEffect(() => () => controller.current?.abort(), [])
  const [notice, say] = useState('')
  const [error, fail] = useState('')
  const [batch, propose] = useState<{ slot: Slot; file: File; checked: boolean }[]>([])
  const rows = included(modules)
  const slot = rows.find(s => s.id === selected) ?? rows[0]!
  const item = art[slot.id]
  const others = rows.filter(s => s.id !== slot.id && art[s.id])
  const reserved = others.flatMap(s => art[s.id]?.hotspots?.map(zone => zone.id) ?? [])
  const used = [...reserved, ...(item?.hotspots?.map(zone => zone.id) ?? [])]
  const mirrorFull = used.length + (item?.hotspots?.length ?? 0) > capacity
  const problem = issue(slot, item)
  const opposite = slot.side && rows.find(s => s.base === slot.base && s.side && s.side !== slot.side)
  const reuse = rows.filter(s => art[s.id] && s.id !== slot.id && (slot.group || !art[s.id]?.grid))
  const dirty = saved !== project || batch.length > 0
  useEffect(() => { onBusy?.(busy) }, [busy, onBusy])
  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])

  function edit(patch: Partial<Project>) {
    save(list => [...list.slice(-11), project])
    pending([])
    set({ ...project, ...patch })
    fail('')
    say('')
  }
  function assign(value?: Art) {
    edit({ art: { ...art, [slot.id]: value } })
  }
  async function run(task: () => Promise<void>) {
    wait(true)
    fail('')
    say('')
    try { await task() } catch (e) {
      fail(e instanceof Error ? e.message : typeof e === 'string' ? e : '操作失败，请重新选择图片。')
    } finally { wait(false) }
  }
  function suggest(files: File[]) {
    const proposals = files.flatMap(file => {
      const target = match(file)
      return target ? [{ slot: target, file, checked: false }] : []
    })
    propose(proposals)
    fail('')
    say('识别到 ' + proposals.length + ' 张，跳过 ' + (files.length - proposals.length) + ' 张。勾选后确认才会替换。')
  }
  async function confirmBatch() {
    const next = { ...art }
    const nextGroups = new Set(modules)
    const seen = new Set<string>()
    for (const row of batch.filter(r => r.checked)) {
      if (seen.has(row.slot.id)) throw Error(row.slot.name + ' · 同一动作只能勾选一张，请取消重复项。')
      seen.add(row.slot.id)
      if (row.slot.group) nextGroups.add(row.slot.group)
      next[row.slot.id] = { picture: await inspect(row.file) }
    }
    edit({ art: next, modules: [...nextGroups] })
    propose([])
    select([...seen][0]!)
    say('已绑定 ' + seen.size + ' 张静图。如需播放帧段，请为对应动作设置精灵图。')
  }

  async function generate(kind: 'template' | 'example' | 'project') {
    if (controller.current) return
    const task = controller.current = new AbortController()
    report(0)
    let result: Awaited<ReturnType<typeof download>>
    try {
      const files = kind === 'project' ? await pack(credit, modules, art, rasterize, head) : await starter(modules, kind === 'example')
      result = await download(files, 'ai-fairy-' + kind + '.zip', task.signal,
        (done, total) => report(Math.floor(done * 100 / total)))
    } finally {
      controller.current = null
      report(undefined)
    }
    if (result === 'cancelled') {
      say('已取消保存，当前修改仍保留。')
      return
    }
    if (kind === 'project') remember(project)
    say((result === 'saved' ? '已保存 ZIP。' : '已请求下载 ZIP，请确认保存。') + '解压后在「本地形象」选择 manifest.json 试装。')
  }
  return <>
    {progress !== undefined && <div className="fs-row">
      <progress aria-label="作品导出进度" value={progress} max={100} />
      <span>{progress === 100 ? '正在复核作品…' : '正在导出 ' + progress + '%'}</span>
      <button type="button" onClick={() => controller.current?.abort()}>取消导出</button>
    </div>}
    <fieldset className="kit" disabled={busy} aria-label="从待机图新建角色">
    <div className="fs-row">
      <h3 className="fs-grow">新建二维角色</h3>
      <button type="button" onClick={() => run(() => generate('template'))}>下载所选模块模板</button>
      <button type="button" onClick={() => run(() => generate('example'))}>下载芽芽示例包</button>
    </div>
    <p>先填写名称、选择一张待机图，即可导出。模板附中文图解，芽芽示例演示左右探头和轻重落地。两份下载都不会带上你的图片。</p>
    <div className="kit-fields">
      {([['name', '角色名称'], ['author', '公开署名（选填）'], ['license', '许可（选填）']] as const).map(([key, label]) =>
        <label key={key}>{label}<input maxLength={96} value={credit[key]}
          onChange={e => edit({ credit: { ...credit, [key]: e.target.value } })} /></label>)}
    </div>
    <div className="fs-row">
      {(Object.keys(groups) as Group[]).map(g => <label key={g} className="fs-check">
        <input type="checkbox" checked={modules.includes(g)} onChange={e =>
          edit({ modules: e.target.checked ? [...modules, g] : modules.filter(v => v !== g) })} />
        {groups[g]}</label>)}
    </div>
    <small>取消勾选会保留当前编辑，但不导出该组图片。可在下方逐张指定，或按清单文件名批量匹配。</small>
    <label>批量选择 PNG / WebP<input type="file" multiple accept={accept} onChange={e => {
      suggest(Array.from(e.target.files ?? []))
      e.target.value = ''
    }} /></label>
    {batch.length > 0 && <div className="as-card">
      <strong>确认使用的图片及所属模块</strong>
      {batch.map(({ file, slot: target, checked }, i) => <label className="fs-check" key={i}>
        <input type="checkbox" checked={checked} onChange={() =>
          propose(batch.map((p, j) => i === j ? { ...p, checked: !p.checked } : p))} />
        {file.name} → {target.name} {art[target.id] && '（替换）'}
      </label>)}
      <div className="fs-row">
        <button type="button" disabled={!batch.some(row => row.checked)} onClick={() => run(confirmBatch)}>确认所选匹配</button>
        <button type="button" onClick={() => { propose([]); say('') }}>取消匹配</button>
      </div>
    </div>}
    <label className="fs-check"><input type="checkbox" checked={!!head}
      onChange={e => edit({ head: e.target.checked ? sampleHead : undefined })} />设置全包头部安全区</label>
    {head && <>
      <div className="kit-fields">
        {([['x', '头部起点 X'], ['y', '头部起点 Y'], ['width', '区域宽度'], ['height', '区域高度']] as const)
          .map(([key, label]) => <NumberInput key={key} name={label} value={head[key]} min={0} max={1} step={.01}
            set={n => edit({ head: { ...head, [key]: n } })} />)}
      </div>
      <small>蓝框以整帧左上角为原点，用 0–1 的相对坐标包住待机和左右探头的整张脸。请按自己的图片校准。不设置时全身贴边。</small>
      {!validHead(head) && <p role="alert">头部安全区不能越界，宽度与高度须大于 0。</p>}
    </>}
    <div className="kit-body">
      <div className="kit-list" aria-label="待制作清单">
        {rows.map(s => <button type="button" key={s.id} aria-pressed={slot.id === s.id} onClick={() => select(s.id)}>
          {s.name}<small>{state(s, art)}</small>
        </button>)}
      </div>
      <div className="as-card">
        <strong>{slot.name} · {slot.key}.png</strong>
        <p>{guide(slot)}</p>
        <small>{slot.enter} → {slot.exit}{slot.fallback && '。缺图时尝试 ' + (slot.base ? slot.base + '、' : '') + slot.fallback + ' 和待机。'}</small>
        {slot.side && <small>左右表示{slot.group === 'edge' ? '所在屏边' : '运动朝向'}。仅在图案对称且允许翻转时使用镜像。</small>}
        <label>{item ? '替换' : '选择'}{slot.name}图片<input type="file" accept={accept} onChange={e => {
          const file = e.target.files?.[0]
          if (file) void run(async () => assign({ picture: await inspect(file) }))
          e.target.value = ''
        }} /></label>
        {reuse.length > 0 && <label>复用其他动作的图和帧段<select value="" onChange={e => {
          const source = art[e.target.value]
          if (source) assign(slot.group ? { ...source, hotspots: undefined, zoneNotes: undefined } : { picture: source.picture })
        }}>
          <option value="">选择后可独立调整</option>
          {reuse.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select></label>}
        {item && <>
          <small>{item.picture.file.name} · {item.picture.width} × {item.picture.height}{item.mirror && ' · 已镜像'}</small>
          {slot.group && <label className="fs-check"><input type="checkbox" checked={!!item.grid}
            onChange={e => assign({ ...item, grid: e.target.checked ?
              { rows: 1, columns: 1, fps: Math.max(1, slot.fps), first: 0, last: 0 } : undefined })} />
            按精灵图划分帧段</label>}
          {item.grid && <Sheet slot={slot} grid={item.grid} change={grid => assign({ ...item, grid })} />}
          {slot.key === 'ledge-hang' && !item.grid?.mark?.right &&
            <p className="fs-warning">悬挂需要双手接点。选择精灵图，重新勾选「添加接点」以设置双手。缺少接点时跳过悬挂。</p>}
          {item.grid && <label>原画顺序与停留（可选）<input placeholder="0×2 1×2 2×3" value={item.grid.sequence ?? ''}
            onChange={e => assign({ ...item, grid: { ...item.grid!, sequence: e.target.value } })} /></label>}
          {item.grid?.sequence && <small>从所选帧段取原画。接点和热区从编排后的第 0 帧算起，结束后按该阶段规则回到待机或下一动作。</small>}
          <Zones key={slot.id} slot={slot} change={assign} item={item} visible={visible} head={head && validHead(head) ? head : undefined}
            reserved={reserved} targets={others.filter(s => !issue(s, art[s.id]))} onCopy={(zone, note, id) => {
              const dest = art[id]!
              const copy = duplicate(zone, note, id, used, dest.grid ? layout(dest).first : undefined)
              const zones = dest.hotspots ?? []
              const notes = dest.zoneNotes ?? zones.map(z => noteFor(z))
              edit({ art: { ...art, [id]: { ...dest, hotspots: [...zones, copy.zone], zoneNotes: [...notes, copy.note] } } })
              say('已复制到' + others.find(s => s.id === id)!.name + '的首帧，请切换姿势校准新热区 ' + copy.zone.id + '。')
            }} />
          <div className="fs-row">
            {opposite && !art[opposite.id] && mirrorFull && <small>镜像后全包将超过 64 个热区，请先合并或删减。</small>}
            {opposite && !art[opposite.id] && <button type="button" disabled={mirrorFull} onClick={() => {
              edit({ art: { ...art, [opposite.id]: mirror(item, opposite, used) } })
              select(opposite.id)
            }}>允许镜像到{opposite.side === 'right' ? '右' : '左'}侧</button>}
            <button type="button" onClick={() => assign()}>移除本项图片</button>
          </div>
        </>}
        {problem && <p className="fs-warning">{problem}</p>}
      </div>
    </div>
    <Rehearsal visible={visible} art={Object.fromEntries(rows.map(s => [s.id, art[s.id]]))} />
    <small>仅本次编辑有效，退出前请导出。作品只含公开字段和勾选模块引用的图片，原图文件名与本机设置不会写入。静图不能标记精确接点，模型和视频请在安装后用已有精灵编辑。</small>
    <div className="fs-row">
      <button type="button" disabled={!history.length} onClick={() => {
        pending([...future, project])
        set(history.at(-1)!)
        save(history.slice(0, -1))
        say('')
        fail('')
      }}>撤销上一步</button>
      <button type="button" disabled={!future.length} onClick={() => {
        save([...history, project])
        set(future.at(-1)!)
        pending(future.slice(0, -1))
        say('')
        fail('')
      }}>重做上一步</button>
      <button type="button" className="fs-primary" disabled={!art['core:idle'] || !credit.name.trim() || batch.length > 0 || !!head && !validHead(head)}
        onClick={() => run(() => generate('project'))}>导出 v3 角色包</button>
      {error ? <p role="alert">{error}</p> : <p role="status">{busy ? '正在本地处理…' : notice}</p>}
    </div>
    </fieldset>
  </>
}
