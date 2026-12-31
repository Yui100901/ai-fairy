import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { traitKeys, type Trait } from '../psychology/config'
import { readPsychology, type Snapshot } from '../psychology/repository'
import type { Preferences } from '../social/model'
import type { Profile } from './model'

const labels: Record<Trait, string> = {
  extraversion: '外向', courage: '勇气', curiosity: '好奇', friendliness: '友善',
  activity: '活跃', sensitivity: '敏感', attachment: '依恋', mischief: '调皮',
}

export interface PsychologyPanelProps {
  pet: Profile
  mode: 'traits' | 'debug'
  visible: boolean
  onBusy: (busy: boolean) => void
  onDirty: (dirty: boolean) => void
  temperament?: Preferences['temperament']
  onEdit?: () => void
}

// The configuration is read on demand. Runtime traits and decisions require the native owner.
export function PsychologyPanel(props: PsychologyPanelProps) {
  return <SavedProfile key={props.pet.id} {...props} />
}

function SavedProfile({ pet, mode, visible, onEdit }: PsychologyPanelProps) {
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [error, report] = useState('')
  const [reload, refresh] = useState(0)
  useEffect(() => {
    if (!visible || mode !== 'traits' || !isTauri()) return
    let live = true
    setSnapshot(undefined)
    report('')
    void readPsychology(pet.id).then(value => {
      if (live) setSnapshot(value)
    }, reason => { if (live) report(String(reason)) })
    return () => { live = false }
  }, [pet.id, visible, mode, reload])

  if (mode === 'debug') return <p>实时心理诊断尚未接入。可在「性格与心理」核对已保存的配置。</p>
  const problem = error || snapshot?.problem
  return <section className="pet-fields">
    <strong>{pet.name} · 已保存的心理配置</strong>
    {!isTauri() ? <p>浏览器预览无法读取桌面心理配置。</p>
      : problem ? <p role="alert">{problem}</p>
      : !snapshot ? <p role="status">正在读取心理配置…</p>
      : <>
        <p>修订 {snapshot.revision} · {snapshot.enabled ? '配置已启用' : '配置未启用'} · {snapshot.module?.id ?? '未绑定心理模块'}</p>
        {snapshot.module && <ul>{traitKeys.map(key => <li key={key}>{labels[key]} · 模块 {snapshot.module?.traits?.[key] ?? '未指定'}
          {' · '}本只 {snapshot.local.traits?.[key] ?? '未指定'}{snapshot.local.locked?.includes(key) && '（已锁定）'}</li>)}</ul>}
      </>}
    {isTauri() && <button type="button" onClick={() => refresh(n => n + 1)} disabled={!problem && !snapshot}>重新读取</button>}
    <p>心理配置目前只读。原有互动性格仍可在伙伴互动里调整。</p>
    {onEdit && <button type="button" onClick={onEdit}>前往伙伴互动</button>}
  </section>
}
