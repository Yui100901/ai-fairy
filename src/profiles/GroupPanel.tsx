import { useState } from 'react'
import type { PetId } from '../preview/model'
import { petLabel, type Group, type GroupEdit, type Profile, type Snapshot } from './model'
import './groups.css'

type Target = Extract<GroupEdit, { type: 'scale' }>['target']
interface Actions {
  busy: boolean
  save: (pet: Profile, edit: GroupEdit) => Promise<void>
  summon: (id: PetId) => Promise<void>
}

export function GroupPanel({ pets, groups, open, ...actions }: Actions & {
  pets: Profile[]
  groups: Snapshot['groups']
  open: PetId[]
}) {
  const [selected, select] = useState<PetId | undefined>(pets[0]?.id)
  const pet = pets.find(p => p.id === selected)
  if (!pet) return <p role="status">目标已停用或移除，请重新打开临时分身设置。</p>
  const group = groups?.[pet.id] ?? { mode: 'sync', copies: [] }
  const visible = open.includes(pet.id)
  return <section id="fairy-groups" className={'fairy-groups ' + pet.appearance} aria-label="复制与大小">
    <p>临时分身与原件共用会话和记忆，退出后不保留。</p>
    <div className="group-heading">
      <label>选择精灵
        <select value={pet.id} disabled={actions.busy} onChange={e => select(e.target.value as PetId)}>
          {pets.map((p, index) => <option key={p.id} value={p.id}>{index + 1} · {petLabel(p, pets)}</option>)}
        </select>
      </label>
      <span role="status">{visible ? '桌面上' : '已收起'} · {group.copies.length + 1} 只
        {!!group.copies.length && (group.mode === 'sync' ? ' · 同步动作' : ' · 自由活动')}</span>
    </div>
    <GroupControls key={pet.id} pet={pet} group={group} visible={visible} {...actions} />
  </section>
}

function GroupControls({ pet, group, visible, busy, save, summon }: Actions & {
  pet: Profile
  group: Group
  visible: boolean
}) {
  const [number, setNumber] = useState<string>()
  const [mode, setMode] = useState<Group['mode']>()
  const [target, setTarget] = useState<Target>(0)
  const [size, setSize] = useState<number>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const total = group.copies.length + 1
  const count = number === undefined ? total : Number(number)
  const valid = Number.isInteger(count) && count >= 1 && count <= 64
  const choice = mode ?? group.mode
  const changed = count !== total || (count > 1 && choice !== group.mode)
  const scale = typeof target === 'number' && target > 0 ? group.copies[target - 1] : pet.scale
  const percent = size ?? Math.round((scale ?? pet.scale) * 100)
  const clear = () => { setError(''); setNotice('') }

  async function compose(cancel: boolean) {
    if (busy || (!cancel && !valid)) return
    clear()
    try {
      if (cancel || changed) {
        await save(pet, { type: 'compose', count: cancel ? 1 : count, mode: cancel || count === 1 ? 'sync' : choice })
        setTarget(0)
        setSize(undefined)
      }
    } catch {
      setError('未能修改这组精灵，请检查当前设置后重试。')
      return
    }
    setNumber(undefined)
    setMode(undefined)
    if (!cancel && !visible) await summon(pet.id)
  }

  async function applySize() {
    if (busy || scale === undefined || percent < 75 || percent > 150 || percent % 5 !== 0) return
    clear()
    try {
      await save(pet, { type: 'scale', target, percent })
      setNotice('已应用 ' + percent + '%')
    } catch {
      setError('未能保存大小，请检查当前设置后重试。')
    } finally { setSize(undefined) }
  }

  return <>
    <div className="group-options" onChange={clear}>
      <form onSubmit={event => { event.preventDefault(); void compose(false) }}>
        <fieldset disabled={busy}>
          <legend>批量召唤</legend>
          <div className="group-fields">
            <label>总数（含原件）
              <input type="number" min={1} max={64} step={1} required value={number ?? total}
                aria-invalid={!valid} onChange={e => setNumber(e.target.value)} />
            </label>
            <label>活动模式
              <select value={choice} onChange={e => setMode(e.target.value as Group['mode'])}>
                <option value="sync">同步动作</option>
                <option value="free">自由活动</option>
              </select>
            </label>
          </div>
          {valid ? <p>每组 1–64 只，共用一个桌面窗口。副本只在本次运行中保留。</p>
            : <p role="alert">请输入 1 至 64 之间的整数。</p>}
          <div className="group-buttons">
            <button type="submit" disabled={!valid || (visible && !changed)}>{visible ? '更新这组' : '召唤这组'}</button>
            <button type="button" disabled={total === 1} title="只留下这组的原件"
              onClick={() => void compose(true)}>取消复制</button>
          </div>
        </fieldset>
      </form>
      <form onSubmit={event => { event.preventDefault(); void applySize() }}>
        <fieldset disabled={busy}>
          <legend>调节大小</legend>
          <div className="group-fields">
            <label>调节范围
              <select value={target} onChange={e => {
                const value = e.target.value
                setTarget(value === 'all' || value === 'group' ? value : Number(value))
                setSize(undefined)
              }}>
                <option value="0">原件</option>
                {group.copies.map((_, i) => <option key={i} value={i + 1}>副本 {i + 1}</option>)}
                <option value="group">当前整组</option>
                <option value="all">全部已启用的精灵</option>
              </select>
            </label>
            <label>大小 · {percent}%
              <input type="range" aria-label="精灵大小" aria-valuetext={percent + '%'}
                min={75} max={150} step={5} value={percent} onChange={e => setSize(Number(e.target.value))} />
            </label>
          </div>
          <p>{target === 'all' ? '将统一所有已启用精灵的大小，包括已收起的精灵和副本。'
            : target === 'group' ? '将统一这组原件和所有副本的大小。'
              : target === 0 ? '原件大小会保存在本机。其他精灵和副本保持不变。'
                : '仅调整选中的副本。取消复制或退出后恢复。'}</p>
          <div className="group-buttons">
            <button type="submit" disabled={scale === undefined}>应用大小</button>
            <span role="status">{notice}</span>
          </div>
        </fieldset>
      </form>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
  </>
}
