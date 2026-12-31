import { isTauri } from '@tauri-apps/api/core'
import { useEffect, useRef, useState } from 'react'
import type { Profile } from '../../profiles/model'
import { clear, configure, read, watch, type Policy, type View } from './client'
import './affinity.css'

const limits = [
  ['cooldownSeconds', '冷却秒数', 1, 86400],
  ['cap', '好感度上限', 1, 1000],
  ['dailyCap', '每日最多增加', 1, 100],
  ['decayDays', '每隔几天减少一点', 0, 365],
] as const

function failure(error: unknown) {
  return typeof error === 'string' && /[\u4e00-\u9fff]/.test(error)
    ? error : '本机好感度记录暂不可用，其他互动不受影响。'
}

interface Props {
  pet: Profile
  onDirty?: (dirty: boolean) => void
  onBusy?: (busy: boolean) => void
}

export function AffinitySettings(props: Props) {
  return isTauri() ? <Settings key={props.pet.id} {...props} /> : null
}

function Settings({ pet, onBusy, onDirty }: Props) {
  const [view, setView] = useState<View>()
  const [draft, setDraft] = useState<Pick<View, 'revision' | 'policy'>>()
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const session = useRef({ version: 0, writing: false })
  useEffect(() => { onDirty?.(!!draft) }, [draft, onDirty])
  useEffect(() => { onBusy?.(busy) }, [busy, onBusy])

  function refresh() {
    if (session.current.writing) return
    const version = ++session.current.version
    void read(pet.id).then(value => {
      if (version !== session.current.version) return
      setView(value)
      setConfirm(false)
      setError('')
    }, err => {
      if (version === session.current.version) setError(failure(err))
    })
  }

  useEffect(() => {
    let closed = false
    let stop: (() => void) | undefined
    const current = session.current
    void watch(pet.id, () => { if (!closed) refresh() })
      .then(unlisten => { if (closed) unlisten(); else stop = unlisten })
      .catch(() => { /* The explicit refresh button remains available. */ })
    refresh()
    return () => {
      closed = true
      current.version++
      stop?.()
    }
  }, [pet.id])

  const policy = draft?.policy ?? view?.policy
  const stale = !!draft && draft.revision !== view?.revision
  const valid = policy && limits.every(([key, , min, max]) =>
    Number.isInteger(policy[key]) && policy[key] >= min && policy[key] <= max)
  function change(patch: Partial<Policy>) {
    if (!view || !policy) return
    setDraft({ revision: draft?.revision ?? view.revision, policy: { ...policy, ...patch } })
    setMessage('')
    setConfirm(false)
  }

  async function commit(reset: boolean) {
    if (!view || !policy || session.current.writing || stale || (!reset && !valid)) return
    session.current.writing = true
    const version = ++session.current.version
    setBusy(true)
    setMessage('')
    setError('')
    try {
      const next = reset ? await clear(pet.id, view.revision) : await configure(pet.id, view.revision, policy)
      if (version !== session.current.version) return
      setView(next)
      setDraft(undefined)
      setMessage(reset ? '已清除本只好感度，保留原设置。' : '已保存本只好感度设置。')
    } catch (err) {
      if (version === session.current.version) setError(failure(err))
    } finally {
      session.current.writing = false
      if (version === session.current.version) {
        setBusy(false)
        setConfirm(false)
      }
    }
  }

  return <section className="affinity-settings" aria-label="人宠好感度">
    <strong><bdi>{pet.name}</bdi> · 人宠好感度</strong>
    {error && <p role="alert">{error}</p>}
    {!view && !error && <p role="status">正在读取本机记录…</p>}
    {view && policy && <>
      <p>当前 {view.score} / {view.policy.cap} · 今日增加 {view.earnedToday} / {view.policy.dailyCap}
        {view.cooldownRemaining > 0 && ' · 刷新时还需冷却 ' + view.cooldownRemaining + ' 秒'}
      </p>
      <p>真实触摸反馈首次显示后加一点，分身与原件共用计数。仅保存在这台设备，不随角色包导出，也不影响伙伴关系。</p>
      <label><input type="checkbox" checked={policy.enabled} disabled={busy}
        onChange={event => change({ enabled: event.target.checked })} />记录我和这只精灵的长期好感度</label>
      {policy.enabled || !valid ? <>
        <div className="affinity-options">
          {limits.map(([key, label, min, max]) => <label key={key}>{label}
            <input aria-label={label} type="number" min={min} max={max} step={1} disabled={busy}
              value={Number.isFinite(policy[key]) ? policy[key] : ''}
              onChange={event => change({ [key]: event.target.valueAsNumber })} />
            <small>{min} 至 {max}</small>
          </label>)}
        </div>
        <p>从上次加分起计算衰减，填 0 可关闭。降低好感度上限会同时下调超出的分数。</p>
      </> : <p>关闭时保留已有分数，停止新增与衰减。</p>}
      {!valid && <p role="alert">请为每一项填写范围内的整数。</p>}
      {stale && <p role="alert">设置已更新，请放弃当前修改后重新编辑。</p>}
      {message && <p role="status">{message}</p>}
    </>}
    <div className="affinity-buttons">
      {draft && <>
        <button type="button" disabled={busy || stale || !valid} onClick={() => commit(false)}>保存好感度设置</button>
        <button type="button" disabled={busy} onClick={() => setDraft(undefined)}>放弃修改</button>
      </>}
      <button type="button" disabled={busy} onClick={refresh}>刷新好感度</button>
      {view && view.revision > 0 && !draft && !confirm &&
        <button type="button" disabled={busy} onClick={() => setConfirm(true)}>清除好感度</button>}
    </div>
    {confirm && <div className="affinity-buttons">
      <p>将永久清除此原件的分数、当日计数和冷却记录，保留启用状态及设置。</p>
      <button type="button" disabled={busy} onClick={() => commit(true)}>确认清除本只记录</button>
      <button type="button" disabled={busy} onClick={() => setConfirm(false)}>取消清除</button>
    </div>}
  </section>
}
