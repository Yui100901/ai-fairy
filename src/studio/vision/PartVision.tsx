import { isTauri } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import type { Profile } from '../../profiles/model'
import type { ChatConfig } from '../../panels/chat/binding'
import { destination } from '../../panels/chat/Target'
import { annotate, cancel, preview, type Draft, type Review, type Scope, type VisionCandidate, type VisionFrame } from './client'
import { describe, failure, pngUrl, poseOf, sample } from './frames'
import { Compare } from './Compare'
import './vision.css'

export type { VisionCandidate, VisionFrame } from './client'

interface Props {
  pet: Profile
  chat?: ChatConfig
  /** Change this whenever the editable image, current pose or draft changes. */
  revision: number | string
  frames: readonly VisionFrame[]
  partName?: (id: string) => string | undefined
  /** Only add reviewed drafts. A non-flat item is a projection for 3D review. */
  onApply: (candidates: VisionCandidate[]) => void
}

export function PartVision({ pet, chat, revision, frames, ...editor }: Props) {
  const route = destination(pet, chat)
  const service = chat?.services.find(s => s.serviceId === route.target.direct?.serviceId)
  const unavailable = !isTauri() ? '请在桌面小屋中使用此功能。'
    : !service?.enabled || !service.vision || route.error || !route.url
      ? '可在对话设置中选择支持图片输入的直连语言模型。'
      : !pet.chat?.authorized ? '请先在对话设置中为这只精灵授权所选模型。'
      : frames.length === 0 ? '请先选取干净的角色帧或三维视角。' : undefined
  const scope = { target: route.target, revision: pet.revision, serviceRevision: service?.revision ?? 0 }
  // Changing the original, target or draft also tears down in-flight work.
  // Re-rendering with equivalent capture callbacks must not do so.
  const key = JSON.stringify([scope, revision, pet.packId, route.url, frames.map(poseOf)])
  return <section aria-label="AI 辅助标注" className="part-vision">
    <strong>AI 辅助标注</strong>
    {unavailable ? <p>{unavailable}仍可离线识别和手动编辑。</p>
      : <Session key={key} scope={scope} frames={frames} {...editor}
        recipient={<>
          <p><bdi>{pet.name}</bdi> · <bdi>{route.label}</bdi> · <bdi>{route.target.direct?.model}</bdi></p>
          <p><bdi>{route.url}</bdi></p>
        </>} />}
  </section>
}

function discard(token: string | undefined) {
  if (token) void cancel(token).catch(() => {})
}

function Session({ scope, recipient, frames, ...editor }: Pick<Props, 'frames' | 'partName' | 'onApply'> & {
  scope: Scope
  recipient: React.ReactNode
}) {
  const [selected, setSelected] = useState<number[]>([])
  const [review, setReview] = useState<Review>()
  const [draft, setDraft] = useState<Draft>()
  const [busy, setBusy] = useState(false)
  const [permitted, setPermitted] = useState(false)
  const [error, setError] = useState('')
  const round = useRef({ generation: 0, token: undefined as string | undefined })
  const chosen = frames.filter((_, index) => selected.includes(index))
  useEffect(() => {
    const session = round.current
    return () => {
      session.generation++
      discard(session.token)
    }
  }, [])

  function reset() {
    round.current.generation++
    discard(round.current.token)
    round.current.token = undefined
    setReview(undefined)
    setDraft(undefined)
    setBusy(false)
    setPermitted(false)
    setError('')
  }

  async function prepare() {
    if (busy || !chosen.length || chosen.length > 4) return
    const generation = ++round.current.generation
    setBusy(true)
    setError('')
    try {
      const captures = []
      for (const frame of chosen) {
        captures.push(await sample(frame))
        if (generation !== round.current.generation) return
      }
      const next = await preview(scope, captures)
      if (generation !== round.current.generation) return discard(next.token)
      round.current.token = next.token
      setReview(next)
    } catch (err) {
      if (generation === round.current.generation) setError(failure(err))
    } finally {
      if (generation === round.current.generation) setBusy(false)
    }
  }

  async function send() {
    if (busy || !review || !permitted || round.current.token !== review.token) return
    const generation = ++round.current.generation
    setBusy(true)
    try {
      const result = await annotate(review)
      if (generation === round.current.generation) {
        round.current.token = undefined
        setDraft(result)
      }
    } catch (err) {
      if (generation === round.current.generation) {
        reset()
        setError(failure(err))
      }
    } finally {
      if (generation === round.current.generation) setBusy(false)
    }
  }

  if (review && draft) return <Compare {...editor} frames={chosen} images={review.images}
    draft={draft} reset={reset} />
  return <>
    {recipient}
    {!review ? <>
      <p>选择 1 至 4 张画面。本地预览期间不会向模型发图。</p>
      <div className="pv-options">
        {frames.map((frame, i) => <label key={i}>
          <input type="checkbox" checked={selected.includes(i)}
            disabled={busy || (selected.length >= 4 && !selected.includes(i))}
            onChange={e => setSelected(e.target.checked ? [...selected, i] : selected.filter(n => n !== i))} />
          {describe(frame)}
        </label>)}
      </div>
    </> : <>
      <p>仅发送以下 {review.images.length} 张图片及标注指令，不附带聊天记录、记忆或原始模型。模型服务可能按图片与文字用量收费。</p>
      <div className="pv-options">
        {review.images.map((image, i) => <figure key={i}>
          <img src={pngUrl(image)} alt={'待发送画面 ' + (i + 1)} />
          <figcaption>{describe(chosen[i]!)}</figcaption>
        </figure>)}
      </div>
      <label><input type="checkbox" checked={permitted} disabled={busy}
        onChange={e => setPermitted(e.target.checked)} />
        我已核对素材许可，可将所选画面发送给此服务
      </label>
    </>}
    {busy && <p role="status">{review ? '正在标注，取消后将忽略回包，已发送的图片无法收回。' : '正在本地净化图片…'}</p>}
    {error && <p role="alert">{error}仍可手动编辑。</p>}
    <div className="pv-options">
      {!review ? <button type="button" disabled={busy || !chosen.length} onClick={prepare}>本地预览</button>
        : <button type="button" disabled={!permitted || busy} onClick={send}>确认仅发送本轮</button>}
      {(review || busy) && <button type="button" onClick={reset}>取消标注</button>}
    </div>
  </>
}
