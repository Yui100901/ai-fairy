import { useState } from 'react'
import type { Profile } from '../../profiles/model'
import type { Confirm } from '../../studio/LibraryEditor'
import { queryCatalog } from '../../appearance/catalog'
import { applyTemplate } from '../presets'
import { readPsychology, savePsychology, type Preset, type Snapshot } from '../repository'
import { changed } from './recipes'

interface Props {
  pets: Profile[]
  preset: Preset
  disabled: boolean
  revision: number
  confirm: Confirm
  run: (action: () => Promise<void>) => Promise<void>
  refresh: () => void
}

type Row = { id: string; label: string; next?: Snapshot; differences: string[]; outcome?: string }
const identify = (pet: Profile) => pet.name + ' · ' + pet.id.slice(-6)

export function BatchApply({ pets, preset, disabled, revision, confirm, run, refresh }: Props) {
  const [selected, select] = useState<string[]>([])
  const [retain, keep] = useState(true)
  const [rows, preview] = useState<Row[]>([])
  const ready = rows.filter(row => row.next && row.differences.length && !row.outcome)
  async function prepare() {
    const list: Row[] = []
    for (const pet of pets.filter(p => selected.includes(p.id))) {
      const row: Row = { id: pet.id, label: identify(pet), differences: [] }
      try {
        const current = await readPsychology(pet.id)
        if (current.problem) throw Error(current.problem)
        row.next = applyTemplate(current, preset, retain)
        row.differences = changed(current, row.next)
      } catch (error) {
        row.outcome = '无法预览，已跳过 · ' + String(error)
      }
      list.push(row)
    }
    preview(list)
  }
  function apply() {
    if (!ready.length || disabled) return
    confirm('逐只应用到 ' + ready.length + ' 个原件？保留各自的开关、授权和成长记录。配置冲突的原件会跳过，其他原件照常保存。', '按预览应用', () => void run(async () => {
      if ((await queryCatalog()).revision !== revision) {
        preview([])
        refresh()
        throw Error('目录已变化，请重新预览。')
      }
      const results = new Map<string, string>()
      for (const { id, next } of ready) {
        if (!next) continue
        try {
          // Each save is conditional on the exact revision displayed for that owner.
          const saved = await savePsychology(id, next)
          results.set(id, '已保存 · 版本 ' + saved.revision)
        } catch (error) {
          results.set(id, '未保存 · ' + String(error))
        }
      }
      preview(rows.map(row => ({ ...row, next: undefined, outcome: results.get(row.id) ?? row.outcome })))
      refresh()
    }))
  }
  return <details>
    <summary>批量应用到多个原件</summary>
    <fieldset disabled={disabled}>
      <legend>选择原件并逐只检查差异</legend>
      <p>只替换模板。每只的锁定值、心理开关、成长、关系和权限都保留。可在单只设置中另行重置成长。</p>
      {pets.map(pet => <label key={pet.id}>
        <input type="checkbox" checked={selected.includes(pet.id)} onChange={e => {
          select(e.target.checked ? [...selected, pet.id] : selected.filter(id => id !== pet.id))
          preview([])
        }}/>选择 {identify(pet)}
      </label>)}
      <label><input type="checkbox" checked={retain} onChange={e => { keep(e.target.checked); preview([]) }}/>保留各自未锁定的性格微调</label>
      <button type="button" disabled={!selected.length} onClick={() => void run(prepare)}>逐只预览差异</button>
      {rows.map(row => <details key={row.id}>
        <summary>{row.label} · {row.outcome ?? (row.differences.length ? '版本 ' + row.next?.revision + ' · ' + row.differences.length + ' 项变化' : '无变化')}</summary>
        {row.differences.map((diff, i) => <p key={i}>{diff}</p>)}
      </details>)}
      <button type="button" disabled={!ready.length} onClick={apply}>应用已预览的 {ready.length} 只</button>
    </fieldset>
  </details>
}
