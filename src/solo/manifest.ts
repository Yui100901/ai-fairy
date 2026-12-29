import { validReference } from '../runtime/single'
import type { Builtin } from '../preview/model'
import type { Dialogue } from '../studio/model'

export const soloFeatures = ['play', 'audio', 'systemVoice', 'chat', 'memory',
  'networkVoice', 'follow', 'autoStart', 'quota', 'work'] as const
export type Feature = typeof soloFeatures[number]
export type Preset = 'offline' | 'ai' | 'full'
export type SoloFile = {
  key: string
  kind: 'json' | 'png' | 'webm' | 'mp3' | 'wav' | 'glb' | 'vrm'
  offset: number
  length: number
  sha256: string
}

export interface SoloManifest {
  format: 'ai-fairy-solo'
  version: 1
  release: string
  program: string
  edition: string
  runtime: {
    build: number; min: number; max: number
    os: 'windows' | 'linux' | 'macos'; arch: 'x64' | 'arm64'
  }
  preset: Preset
  required: Feature[]
  optional: Feature[]
  icon?: string | null
  pet: Pick<Dialogue, 'idleSeconds' | 'voice'> & {
    name: string; builtin: Builtin; scale: number; shortcuts: string[]
    pack?: string | null; appearance?: string | null; model?: string | null
    modelSettings?: string | null; actions?: string | null; bindings?: string | null; lines?: string | null
    persona?: string | null; behavior?: string | null; assets: string[]
  }
  credits: string[]
  files: SoloFile[]
}

export interface Preflight {
  sourceRevision: string
  manifestDigest: string
  payloadBytes: number
  missingOptional: Feature[]
}
export type Approval = Pick<Preflight, 'manifestDigest' | 'sourceRevision'> & { accepted: Feature[] }
export type Receipt = Pick<Preflight, 'manifestDigest' | 'payloadBytes'>

export class SoloError extends Error {
  constructor(readonly code: string, readonly path: string) {
    super((code === 'upgrade' ? '请升级独立运行时' : code) + ' · ' + path)
  }
}
function check(ok: unknown, code: string, path: string): asserts ok {
  if (!ok) throw new SoloError(code, path)
}

function object(value: unknown, path: string, fields: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value), 'invalid', path)
  for (const key of Object.keys(value)) check(fields.includes(key), 'invalid', path + '.' + key)
}
function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && !!value && value.trim() === value &&
    [...value].length <= limit && !/[<>\\\p{Cc}]|javascript:/iu.test(value)
}
const integer = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 0xffff_ffff
const member = (value: unknown, options: readonly string[]): value is string =>
  typeof value === 'string' && options.includes(value)
const mib = 1024 * 1024
const sizes = { json: 1, png: 32, webm: 16, wav: 8, mp3: 8, glb: 64, vrm: 64 }
const modules = ['pack', 'appearance', 'modelSettings', 'actions', 'bindings', 'lines', 'persona', 'behavior'] as const

// JSON.parse silently overwrites earlier keys. Tokenize quoted strings as
// whole units before visiting keys, including escaped variants of a name.
function uniqueKeys(json: string) {
  const stack: Set<string>[] = []
  for (const match of json.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]]/gu)) {
    const token = match[0]
    if (token === '{' || token === '[') stack.push(new Set())
    else if (token === '}' || token === ']') stack.pop()
    else if (/^\s*:/u.test(json.slice(match.index! + token.length))) {
      const key: string = JSON.parse(token)
      const map = stack.at(-1)
      check(map && !map.has(key), 'duplicate', '$.' + key)
      map.add(key)
    }
    check(stack.length <= 16, 'invalid', '$')
  }
}

export function presetFeatures(preset: Preset): readonly Feature[] {
  return soloFeatures.slice(0, { offline: 3, ai: 6, full: 10 }[preset])
}

