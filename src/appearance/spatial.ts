import { semanticId } from './hotspots'

export type SpatialVector = [number, number, number]
export interface SpatialVolume {
  shape: 'sphere' | 'ellipsoid' | 'capsule'
  offset: SpatialVector
  rotation: SpatialVector
  size: SpatialVector
}

export interface SpatialZone {
  id: string
  partId: string
  target: string
  base: 'head' | 'body'
  priority: number
  accepts: ('touch' | 'prop' | 'grip')[]
  volume?: SpatialVolume
}

// No renderer objects, URLs or pixel data cross the appearance boundary.
// The desktop sees a read-only query. Authoring is only available on Scene.
export interface SpatialPick {
  target: string
  local: SpatialVector
  root: SpatialVector
  via: 'skin' | 'surface' | 'volume'
  zone?: SpatialZone
}

export interface SpatialProbe {
  pick(u: number, v: number, zones: readonly SpatialZone[]): SpatialPick | undefined
}

export interface SpatialTarget {
  target: string
  label: string
  kind: 'bone' | 'joint' | 'mesh' | 'node' | 'root'
  surface: boolean
}

export interface SpatialPoint { x: number; y: number }
export interface SpatialGuide {
  joints: { target: string; point: SpatialPoint; parent?: SpatialPoint }[]
  center?: SpatialPoint
  outlines: SpatialPoint[][]
}

export interface SpatialScene extends SpatialProbe {
  targets(): readonly SpatialTarget[]
  resolve(target: string): SpatialTarget | undefined
  suggest(): SpatialZone[]
  radius(target: string): number
  guide(target: string, volume?: SpatialVolume, skeleton?: boolean): SpatialGuide
}

const fields = new Set(['id', 'partId', 'target', 'base', 'priority', 'accepts', 'volume'])
const volumeFields = new Set(['shape', 'offset', 'rotation', 'size'])

export function validSpatialTarget(target: string) {
  if (target === 'root' || /^bone:[A-Za-z][A-Za-z0-9]{0,95}$/.test(target)) return true
  if (/^index:(0|[1-9]\d{0,3})$/.test(target)) return Number(target.slice(6)) < 2048
  if (!target.startsWith('node:')) return false
  const name = target.slice(5)
  return !!name && name.length <= 192 && [...name].length <= 96 && name.trim() === name && !/[\p{Cc}\p{Cs}]/u.test(name)
}

function vector(value: unknown, bound: number, positive = false) {
  return Array.isArray(value) && value.length === 3 && [0, 1, 2].every(i =>
    Number.isFinite(value[i]) && Math.abs(value[i]) <= bound && (!positive || value[i] > 0))
}

function validVolume(volume: SpatialVolume) {
  return !!volume && typeof volume === 'object' && Object.keys(volume).every(key => volumeFields.has(key))
    && ['sphere', 'ellipsoid', 'capsule'].includes(volume.shape)
    && vector(volume.offset, 1e6) && vector(volume.rotation, 180) && vector(volume.size, 1e6, true)
}

export function validSpatialZones(value: unknown): value is SpatialZone[] {
  if (!Array.isArray(value) || value.length > 64) return false
  const ids = new Set<string>()
  for (const zone of value as SpatialZone[]) {
    if (!zone || typeof zone !== 'object' || Object.keys(zone).some(key => !fields.has(key))
      || typeof zone.id !== 'string' || !semanticId.test(zone.id) || ids.has(zone.id)
      || typeof zone.partId !== 'string' || !semanticId.test(zone.partId)
      || typeof zone.target !== 'string' || !validSpatialTarget(zone.target)
      || !['head', 'body'].includes(zone.base)
      || !Number.isInteger(zone.priority) || zone.priority < 0 || zone.priority > 255
      || !Array.isArray(zone.accepts) || !zone.accepts.length || zone.accepts.length > 3
      || new Set(zone.accepts).size !== zone.accepts.length
      || Array.from(zone.accepts).some(kind => !['touch', 'prop', 'grip'].includes(kind))
      || (zone.volume === undefined ? zone.target === 'root' : !validVolume(zone.volume))) return false
    ids.add(zone.id)
  }
  return true
}
