// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { defaults } from '../profiles/model'
import { PsychologyPanel } from '../profiles/PsychologyPanel'
import { previewDraft } from './preview'
import { GrowthEditor } from './GrowthEditor'
import { asPreset, suggest } from './presets'
import { type Snapshot } from './repository'
import { validateModule } from './validation'

vi.mock('@tauri-apps/api/core',async importOriginal=>({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke:vi.fn(),isTauri:vi.fn(),
}))
const draft: Snapshot = {
  revision: 7, enabled: true, module: suggest().module, local: {traits:{extraversion:52},growth:'enabled'},
  development: {offsets:{extraversion:3},lastStep:{extraversion:20261231},revision:8,habitCount:2},
}
afterEach(()=>{cleanup();vi.resetAllMocks()})

test('publishing copies a clean baseline without computed offsets', () => {
  const copy = asPreset(draft, 'Custom', 'public')
  expect(copy.module.traits?.extraversion).toBe(52)
  expect(JSON.stringify(copy)).not.toContain('20261231')
})
test('a template cannot enable growth; mode is a per-original setting and reset can be cancelled', () => {
  const change = vi.fn()
  const onReset = vi.fn()
  render(<GrowthEditor petId="alpha" snapshot={{...draft,local:{}}} change={change}
    busy={vi.fn()} report={vi.fn()} onReset={onReset}/>)
  const mode = screen.getByLabelText('养成模式') as HTMLSelectElement
  expect(mode.value).toBe('off')
  fireEvent.change(mode,{target:{value:'enabled'}})
  const selected = change.mock.calls[0]![0] as Snapshot
  expect(selected.module?.development?.[0]).toMatchObject({minDays:3, minPartners:2, minSessions:5})
  expect(validateModule(selected.module)).toEqual([])
  expect(selected.local.growth).toBe('enabled')
  fireEvent.click(screen.getByText('重置外向成长'))
  fireEvent.click(screen.getByText('取消重置'))
  expect(onReset).not.toHaveBeenCalled()
  expect(draft.development?.offsets.extraversion).toBe(3)
})

test('only enabled growth contributes offsets to draft preview',async()=>{
  for(const growth of ['off','habits','enabled'] as const) {
    const local={...draft.local,growth}
    await previewDraft({...draft,local})
    expect(invoke).toHaveBeenLastCalledWith('preview_psychology',{
      module:draft.module,local,offsets:growth==='enabled'?{extraversion:3}:undefined,seed:undefined,
    })
  }
})

test('both editors share one native projection and reset only the confirmed original and scope', async()=>{
  vi.mocked(isTauri).mockReturnValue(true)
  const profile=defaults().pets[0]!
  const reportDirty=vi.fn()
  const after={revision:9,habitCount:2,lastStep:{},offsets:{}}
  vi.mocked(invoke).mockImplementation(async cmd=>{
    if(cmd==='read_psychology')return draft as never
    if(cmd==='read_psychology_presets')return {revision:0,presets:[]} as never
    if(cmd==='preview_psychology')return {
      traits:{...draft.module!.traits,extraversion:55},
      settings:{chance:{value:0.36,steps:[{source:'合成曲线',value:0.36}]}},
    } as never
    if(cmd==='reset_psychology_growth')return after as never
    throw Error('unexpected command '+cmd)
  })
  render(<PsychologyPanel mode="traits" visible pet={profile} onBusy={vi.fn()} onDirty={reportDirty}/>)
  const control=await screen.findByText('重置外向成长')
  await screen.findByText('合成曲线 36%')
  await screen.findByText(/本只 52 · 偏移 3.*→ 55/)
  expect(vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='preview_psychology')).toHaveLength(1)
  fireEvent.change(screen.getByLabelText('勇敢'),{target:{value:'71'}})
  fireEvent.click(control)
  expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd==='reset_psychology_growth')).toBe(false)
  fireEvent.click(screen.getByText('确认重置记录'))
  await screen.findByText(/已更新本只成长记录/)
  expect(invoke).toHaveBeenCalledWith('reset_psychology_growth',{
    id:profile.id, expectedRevision:7, growthRevision:8, scope:'extraversion',
  })
  expect(screen.queryByText('重置外向成长')).toBeNull()
  expect(screen.getByLabelText<HTMLInputElement>('勇敢').value).toBe('71')
  expect(reportDirty).toHaveBeenLastCalledWith(true)
  expect(vi.mocked(invoke).mock.calls.some(([cmd])=>cmd==='save_psychology')).toBe(false)
})

test('a stale reset never retries or overwrites a local draft',async()=>{
  vi.mocked(isTauri).mockReturnValue(true)
  const onReset=vi.fn(), report=vi.fn(), change=vi.fn(), busy=vi.fn()
  vi.mocked(invoke).mockRejectedValue('成长记录已变化')
  render(<GrowthEditor petId="alpha" snapshot={draft} change={change}
    busy={busy} report={report} onReset={onReset}/>)
  fireEvent.click(screen.getByText('仅清空习惯'))
  fireEvent.click(screen.getByText('确认重置记录'))
  await waitFor(()=>expect(report).toHaveBeenCalledWith('成长记录已变化'))
  expect(vi.mocked(invoke).mock.calls.filter(([cmd])=>cmd==='reset_psychology_growth')).toHaveLength(1)
  expect(invoke).toHaveBeenCalledWith('reset_psychology_growth',{
    id:'alpha',expectedRevision:7,growthRevision:8,scope:'habits',
  })
  expect(busy).toHaveBeenLastCalledWith(false)
  expect(change).not.toHaveBeenCalled()
  expect(onReset).not.toHaveBeenCalled()
})
