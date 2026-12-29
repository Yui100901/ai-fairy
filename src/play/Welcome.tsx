import { useEffect, useRef, useState } from 'react'
import { Fairy } from '../appearance/Fairy'
import { appNames, type Patch, type Profile } from '../profiles/model'
import type { useFollow } from '../profiles/useFollow'

const key = 'ai-fairy:welcome:v7'

function finished() {
  try { return localStorage.getItem(key) === 'yes' }
  catch { return false }
}

interface Props {
  pets: Profile[]
  follow: ReturnType<typeof useFollow>
  save: (pet: Profile, patch: Patch) => Promise<void>
}

export function Welcome({ pets, follow, save }: Props) {
  const [closed, setClosed] = useState(() => finished() || pets.some(pet => pet.revision > 0))
  const [draft, setDraft] = useState(pets)
  const [startup, setStartup] = useState<boolean>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const ref = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    if (closed) return
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [closed])

  function finish() {
    try { localStorage.setItem(key, 'yes') }
    catch { /* No persistent browser storage. Dismiss for this session. */ }
    setClosed(true)
  }

  async function apply() {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      for (const pet of pets) {
        const next = draft.find(d => d.id === pet.id)!
        const patch: Patch = {}
        if (pet.mode !== next.mode) patch.mode = next.mode
        if (pet.appearance !== next.appearance) patch.appearance = next.appearance
        if (Object.keys(patch).length) await save(pet, patch)
      }
      if (startup !== undefined && startup !== follow.status?.autostart &&
          !await follow.setAutostart(startup)) {
        setError('精灵设置已保存。系统未确认登录启动，可稍后在小屋中重试。')
        return
      }
      finish()
    } catch {
      setError('有设置未能保存。已保存的选择会保留，请重试或到小屋中单独调整。')
    } finally {
      setSaving(false)
    }
  }

  if (closed) return null
  return <dialog ref={ref} className="welcome editor codex" aria-labelledby="welcome-title"
    onCancel={e => { e.preventDefault(); if (!saving) finish() }}>
    <h2 id="welcome-title">欢迎来到精灵小屋</h2>
    <p>选好出场方式和形象。跳过也能离线玩，之后可在设置中调整。</p>
    <fieldset disabled={saving}>
      {draft.map(pet => {
        const update = (patch: Patch) => setDraft(old =>
          old.map(p => p.id === pet.id ? { ...p, ...patch } : p))
        return <div className={'welcome-row ' + pet.appearance} key={pet.id}>
          <div>
            <Fairy target="welcome" instanceId={pet.id} appearance={pet.appearance} pose="idle" size={64} />
            <strong>{pet.name}</strong>
          </div>
          <div>
            <label>出场
              <select aria-label={pet.name + '出场'} value={pet.mode}
                onChange={e => update({ mode: e.target.value as Profile['mode'] })}>
                <option value="manual">手动召唤</option>
                <option value="resident">常驻桌面</option>
                <option value="follow">跟随 {appNames[pet.app]}</option>
              </select>
            </label>
            <label>形象
              <select aria-label={pet.name + '形象'} value={pet.appearance}
                onChange={e => update({ appearance: e.target.value as Profile['appearance'] })}>
                <option value="codex">白龙</option>
                <option value="antigravity">星猫</option>
              </select>
            </label>
          </div>
        </div>
      })}
      <label>登录时自动启动
        <input type="checkbox" checked={startup ?? follow.status?.autostart ?? false}
          disabled={follow.status?.autostart == null || follow.busy}
          onChange={e => setStartup(e.target.checked)} />
      </label>
    </fieldset>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="editor-actions">
      <button onClick={finish} disabled={saving}>{error ? '稍后再试' : '跳过'}</button>
      <button onClick={() => void apply()} disabled={saving}>{saving ? '保存中…' : '进入小屋'}</button>
    </div>
  </dialog>
}
