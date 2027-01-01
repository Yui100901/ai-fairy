import { useState } from 'react'
import type { Profile } from '../../profiles/model'
import { failure } from '../LibraryEditor'
import { partDesignSummary } from './PartWork'

interface Props {
  pet: Profile
  packs?: ReadonlyMap<string, string>
  loading: boolean
  retry: () => void
  busy: boolean
  reusing: boolean
  onForget: (id: string) => Promise<void>
}

const limit = 16

export function PartDesignManager({ pet, packs, loading, retry, busy, reusing, onForget }: Props) {
  const designs = Object.entries(pet.partDesigns ?? {})
  const [pending, choose] = useState<{ revision: number; id: string }>()
  const [status, report] = useState<{ error?: boolean; text: string }>()
  const disabled = busy || reusing || !pet.enabled
  const full = designs.length >= limit

  async function forget(id: string) {
    if (disabled || !packs || packs.has(id) || id === pet.packId || pending?.revision !== pet.revision ||
      pending.id !== id || pet.partDesigns?.[id]?.packId !== id) return
    choose(undefined)
    report(undefined)
    try {
      await onForget(id)
      report({ text: '已清理这套部位设计，释放 1 个名额。' })
    } catch (reason) {
      report({ error: true, text: failure(reason) })
    }
  }

  return <details className="fs-module">
    <summary>管理部位设计 · 已用 {designs.length}/{limit} · 剩余 {limit - designs.length} 套{full && '（已满）'}</summary>
    <p>移除形象时会保留标定和规则。只可清理已缺失的旧安装，重装同一张图也会分配新编号。</p>
    {full && <p>新设计需要空位。也可穿回仍在库的形象，点「恢复作者设置」并保存。</p>}
    {!packs && (loading ? <p role="status">正在核对形象库…</p> : <div className="fs-row">
      <p role="alert">无法核对形象库，已暂停清理。</p>
      <button type="button" onClick={retry}>重新核对形象库</button>
    </div>)}
    {reusing && <p>请先完成或取消规则复用，再清理来源。</p>}
    {designs.map(([id, design]) => {
      const current = pet.packId === id
      const missing = !!packs && !packs.has(id)
      const canForget = missing && !current && design.packId === id
      return <div className="fs-row" key={id}>
        <div className="fs-grow">
          <strong>{current && '当前穿戴 · '}{!packs ? '来源待核对' : missing ? '库中未找到' : '在库 · ' + packs.get(id)}</strong>
          <div><code>{id}</code></div>
          <small>{partDesignSummary(design)}</small>
        </div>
        {canForget && (pending?.revision === pet.revision && pending.id === id ? <div className="fs-module">
          <p>确认永久清理「{pet.name} · {pet.id}」在 {id} 的标定和规则？此操作无法撤销。已保存作品和其他精灵不受影响。</p>
          <button type="button" onClick={() => choose(undefined)}>取消清理</button>
          <button type="button" className="fs-danger" disabled={disabled}
            onClick={() => void forget(id)}>确认清理这套设计</button>
        </div> : <button type="button" aria-label={'清理设计 ' + id} disabled={disabled}
          onClick={() => { report(undefined); choose({ revision: pet.revision, id }) }}>清理设计</button>)}
      </div>
    })}
    {status && <p role={status.error ? 'alert' : 'status'}>{status.text}</p>}
  </details>
}
