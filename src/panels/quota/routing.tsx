import { useEffect, useState } from 'react'
import { isPetId, type PetId } from '../../preview/model'
import { appNames, petLabel, type Profile } from '../../profiles/model'
import { isRuntime, sourceNames, type SourceId, type QuotaApi } from '../../quota/api'
import { forget } from '../../quota/history'

const key = 'fairy.quota.routing.v2'
type Choice = SourceId | 'off'
type Preferences = { selected: Partial<Record<PetId, Choice>>; disabled: SourceId[] }
function known(value: unknown): value is SourceId {
  return typeof value === 'string' && Object.hasOwn(sourceNames, value)
}
function preferences(): Preferences {
  const selected: Preferences['selected'] = {}
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
    for (const [id, value] of Object.entries(saved?.selected ?? {})) {
      if (!isPetId(id)) continue
      if (value === 'off' || (known(value) && value !== 'dsh')) selected[id] = value
    }
    if (Array.isArray(saved?.disabled)) return { selected, disabled: saved.disabled.filter(known) }
  } catch { /* Use automatic defaults if WebView storage is unavailable. */ }
  return { selected, disabled: [] }
}

export function useRouting(api: QuotaApi | undefined, pets: Profile[], ready: boolean, open: PetId[],
  epochs: Partial<Record<PetId, number>>, roster?: Profile[]) {
  const [pref, set] = useState(preferences)
  const [available, found] = useState<SourceId[]>([])
  const [epoch, retry] = useState(0)
  const [failed, warn] = useState(false)
  const wallet = pets.some(p => p.runtime === 'dsh' && p.dshEnabled && p.dshBalance)
  const visible = open.length > 0
  useEffect(() => {
    if (!api?.sources || !ready) return
    let closed = false
    let pending = false
    let last = -Infinity
    const check = async () => {
      if (pending || !api.sources || (document.hidden && !visible) || Date.now() - last < 5000) return
      pending = true
      last = Date.now()
      try {
        const result = [...new Set((await api.sources()).filter(known))]
        if (!closed) found(result)
      } catch {
        if (!closed) found([])
      } finally { pending = false }
    }
    void check()
    const timer = window.setInterval(check, 30_000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      closed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [api, ready, epoch, epochs, visible, wallet])

  useEffect(() => {
    if (!ready || !roster || !api?.sources) return
    const ids = new Set(roster.map(p => p.id))
    const selected = Object.entries(pref.selected).filter(([id]) => ids.has(id))
    if (selected.length !== Object.keys(pref.selected).length) {
      save({ ...pref, selected: Object.fromEntries(selected) })
    }
  }, [ready, roster, api, pref])

  if (!api?.sources) return
  function save(next: Preferences) {
    set(next)
    try { localStorage.setItem(key, JSON.stringify(next)); warn(false) } catch { warn(true) }
  }
  const candidates = ready ? available.filter(id => id !== 'dsh' || wallet) : []
  function source(pet: Profile) {
    const selected = pref.selected[pet.id] ?? pet.runtime
    if (selected === 'unbound' || selected === 'off' || !candidates.includes(selected) || pref.disabled.includes(selected)) return
    if (selected === 'dsh' && (pet.runtime !== 'dsh' || !pet.dshEnabled || !pet.dshBalance)) return
    return selected
  }
  const active = candidates.filter(id => !pref.disabled.includes(id) &&
    (!isRuntime(id) || pets.some(p => source(p) === id)))
  function toggle(id: SourceId) {
    const disabled = pref.disabled.includes(id)
      ? pref.disabled.filter(x => x !== id) : [...pref.disabled, id]
    if (id === 'codex' && disabled.includes(id)) forget()
    save({ ...pref, disabled })
  }
  function select(id: PetId, value: string) {
    const selected = { ...pref.selected }
    if (value === 'off' || (known(value) && value !== 'dsh')) selected[id] = value
    else delete selected[id]
    save({ ...pref, selected })
  }
  return { source, candidates, active, open, epoch, pref, failed, toggle, select, retry: () => retry(n => n + 1) }
}
export type Routing = NonNullable<ReturnType<typeof useRouting>>

export function QuotaSettings({ routing, pets }: {routing: Routing; pets: Profile[]}) {
  const { candidates, pref } = routing
  return <details className="balance-settings">
    <summary>额度来源与显示</summary>
    <p>只改变精灵显示的额度，不影响聊天和关联启动。可用来源自动查询，关闭来源可停止查询。</p>
    <div className="balance-choices">
      {pets.map(pet => {
        const value = pref.selected[pet.id] ?? ''
        const options: SourceId[] = candidates.filter(id => id !== 'dsh')
        const label = petLabel(pet, pets)
        return <label key={pet.id}>{label}
          <select aria-label={label + '的额度来源'} value={value}
            onChange={e => routing.select(pet.id, e.target.value)}>
            <option value="">跟随聊天绑定 · {appNames[pet.runtime]}</option>
            {value && value !== 'off' && !options.includes(value) &&
              <option value={value}>{sourceNames[value]}（等待可用）</option>}
            {options.map(id => <option key={id} value={id}>{sourceNames[id]}</option>)}
            <option value="off">隐藏</option>
          </select>
        </label>
      })}
    </div>
    <div className="balance-choices">
      {candidates.map(id => <label key={id}><input type="checkbox"
        checked={!pref.disabled.includes(id)} onChange={() => routing.toggle(id)}/>{sourceNames[id]}</label>)}
      <button onClick={routing.retry}>重新检测额度</button>
    </div>
    {routing.failed && <p role="alert">无法保存额度偏好，本次调整仅在本次运行中有效。</p>}
    <p>登录官方工具或配置来源后可重新检测。Claude Code 需要配置状态行，千问使用百炼 CLI，智谱和 Z.ai 需要各自的 Coding Plan 密钥。</p>
  </details>
}
