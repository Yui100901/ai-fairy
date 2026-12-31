import type { SpatialZone } from './spatial'

export interface Part {
  id: string
  name: string
  base: 'head' | 'body'
  parent?: string
  opposite?: string
}

export type PartGesture = 'tap' | 'double' | 'hold' | 'stroke' | 'tickle' | 'repeat' | 'grip' | 'release' | 'prop'
export type PartEmotion = 'joy' | 'sadness' | 'anger' | 'fear' | 'surprise' | 'curiosity' | 'affection' |
  'jealousy' | 'embarrassment' | 'boredom'
export type PartStage = 'head' | 'clingy' | 'soothed' | 'body' | 'curious' | 'weary' | 'upset' |
  'angry' | 'lift' | 'long' | 'swing' | 'shake' | 'release'

export interface PartRule {
  id: string
  partId: string
  gesture: PartGesture
  disabled?: boolean
  stage?: PartStage
  whenEmotion?: PartEmotion
  priority?: number
  weight?: number
  cooldownMs?: number
  action?: string
  line?: string
  lineId?: string
  emotion?: PartEmotion
}

// Public v3 author data. A profile's local rules override one (partId,
// gesture) group at a time. Omitting that group follows the author.
export interface Interactions {
  parts?: Part[]
  zones?: Record<string, string>
  spatial?: SpatialZone[]
  rules?: PartRule[]
}

export interface PartDesign {
  packId: string
  hotspots?: import('./hotspots').Hotspot[]
  replaceSpatial?: boolean
  interactions: Interactions
  notes?: Record<string, { source: 'author' | 'manual' | 'offline' | 'ai'; locked: boolean }>
}
