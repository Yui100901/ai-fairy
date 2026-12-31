// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { GrowthEditor } from './GrowthEditor'
import { asPreset, suggest } from './presets'
import { resolvePsychology } from './resolve'
import { type Snapshot } from './repository'
import { validateModule } from './validation'

const draft: Snapshot = {
  revision: 7, enabled: true, module: suggest().module, local: {traits:{extraversion:52},growth:'enabled'},
  development: {offsets:{extraversion:3},lastStep:{extraversion:20261231},revision:8,habitCount:2},
}
afterEach(cleanup)

test('only a permitted unlocked dimension consumes growth, publishing copies a clean baseline', () => {
  expect(resolvePsychology(draft)?.module.traits.extraversion).toBe(55)
  for (const patch of [{growth:'off' as const},{growth:'habits' as const},{locked:['extraversion' as const]}]) {
    expect(resolvePsychology({...draft,local:{...draft.local,...patch}})?.module.traits.extraversion).toBe(52)
  }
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
