import { useId, useMemo } from 'react'
import { semanticId } from '../../appearance/hotspots'
import { validSpatialZones, type SpatialScene, type SpatialTarget, type SpatialVector,
  type SpatialVolume, type SpatialZone } from '../../appearance/spatial'

const labels: Record<string, string> = {
  head: '头部', crown: '头顶', 'cheek-left': '左脸颊', 'cheek-right': '右脸颊', 'ear-left': '左耳', 'ear-right': '右耳',
  'horn-left': '左角', 'horn-right': '右角', body: '身体', chest: '胸口',
  'hand-left': '左手', 'hand-right': '右手', 'arm-left': '左臂', 'arm-right': '右臂',
  'leg-left': '左腿', 'leg-right': '右腿', 'foot-left': '左脚', 'foot-right': '右脚',
  'wing-left': '左翼', 'wing-right': '右翼', tail: '尾巴', bag: '邮袋',
}
const kinds = { bone: '人形骨骼', joint: '关节', mesh: '网格', node: '节点', root: '模型根节点' }
const permissions = { touch: '触摸', grip: '抓取', prop: '道具' }

export function partName(id: string) {
  return Object.hasOwn(labels, id) ? labels[id] + ' · ' + id : id
}

function targetName(entry: SpatialTarget) {
  const suffix = entry.target.startsWith('index:') ? ' · #' + entry.target.slice(6) : ''
  return entry.kind === 'root' ? kinds.root : kinds[entry.kind] + ' · ' + entry.label + suffix
}

export function newVolume(picker: SpatialScene, target: string, offset: SpatialVector = [0, 0, 0]): SpatialVolume {
  const r = Number(picker.radius(target).toPrecision(4))
  return { shape: 'sphere', size: [r, r, r], rotation: [0, 0, 0], offset: offset.map(n => Number(n.toPrecision(6))) as SpatialVector }
}

export function bindingError(zone: SpatialZone, picker: SpatialScene) {
  const entry = picker.resolve(zone.target)
  if (!entry) return '原节点已失效，请在当前模型上重新选择。'
  if (!entry.surface && !zone.volume) return '这个节点没有控制可见网格，请添加体积。'
  if (!semanticId.test(zone.partId)) return '部位编号需要 1 至 64 个英文字母、数字、下划线或连字符。'
  if (!zone.accepts.length) return '请至少允许一种操作。'
  if (!Number.isInteger(zone.priority) || zone.priority < 0 || zone.priority > 255) return '优先级需要 0 至 255 的整数。'
  if (!validSpatialZones([zone])) return '请检查局部尺寸、偏移和角度。尺寸应大于零，角度应在 ±180° 内。'
  return ''
}

interface NumericProps {
  label: string
  value: number
  min: number
  max: number
  step?: number
  set: (value: number) => void
}

function Numeric({ label, value, min, max, step, set }: NumericProps) {
  return <label>{label}
    <input type="number" aria-label={label} value={Number.isFinite(value) ? value : ''}
      min={min} max={max} step={step ?? 'any'} onChange={e => set(e.currentTarget.valueAsNumber)} />
  </label>
}

function VolumeFields({ volume, change }: { volume: SpatialVolume; change: (value: SpatialVolume) => void }) {
  function vector(field: 'offset' | 'rotation' | 'size', names: string[]) {
    const bound = field === 'rotation' ? 180 : 1e6
    return <div className="spatial-triple">{names.map((label, index) =>
      <Numeric key={label} label={label} min={field === 'size' ? 0 : -bound} max={bound} value={volume[field][index]!}
        set={v => {
          const next: SpatialVector = [...volume[field]]
          next[index] = v
          change({ ...volume, [field]: next })
        }} />)}
    </div>
  }
  return <>
    {vector('offset', ['偏移 X', '偏移 Y', '偏移 Z'])}
    {vector('size', volume.shape === 'sphere' ? ['半径'] : volume.shape === 'capsule'
      ? ['半径', '圆柱半高'] : ['半径 X', '半径 Y', '半径 Z'])}
    {volume.shape !== 'sphere' && vector('rotation', ['旋转 X (°)', '旋转 Y (°)', '旋转 Z (°)'])}
    <small>偏移和半径使用节点局部单位。{volume.shape === 'capsule' && '胶囊沿局部 Y 轴，圆柱半高不含两端球帽。'}</small>
  </>
}

interface FieldsProps {
  partOptions?: readonly import('../interactions/parts').Part[]
  zone: SpatialZone
  picker: SpatialScene
  change: (value: SpatialZone) => void
  locked: boolean
}

export function ZoneFields({ zone, picker, change, locked, partOptions }: FieldsProps) {
  const list = useId()
  const entry = picker.resolve(zone.target)
  const targets = useMemo(() => picker.targets().map(item =>
    <option key={item.target} value={item.target}>{targetName(item)}</option>), [picker])
  const volume = zone.volume
  return <fieldset className="spatial-fields" disabled={locked}>
    <legend>{locked ? '已锁定' : '部位参数'}</legend>
    <label>部位编号<input list={list} value={zone.partId} aria-label="部位编号" maxLength={64}
      onChange={e => change({ ...zone, partId: e.target.value })} /></label>
    <datalist id={list}>
      {(partOptions ?? Object.entries(labels).map(([id, name]) => ({ id, name })))
        .map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </datalist>
    <label>绑定目标<select aria-label="绑定目标" value={entry?.target ?? zone.target} onChange={e => {
      const target = e.target.value
      const next = picker.resolve(target)!
      const volume = next.surface && !zone.volume ? undefined : newVolume(picker, target)
      change({ ...zone, target, volume })
    }}>
      {!entry && <option disabled value={zone.target}>未绑定 · {zone.target}</option>}
      {targets}
    </select></label>
    <div className="spatial-triple">
      <label>匹配方式<select aria-label="匹配方式" value={volume?.shape ?? 'surface'} onChange={e => {
        const shape = e.target.value as SpatialVolume['shape'] | 'surface'
        const next = shape === 'surface' ? undefined : { ...(volume ?? newVolume(picker, zone.target)), shape }
        change({ ...zone, volume: next })
      }}>
        <option disabled={!entry?.surface} value="surface">可见表面</option>
        <option value="sphere">球体</option><option value="ellipsoid">椭球</option><option value="capsule">胶囊</option>
      </select></label>
      <label>回退到<select aria-label="回退到" value={zone.base}
        onChange={e => change({ ...zone, base: e.target.value as SpatialZone['base'] })}>
        <option value="head">头部</option><option value="body">身体</option>
      </select></label>
      <Numeric label="优先级" min={0} max={255} step={1} value={zone.priority} set={priority => change({ ...zone, priority })} />
    </div>
    {volume && <VolumeFields volume={volume} change={volume => change({ ...zone, volume })} />}
    <div className="spatial-row">
      {(Object.keys(permissions) as SpatialZone['accepts']).map(kind => <label key={kind}>
        <input type="checkbox" checked={zone.accepts.includes(kind)} onChange={e => {
          const accepts = e.target.checked ? [...zone.accepts, kind] : zone.accepts.filter(k => k !== kind)
          change({ ...zone, accepts })
        }} />{permissions[kind]}</label>)}
    </div>
  </fieldset>
}
