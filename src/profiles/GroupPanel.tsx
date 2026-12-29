import { useId, useState } from 'react'
import type { PetId } from '../preview/model'
import type { Group, GroupEdit, Profile } from './model'
import './groups.css'

interface Props {
  pet: Profile
  label: string
  group?: Group
  visible: boolean
  preview?: boolean
  busy: boolean
  save: (pet: Profile, edit: GroupEdit) => Promise<void>
  summon: (id: PetId) => Promise<void>
}

export function GroupPanel({ pet, label, group, visible, preview, busy, save, summon }: Props) {
  const hint = useId()
  const [number, setNumber] = useState<string>()
  const [mode, setMode] = useState<Group['mode']>()
  const [error, setError] = useState('')
  const copies = group?.copies.length ?? 0
  const total = copies + 1
  const count = Number(number ?? Math.max(2, total))
  const valid = Number.isInteger(count) && count >= 1 && count <= 64
  const current = group?.mode ?? 'sync'
  const choice = mode ?? current
  const changed = count !== total || (count > 1 && choice !== current)
  const canSubmit = valid && (changed || (!visible && !preview))
  const action = preview && !copies ? '设置分身' : preview || visible ? '更新这组' : '召唤这组'

  function adjust(value: string) {
    setNumber(value)
    setError('')
  }

  async function compose(cancel: boolean) {
    if (busy || (cancel ? !copies : !canSubmit)) return
    setError('')
    try {
      if (cancel || changed) {
        await save(pet, { type: 'compose', count: cancel ? 1 : count, mode: cancel || count === 1 ? 'sync' : choice })
      }
    } catch {
      setError('未能修改这组精灵，请检查当前设置后重试。')
      return
    }
    setNumber(undefined)
    setMode(undefined)
    if (!cancel && !visible && !preview) await summon(pet.id)
  }

  return <section className="fairy-groups" aria-label={label + '的分身'}>
    <div className="group-heading">
      <strong title="分身与原件共用会话和记忆，退出后清除">临时分身 <b>{copies}</b></strong>
      <span aria-live="polite">{preview ? '仅预览' : visible ? '桌面上' : '已收起'} · {total} 只
        {copies > 0 && (current === 'sync' ? ' · 同步动作' : ' · 自由活动')}</span>
      {copies > 0 && <button type="button" disabled={busy} title="只留下这组的原件"
        onClick={() => void compose(true)}>取消复制</button>}
    </div>
    <form onSubmit={event => { event.preventDefault(); void compose(false) }}>
      <fieldset disabled={busy}>
        <div className="group-count">
          <button type="button" aria-label="减少一只" disabled={!valid || count <= 1}
            onClick={() => adjust(String(count - 1))}>−</button>
          <input type="number" required min={1} max={64} step={1} value={number ?? count}
            aria-label="总数（含原件）" title="每组 1–64 只，含原件" aria-describedby={hint} aria-invalid={!valid}
            onChange={e => adjust(e.target.value)} />
          <button type="button" aria-label="增加一只" disabled={!valid || count >= 64}
            onClick={() => adjust(String(count + 1))}>+</button>
        </div>
        <select aria-label="活动模式" value={choice} onChange={e => {
          setMode(e.target.value as Group['mode'])
          setError('')
        }}>
          <option value="sync">同步动作</option>
          <option value="free">自由活动</option>
        </select>
        <button type="submit" disabled={!canSubmit}>{action}</button>
      </fieldset>
      <p id={hint} role={error || !valid ? 'alert' : undefined}>
        {error || (!valid ? '请输入 1 至 64 之间的整数。' : '目标总数含原件，分身共用会话')}
      </p>
    </form>
  </section>
}
