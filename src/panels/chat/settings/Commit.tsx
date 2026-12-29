import { useRef, useState } from 'react'
import { petLabel, type Snapshot } from '../../../profiles/model'
import { affected, chatFailure, type ChatEdit, type ChatStatus, type ModelSettings } from './model'

export function Commit({ settings, edit, label, disabled, saved, lock }: {
  settings: ModelSettings
  edit: ChatEdit
  label: string
  disabled?: boolean
  saved: (result: Snapshot) => void
  lock: (busy: boolean) => void
}) {
  const { snapshot, save, status, readOnly } = settings
  const [review, setReview] = useState<{ edit: ChatEdit; revision: number; state?: ChatStatus }>()
  const [failure, setFailure] = useState('')
  const pending = useRef(false)
  const revision = snapshot.chat?.revision ?? 0
  const changes = affected(snapshot, edit)
  const confirming = review && review.revision === revision && JSON.stringify(review.edit) === JSON.stringify(edit)
  async function run() {
    if (pending.current || disabled || readOnly) return
    pending.current = true
    lock(true)
    setFailure('')
    try {
      if (confirming) {
        saved(await save(revision, edit))
        setReview(undefined)
      } else {
        const state = status && changes.length ? await status() : undefined
        setReview({ edit, revision, state })
      }
    } catch (error) {
      setReview(undefined)
      setFailure(chatFailure(error))
    } finally {
      lock(false)
      pending.current = false
    }
  }
  return <>
    {confirming && <div className="model-review" role="status">
      {changes.length ? <>
        <strong>将中断会话并清除原授权</strong>
        <p>{changes.map(p => petLabel(p, snapshot.pets) + (review.state?.busy.includes(p.id) ? '（正在回复）' : '')).join('、')}</p>
        <p>旧草稿与历史不会转交。直连目标需要重新授权。</p>
      </> : '本次操作不影响已有会话。'}
    </div>}
    <div className="model-actions">
      <button type="button" className="model-primary" disabled={readOnly || disabled}
        onClick={() => void run()}>{confirming ? '确认' + label : label}</button>
      {confirming && <button type="button" onClick={() => setReview(undefined)}>返回修改</button>}
    </div>
    {failure && <p role="alert">{failure}</p>}
  </>
}