export function readSolo(json: string): SoloManifest {
  check(new TextEncoder().encode(json).length <= mib, 'size', '$')
  let value: unknown
  try { value = JSON.parse(json) } catch { throw new SoloError('invalid', '$') }
  const header = value
  if (header && typeof header === 'object' && 'format' in header) {
    check(header.format === 'ai-fairy-solo', 'format', '$.format')
    check('version' in header && header.version === 1, 'upgrade', '$.version')
  } else throw new SoloError('invalid', '$')
  uniqueKeys(json)
  object(value, '$', ['format', 'version', 'release', 'program', 'edition', 'runtime',
    'preset', 'required', 'optional', 'icon', 'pet', 'credits', 'files'])
  const r = value.runtime
  object(r, '$.runtime', ['build', 'min', 'max', 'os', 'arch'])
  check(integer(r.min) && integer(r.max) && integer(r.build) && r.min === 1 &&
    r.build >= r.min && r.build <= r.max, 'upgrade', '$.runtime')
  check(member(r.os, ['windows', 'linux', 'macos']) && member(r.arch, ['x64', 'arm64']), 'target', '$.runtime')
  check(typeof value.release === 'string' && /^[a-f0-9]{32}$/u.test(value.release), 'invalid', '$.release')
  check(text(value.program, 48) && !/[:/*?"|]|\.$/u.test(value.program), 'invalid', '$.program')
  check(typeof value.edition === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/u.test(value.edition)
    && value.edition.split('.').every(v => Number(v) <= 65535), 'invalid', '$.edition')
  check(member(value.preset, ['offline', 'ai', 'full']), 'invalid', '$.preset')
  const allowed = presetFeatures(value.preset as Preset)
  const seen = new Set()
  for (const key of ['required', 'optional'] as const) {
    const items = value[key]
    check(Array.isArray(items), 'invalid', '$.' + key)
    items.forEach((f, i) => {
      check(member(f, allowed) && !seen.has(f), 'capability', '$.' + key + '[' + i + ']')
      seen.add(f)
    })
    if (key === 'required') check(items.includes('play'), 'capability', '$.required')
  }

  const p = value.pet
  object(p, '$.pet', ['name', 'builtin', 'scale', 'shortcuts', 'idleSeconds', 'voice', 'model', 'assets', ...modules])
  check(text(p.name, 12) && !p.name.includes('://') && member(p.builtin, ['codex', 'antigravity', 'dsh'])
    && typeof p.scale === 'number' && ((p.scale >= 0.75 && p.scale <= 1.5) ||
      (p.scale >= 0.5 && p.scale <= 5 && Math.round(p.scale * 20) / 20 === p.scale))
    && integer(p.idleSeconds) && (p.idleSeconds === 0 || (p.idleSeconds >= 10 && p.idleSeconds <= 3600))
    && member(p.voice, ['line', 'silent', 'audio', 'tts', 'preferAudio', 'preferTts'])
    && Array.isArray(p.shortcuts) && p.shortcuts.length <= 4 && p.shortcuts.length === new Set(p.shortcuts).size
    && p.shortcuts.every(s => typeof s === 'string' && validReference(s) || member(s, ['ball', 'snack', 'sleep', 'head', 'spin', 'jump', 'heart', 'bubble', 'star'])),
    'invalid', '$.pet')
  check(Array.isArray(value.credits) && value.credits.length <= 128 && value.credits.every(s => text(s, 2048)),
    'invalid', '$.credits')
  check(Array.isArray(value.files) && Array.isArray(p.assets) && value.files.length <= 1024 && p.assets.length <= 1024,
    'size', '$.files')
  const names = new Set<string>()
  const files = new Map<string, string>()
  let offset = 0
  value.files.forEach((file: unknown, i) => {
    const path = '$.files[' + i + ']'
    object(file, path, ['key', 'kind', 'offset', 'length', 'sha256'])
    check(typeof file.key === 'string' && /^[a-zA-Z0-9_-]{1,80}\.[a-z0-9]+$/u.test(file.key)
      && !/^(?:con|prn|aux|nul|com\d|lpt\d)\./iu.test(file.key)
      && file.key.split('.')[1] === file.kind && typeof file.kind === 'string'
      && typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(file.sha256), 'invalid', path)
    check(!names.has(file.key.toLowerCase()), 'duplicate', path)
    names.add(file.key.toLowerCase())
    check(file.offset === offset && integer(file.length) && file.length > 0 &&
      Object.hasOwn(sizes, file.kind) && file.length <= sizes[file.kind as keyof typeof sizes] * mib,
      'bounds', path)
    offset += file.length
    check(offset <= 256 * mib, 'size', path)
    files.set(file.key, file.kind)
  })
  function take(key: unknown, path: string, kinds: string[]) {
    if (key === undefined || key === null) return
    check(typeof key === 'string' && member(files.get(key), kinds), 'reference', path)
    files.delete(key)
  }
  take(value.icon, '$.icon', ['png'])
  for (const module of modules) take(p[module], '$.pet.' + module, ['json'])
  take(p.model, '$.pet.model', ['glb', 'vrm'])
  check(!!p.pack === !!p.appearance && (!p.modelSettings || p.model), 'reference', '$.pet')
  const media = [...(p.appearance || p.model ? ['png', 'webm'] : []), ...(p.lines ? ['wav', 'mp3'] : [])]
  p.assets.forEach((key, i) => {
    check(typeof key === 'string', 'invalid', '$.pet.assets')
    take(key, '$.pet.assets[' + i + ']', media)
  })
  check(!files.size, 'undeclared', '$.files')
  return value as unknown as SoloManifest
}

export function effectiveFeatures(m: SoloManifest, supported: readonly Feature[], grants: readonly Feature[]) {
  check(m.required.every(f => supported.includes(f)), 'capability', '$.required')
  return [...m.required, ...m.optional].filter(f => presetFeatures(m.preset).includes(f)
    && supported.includes(f) && (f === 'play' || f === 'audio' || grants.includes(f)))
}

export async function verifySolo(json: string, payload: Uint8Array<ArrayBuffer>): Promise<SoloManifest> {
  const manifest = readSolo(json)
  const size = manifest.files.reduce((total, file) => total + file.length, 0)
  check(size === payload.length, 'bounds', '$.files')
  for (const [i, file] of manifest.files.entries()) {
    const bytes = payload.subarray(file.offset, file.offset + file.length)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
    check(hex === file.sha256, 'digest', '$.files[' + i + '].sha256')
  }
  return manifest
}
