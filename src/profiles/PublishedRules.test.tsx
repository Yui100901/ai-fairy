// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onCatalogChanged, queryCatalog, listRules, patchRule, type CatalogItem, type RuleOverride } from '../appearance/catalog'
import { defaultStudio } from '../studio/model'
import { Editor } from './Editor'
import { defaults } from './model'
import { PublishedRules } from './PublishedRules'

vi.mock('../appearance/catalog', async load => ({
  ...await load<typeof import('../appearance/catalog')>(), listRules: vi.fn(), patchRule: vi.fn(), queryCatalog: vi.fn(), onCatalogChanged: vi.fn(),
}))
const pet = { ...defaults().pets[0]!, revision: 5 }
const tea: CatalogItem = {
  sourceId: 'library', sourceKind: 'library', actionId: 'picnic:tea', version: 4, name: '茶歇', tags: [],
  entries: ['rule'], slots: 1, broadcast: false, kind: 'atom',
  atom: { id: 'picnic:tea', name: '茶歇', entries: ['rule'], tags: [], markers: [], durationMs: 2000 },
}
const original: RuleOverride = {
  petId: pet.id, appearanceId: pet.appearance, actionId: tea.actionId, sourceId: 'library', ruleId: 'local:tea',
  event: 'pet.idle', enabled: true, priority: 10, order: 0, weight: 2, cooldownMs: 0, afterMs: 90000, allowFallback: false,
}
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  vi.mocked(onCatalogChanged).mockResolvedValue(() => {})
  vi.mocked(queryCatalog).mockResolvedValue({ revision: 3, items: [
    { ...tea, slots: 2, name: '双宠' }, { ...tea, actionId: 'demo:only', entries: ['demo'], name: '仅演示' }, tea,
  ] })
  vi.mocked(listRules).mockResolvedValue([])
  vi.mocked(patchRule).mockResolvedValue(4)
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('loads on request and saves one revisioned rule without dropping another settings draft', async () => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  const go = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
  const onSave = vi.fn(async () => {})
  render(<Editor original={pet} persistent studio={{ api: { loadBook: vi.fn() }, studio: defaultStudio(), edit: vi.fn() }}
    onSave={onSave} onClose={vi.fn()} />)
  go('互动')
  go('行为规则')
  expect(queryCatalog).not.toHaveBeenCalled()
  change('行为空闲间隔', '75')
  await act(async () => { click('管理本只规则') })
  expect(queryCatalog).toHaveBeenCalledExactlyOnceWith({ entry: 'rule', slots: 1 })
  click('添加动作规则')
  expect(screen.queryByText('仅演示')).toBeNull()
  expect(screen.getByLabelText<HTMLSelectElement>('单宠动作').options.length).toBe(1)
  change('权重', '3')
  go('用户互动')
  go('行为规则')
  expect(screen.getByLabelText<HTMLInputElement>('权重').value).toBe('3')
  expect(screen.getByText('保存').matches(':disabled')).toBe(true)
  await act(async () => { click('保存这条规则') })
  expect(patchRule).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    actionId: 'picnic:tea', sourceId: 'library', event: 'pet.idle', cooldownMs: 90000, afterMs: 90000,
    priority: 10, weight: 3, allowFallback: false, petId: pet.id, profileRevision: 5, catalogRevision: 3,
  }))
  expect(onSave).not.toHaveBeenCalled()
  click('保存')
  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith(pet, { behavior: { idleSeconds: 75 } }))
})

it('requires explicit review after a conflict, preserves zeros and does not edit the other owner', async () => {
  vi.mocked(listRules).mockResolvedValue([original, { ...original, petId: 'other', ruleId: 'other:tea' }])
  vi.mocked(patchRule).mockRejectedValueOnce('目录修订已过期')
  render(<PublishedRules pet={pet} draft={pet} onBusy={vi.fn()} onDirty={vi.fn()} />)
  await act(async () => { click('管理本只规则') })
  fireEvent.click(screen.getByText('空闲 · 茶歇'))
  change('权重', '0')
  expect(screen.getByText('保存这条规则').matches(':disabled')).toBe(true)
  change('权重', '8')
  await act(async () => { click('保存这条规则') })
  expect(screen.getByRole('alert').textContent).toContain('草稿已保留')
  vi.mocked(queryCatalog).mockResolvedValueOnce({ revision: 6, items: [tea] })
  await act(async () => { click('重新读取并核对') })
  expect(screen.getByLabelText<HTMLInputElement>('权重').value).toBe('8')
  expect(patchRule).toHaveBeenCalledTimes(1)
  await act(async () => { click('核对后保存这条规则') })
  expect(patchRule).toHaveBeenLastCalledWith(expect.objectContaining({
    petId: pet.id, ruleId: original.ruleId, weight: 8, catalogRevision: 6, cooldownMs: 0,
  }))
})

