import { invoke } from '@tauri-apps/api/core'
import { useLayoutEffect, useRef, useState } from 'react'
import { drawActorFrame } from '../../appearance/actorFrame'
import { getFrame } from '../../appearance/frame'
import { Fairy } from '../../appearance/Fairy'
import { petLabel, type Profile } from '../../profiles/model'
import type { ChatTarget, PhotoConfirm } from './api'
import type { Destination } from './Target'
import type { ModelSettings } from './settings/model'
import { tooLong } from './useConversation'

const cell = 256
const prefix = ['data:image/png', ';base64,'].join('')
interface Preview { png: string; token?: string }

interface Props {
  group: boolean
  pet: Profile
  settings: ModelSettings
  route: Destination
  target: ChatTarget
  draft: string
  cancel(): void
  plain(text: string): void
  send(text: string, photo: PhotoConfirm): void
}

function length(png: string) {
  return Math.floor(png.replace(/=+$/, '').length * 3 / 4)
}

// Mount one renderer at a time and sample only its committed canvas. A fresh
// key for each actor prevents retaining the previous actor's renderer.
function Shoot({ actors, ready, fail }: {
  actors: Profile[]
  ready(png: string): void
  fail(reason: string): void
}) {
  const [index, advance] = useState(0)
  const [sheet] = useState(() => {
    const result = document.createElement('canvas')
    result.width = cell * actors.length
    result.height = cell
    return result
  })
  const error = useRef(false)
  const taken = useRef(-1)
  const actor = actors[index]!
  function reject(reason: string) {
    if (!reason || error.current) return
    error.current = true
    fail(reason)
  }
  useLayoutEffect(() => {
    const timer = window.setTimeout(() => reject('角色加载超时，请检查形象或三维资源。'), 20_000)
    return () => window.clearTimeout(timer)
  }, [index])

  function sample(canvas: HTMLCanvasElement) {
    if (error.current || taken.current >= index) return
    const frame = getFrame(canvas)
    if (frame?.placeholder) return
    if (frame?.fallback && !frame.flat?.stillAction) return reject('当前为替代画面，请检查角色素材后重拍。')
    taken.current = index
    try {
      const ctx = sheet.getContext('2d')
      if (!ctx) throw Error()
      drawActorFrame(ctx, canvas, index * cell, 0, cell, cell)
      const { data } = ctx.getImageData(index * cell, 0, cell, cell)
      if (!data.some((v, i) => i % 4 === 3 && v > 0)) return reject('角色画面为空，未生成照片。')
      if (index + 1 < actors.length) return advance(index + 1)
      const url = sheet.toDataURL('image/png')
      if (!url.startsWith(prefix)) return reject('无法生成 PNG 图片。')
      const png = url.slice(prefix.length)
      if (!png || length(png) > 900_000) return reject('图片为空或超过 900,000 字节。')
      ready(png)
    } catch { reject('无法读取角色画面，未发送图片。') }
  }
  return <div className="portrait-surface">
    <Fairy key={actor.id} instanceId={actor.id} appearance={actor.appearance} target="portrait" size={cell}
      revision={actor.revision} packId={actor.packId} modelSettings={actor.modelSettings ?? undefined}
      pose="idle" onPaint={sample} onModelFailure={reject}
      onNotice={(message, phase) => { if (!phase) reject(message) }} />
    <p>正在拍摄 <bdi>{actor.name}</bdi> · {index + 1}/{actors.length}</p>
  </div>
}

