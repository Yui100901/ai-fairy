// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { builtinSnapshot, onCatalogChanged, patchBinding, queryCatalog, readBindings,
  type BindingLayer, type CatalogChange, type CatalogItem } from '../../appearance/catalog'
import { resolveAction, type Plan } from '../../appearance/pack'
import { defaults, type Profile } from '../../profiles/model'
import { authorApi } from './api'
import { InstanceActions, resultLabel } from './InstanceActions'

vi.mock('../../appearance/catalog', async original => ({
  ...await original<typeof import('../../appearance/catalog')>(),
  onCatalogChanged: vi.fn(), queryCatalog: vi.fn(), patchBinding: vi.fn(), readBindings: vi.fn(),
}))
vi.mock('../../appearance/pack', async original => ({
  ...await original<typeof import('../../appearance/pack')>(), resolveAction: vi.fn(),
}))

const fox = 'pack-fox'
const first = { ...defaults().pets[0]!, packId: fox, revision: 9, name: '奶糖' }
const second = { ...defaults().pets[1]!, packId: fox, revision: 6, name: '奶糖' }
const catalog = builtinSnapshot()
const atom = catalog.items[0]!
const plan: Plan = {
  resolvedAction: atom.actionId, idleStillId: 1, regions: [], posterAvailable: false,
  candidates: [{ kind: 'strip', assetId: 0, frameCount: 12, fps: 12, perStrip: 1, hasAudio: false, hasPoster: false }],
}
const bindings = new Map<string, BindingLayer>()
let change: (event: CatalogChange) => void
let revision = 5