it('retains a missing reference until it is disabled or explicitly removed', async () => {
  vi.mocked(listRules).mockResolvedValue([{ ...original, actionId: 'picnic:gone' }])
  render(<PublishedRules pet={pet} draft={pet} onBusy={vi.fn()} onDirty={vi.fn()} />)
  await act(async () => { click('管理本只规则') })
  fireEvent.click(screen.getByText(/空闲 · 动作缺失/))
  expect(screen.getByText('保存这条规则').matches(':disabled')).toBe(true)
  fireEvent.click(screen.getByLabelText('启用这条规则'))
  await act(async () => { click('保存这条规则') })
  expect(patchRule).toHaveBeenLastCalledWith(expect.objectContaining({ actionId: 'picnic:gone', enabled: false }))
  fireEvent.click(screen.getByText(/空闲 · 动作缺失/))
  click('移除规则')
  expect(patchRule).toHaveBeenCalledTimes(1)
  await act(async () => { click('确认移除这条规则') })
  expect(patchRule).toHaveBeenLastCalledWith(expect.objectContaining({ remove: true, catalogRevision: 4 }))
})

it('rebinds a compatible source rule to the destination as a new disabled draft', async () => {
  const from = defaults().pets[1]!
  const source = { ...original, sourceId: 'builtin', actionId: 'core:sleep' as const, petId: from.id,
    appearanceId: from.appearance }
  const item: CatalogItem = { ...tea, sourceKind: 'builtin', sourceId: 'builtin', actionId: 'core:sleep',
    atom: { ...tea.atom!, id: 'core:sleep' } }
  vi.mocked(queryCatalog).mockResolvedValue({ revision: 4, items: [item] })
  vi.mocked(listRules).mockResolvedValue([source, { ...source, ruleId: 'local:head', event: 'pet.head' }])
  vi.mocked(patchRule).mockResolvedValue(5)
  render(<PublishedRules pet={pet} draft={pet} scenes={['idle']} roster={[pet, from]} onBusy={vi.fn()} onDirty={vi.fn()} />)
  await act(async () => { click('管理本只规则') })
  await act(async () => { change('规则来源', from.id) })
  expect(screen.getByLabelText<HTMLSelectElement>('来源规则').options).toHaveLength(2)
  await act(async () => { change('来源规则', source.ruleId) })
  expect(screen.getByText(/可用 · core:sleep/)).toBeTruthy()
  fireEvent.click(screen.getByText('核对后新建草稿'))
  expect(screen.getByLabelText<HTMLInputElement>('启用这条规则').checked).toBe(false)
  expect(patchRule).not.toHaveBeenCalled()
  await act(async () => { click('保存这条规则') })
  expect(patchRule).toHaveBeenCalledWith(expect.objectContaining({
    petId: pet.id, enabled: false, sourceId: 'builtin', actionId: 'core:sleep',
    appearanceId: pet.appearance, ruleId: expect.not.stringMatching(/^local:tea$/), catalogRevision: 4,
  }))
})

it('does not let an in-flight read clear a newer catalogue notification or reuse a different look', async () => {
  let notify!: Parameters<typeof onCatalogChanged>[0]
  const dispose = vi.fn()
  vi.mocked(onCatalogChanged).mockImplementation(async listener => { notify = listener; return dispose })
  vi.mocked(listRules).mockImplementationOnce(async () => {
    notify({ revision: 4 })
    return [original]
  })
  const props = { pet, draft: pet, onBusy: vi.fn(), onDirty: vi.fn() }
  const view = render(<PublishedRules {...props} scenes={['idle']} />)
  await act(async () => { click('管理本只规则') })
  expect(screen.getByRole('button', { name: '添加动作规则' }).matches(':disabled')).toBe(true)
  vi.mocked(queryCatalog).mockResolvedValue({ revision: 4, items: [tea] })
  await act(async () => { click('重新读取并核对') })
  act(() => notify({ revision: 4 }))
  click('添加动作规则')
  change('权重', '9')
  view.rerender(<PublishedRules {...props} scenes={['land']} />)
  expect(screen.getByText(/已保留其他分类/)).toBeTruthy()
  const changed = { ...pet, packId: 'new-look' }
  view.rerender(<PublishedRules {...props} pet={changed} draft={changed} scenes={['idle']} />)
  expect(screen.getByLabelText<HTMLInputElement>('权重').value).toBe('9')
  expect(screen.getByRole('button', { name: '保存这条规则' }).matches(':disabled')).toBe(true)
  expect(patchRule).not.toHaveBeenCalled()
  expect(onCatalogChanged).toHaveBeenCalledOnce()
  view.unmount()
  expect(dispose).toHaveBeenCalledOnce()
})