export function Portrait({ group, pet, settings, route, target, draft, cancel, plain, send }: Props) {
  const [permitted, permit] = useState<string[]>([])
  const [shooting, shoot] = useState(false)
  const [preview, show] = useState<Preview>()
  const [loaded, displayed] = useState(false)
  const [checking, check] = useState(false)
  const [error, report] = useState('')
  const [text, write] = useState(draft || '请点评这张照片里的造型。')
  const serial = useRef(0)
  const sent = useRef(false)
  const { pets, chat } = settings.snapshot
  const service = chat?.services.find(s => s.serviceId === target.direct?.serviceId)
  const vision = !!service?.vision && service.enabled && !!pet.chat?.authorized
  const others = group && !settings.solo ? pets.filter(p => p.enabled && p.id !== pet.id) : []
  const roster = [pet, ...others.map(p => ({ ...p, name: petLabel(p, pets) }))]
  const actors = roster.filter(p => permitted.includes(p.id))
  const canShoot = permitted.includes(pet.id) && actors.length <= 3
  useLayoutEffect(() => () => { serial.current++ }, [])
  function clear() {
    serial.current++
    show(undefined)
    displayed(false)
    check(false)
    shoot(false)
    report('')
  }
  function fail(reason: string) {
    clear()
    report(reason)
  }

  async function ready(png: string) {
    const id = ++serial.current
    shoot(false)
    if (!vision) return show({ png })
    check(true)
    try {
      const photo = { png, scope: { serviceRevision: service.revision,
        subjects: actors.map(p => ({ petId: p.id, revision: p.revision, permitted: true })) } }
      // Local native re-encode, no service request. Only the normalized
      // preview can be confirmed. The native ticket holds no image bytes.
      const result = await invoke<Preview>('preview_photo', { target, photo })
      if (serial.current === id) show(result)
    } catch {
      if (serial.current === id) {
        show({ png })
        report('本机核验失败，图片仅供查看。请检查授权、形象或服务版本后重拍。')
      }
    } finally {
      if (serial.current === id) check(false)
    }
  }

  return <section className="portrait-panel" aria-label="核对角色照片">
    <h3>{group ? '和伙伴合影' : '看看我'}</h3>
    <p>每次只拍角色，最多三只。请逐只确认素材许可涵盖拍照{vision && '和发给下方模型服务'}，用途不明时请勿勾选。</p>
    {roster.map((p, i) => <label key={p.id}>
      <input type="checkbox" checked={permitted.includes(p.id)} disabled={actors.length === 3 && !permitted.includes(p.id)}
        onChange={e => {
          clear()
          permit(e.target.checked ? [...permitted, p.id] : permitted.filter(key => key !== p.id))
        }} />已核对许可，允许 <bdi>{p.name}</bdi> 本轮出镜{i === 0 && '（本人）'}
    </label>)}
    <p>接收精灵 · <bdi>{pet.name}</bdi>　服务 · <bdi>{route.label}</bdi>　模型 · <bdi>{target.direct?.model}</bdi><br />
      <bdi>{route.url}</bdi></p>
    {!vision && <p>此服务没有声明图片能力，仅供本机观赏。</p>}
    {vision && <p>确认后仅发送本轮照片、问题与本只人设，可能产生图片和文字费用。本轮不带历史和长期记忆。</p>}
    {shooting && <Shoot actors={actors} ready={png => void ready(png)} fail={fail} />}
    {checking && <p role="status">正在本机核验照片…</p>}
    {error && <p role="alert">{error}</p>}
    {preview && <>
      <img src={prefix + preview.png} alt="本轮角色照片" onLoad={() => displayed(true)} onError={() => fail('预览失败，请重拍。')} />
      <p>出镜 · {actors.map(p => p.name).join('、')}　PNG · {actors.length * cell} × {cell} · {length(preview.png)} 字节</p>
      <label>本轮问题<textarea rows={2} value={text} onChange={e => write(e.target.value)} /></label>
    </>}
    <div className="chat-tools">
      <button onClick={() => { clear(); cancel() }}>取消</button>
      <button disabled={!canShoot || shooting || checking} onClick={() => { clear(); shoot(true) }}>
        {preview ? '重拍' : '本机拍照'}</button>
      {preview && <button onClick={() => { clear(); plain(text) }}>改写为纯文字草稿</button>}
      {vision && preview?.token && <button disabled={!loaded || !text.trim() || tooLong(text)}
        onClick={() => {
          if (!preview.token || sent.current) return
          sent.current = true
          clear()
          send(text, { png: preview.png, token: preview.token, confirmed: true })
        }}>确认发送本轮照片</button>}
    </div>
  </section>
}