beforeEach(() => {
  revision = 5
  bindings.clear()
  vi.spyOn(authorApi, 'media').mockResolvedValue({ nodes: [], bones: [],
    assets: [{ kind: 'strip', key: 'bite', frameCount: 12, fps: 12, aliases: [] }] })
  vi.mocked(queryCatalog).mockImplementation(async () => ({ items: catalog.items, revision }))
  vi.mocked(readBindings).mockImplementation(async id => [bindings.get(id) ?? null, [{ asset: 'work' }]])
  vi.mocked(onCatalogChanged).mockImplementation(async listener => { change = listener; return () => {} })
  vi.mocked(resolveAction).mockResolvedValue(plan)
  vi.mocked(patchBinding).mockImplementation(async update => {
    const data = update.change
    bindings.set(update.petId, data.type === 'inherit' ? null : data.type === 'skip' ? 'skip' :
      'candidates' in data ? data.candidates : null)
    change({ revision: ++revision })
    return revision
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks() })

const field = (text: string) => screen.getByLabelText(text) as HTMLInputElement
const choose = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const click = async (name: string) => act(async () => { fireEvent.click(screen.getByText(name, { selector: 'button' })) })

async function open(profile: Profile) {
  const lock = vi.fn()
  const onDirty = vi.fn()
  function panel(value: Profile, changed = false) {
    return <form><InstanceActions profile={value} appearanceId={fox} changed={changed} lock={lock} onDirty={onDirty} /></form>
  }
  const view = render(panel(profile))
  await click('编辑本只映射')
  return { ...view, update: (value: Profile, changed = false) => view.rerender(panel(value, changed)), lock, onDirty }
}

it('separates two identically named pets, author bindings, explicit skips and inheritance', async () => {
  const { unmount, lock, onDirty } = await open(first)
  expect(readBindings).toHaveBeenCalledWith(first.id, fox, atom.actionId, 'builtin')
  expect(resolveAction).toHaveBeenCalledWith(fox, atom.actionId, { sourceId: 'builtin', petId: first.id })
  expect(screen.getByText(/已保存方案 · 作品映射/)).toBeTruthy()
  choose('映射方式', 'replace')
  choose('末帧', '7')
  expect(onDirty).toHaveBeenLastCalledWith(true)
  expect(patchBinding).not.toHaveBeenCalled()
  await click('保存本只映射')
  expect(patchBinding).toHaveBeenCalledWith({
    petId: first.id, appearanceId: fox, profileRevision: 9, catalogRevision: 5,
    sourceId: 'builtin', actionId: atom.actionId, change: { type: 'replace', candidates: [
      { asset: 'bite', firstFrame: 0, lastFrame: 7, markers: [], mode: 'once', weight: 1 },
    ] },
  })
  expect(onDirty).toHaveBeenLastCalledWith(false)
  expect(lock.mock.calls).toEqual([[true], [false]])
  unmount()
  const other = await open(second)
  expect(field('映射方式').value).toBe('inherit')
  choose('映射方式', 'skip')
  await click('保存本只映射')
  expect(bindings.get(second.id)).toBe('skip')
  choose('映射方式', 'inherit')
  await click('保存本只映射')
  expect(bindings.get(second.id)).toBeNull()
  other.unmount()
  await open(first)
  expect(field('末帧').value).toBe('7')
  expect(screen.getByText(/已保存方案 · 本只覆盖/)).toBeTruthy()
})

it('retains unsaved frame edits after a conflict, then blocks stale profile or catalog commits', async () => {
  const { update } = await open(first)
  choose('映射方式', 'replace')
  choose('末帧', '8')
  vi.mocked(patchBinding).mockRejectedValueOnce('档案修订已更改')
  await click('保存本只映射')
  expect(screen.getByRole('alert').textContent).toMatch(/档案修订/)
  expect(field('末帧').value).toBe('8')
  update({ ...first, revision: 10 })
  expect(field('末帧').value).toBe('8')
  const save = () => screen.getByText('保存本只映射') as HTMLButtonElement
  expect(save().disabled).toBe(true)
  await click('重新核对并保留修改')
  expect(save().disabled).toBe(false)
  expect(field('末帧').value).toBe('8')
  expect(patchBinding).toHaveBeenCalledTimes(1)
  await click('放弃本次映射修改')
  expect(field('映射方式').value).toBe('inherit')
  choose('映射方式', 'skip')
  act(() => change({ revision: 8 }))
  expect(save().disabled).toBe(true)
  expect(patchBinding).toHaveBeenCalledTimes(1)
  revision = 8
  await click('重新核对并保留修改')
  expect(field('映射方式').value).toBe('skip')
  await click('保存本只映射')
  expect(patchBinding).toHaveBeenLastCalledWith(expect.objectContaining({
    catalogRevision: 8, profileRevision: 10, change: { type: 'skip' },
  }))
})

it('keeps an old edit from being applied to another appearance', async () => {
  const { update } = await open(first)
  choose('映射方式', 'skip')
  update({ ...first, packId: 'pack-moon', revision: 12 })
  expect(screen.getByRole('alert').textContent).toMatch(/形象已更改/)
  await click('保存本只映射')
  expect(patchBinding).not.toHaveBeenCalled()
})

it('labels the chosen model take including zero and a different fallback', () => {
  const model: Plan = { ...plan, preferred: '3d',
    model: { assetId: 2, type: 'glb', clips: {}, animations: [{ name: 'Bite', duration: 1 }],
      expressions: [], view: { x: 0, y: 0, yaw: 0, zoom: 1 } },
    modelBinding: { packId: fox, revision: 'proof', slots: [{ action: 'core:idle',
      clips: [{ index: 0, weight: 1, cut: { mode: 'once', markers: [] } }] }] },
  }
  const target: CatalogItem = { ...atom, actionId: 'tea:bite' }
  expect(resultLabel(model, target, first)).toBe('替代为 core:idle · 三维片段 0')
  expect(resultLabel({ ...model, requestedAction: target.actionId, candidates: [] }, target,
    { ...first, modelSettings: { packId: fox, mode: '2d' } })).toMatch(/二维模式无可用动作/)
})
