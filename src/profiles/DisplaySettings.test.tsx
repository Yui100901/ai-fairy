// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { autoView } from '../appearance/model3d'
import { builtinSnapshot } from '../appearance/catalog'
import { defaults } from './model'
import { Editor } from './Editor'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../appearance/Fairy', () => ({ Fairy: () => null, WardrobeFrame: () => null }))

const shared = {
  packId: 'flowers', displayName: '花园', kinds: ['still'], preferred: '3d',
  actions: ['idle'], bytes: 500, hasPoster: true, counts: { idle: 1 }, regions: [], warnings: [],
  model: { type: 'glb', assetId: 1, view: autoView, animations: [{ name: 'Hop', duration: 1 }], clips: {}, expressions: [] },
}
beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  invoke.mockImplementation(async name => {
    if (name === 'list_packs') return [shared]
    if (name === 'resolve_pack_action') return { candidates: [{ kind: 'still', assetId: 0 }], resolvedAction: 'idle' }
    throw Error(name)
  })
})
afterEach(() => { cleanup(); invoke.mockReset() })

it('previews one owner’s draft, discards on close and saves only a scoped display patch', async () => {
  const [one, two] = defaults().pets
  const existing = { packId: shared.packId, view: { ...autoView, x: .1 }, clips: { touched: 0 } }
  const first = { ...one!, packId: shared.packId, modelSettings: existing }
  const second = { ...two!, packId: shared.packId, modelSettings: existing }
  const onSave = vi.fn(async () => {})
  const onClose = vi.fn()
  const form = (original: typeof first) => {
    const view = render(<Editor original={original} persistent onSave={onSave} onClose={onClose} />)
    fireEvent.click(screen.getByRole('tab', { name: '形象' }))
    return view
  }
  const screenOne = form(first)
  const mode = await screen.findByLabelText('显示方式')
  fireEvent.change(mode, { target: { value: '2d' } })
  expect(screen.getByText('预览 2D').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByText('预览 3D'))
  expect((mode as HTMLSelectElement).value).toBe('2d')
  fireEvent.click(screen.getByLabelText('关闭设置'))
  expect(onSave).not.toHaveBeenCalled()
  screenOne.unmount()
  form(second)
  expect((await screen.findByLabelText('显示方式') as HTMLSelectElement).value).toBe('auto')
  fireEvent.change(screen.getByLabelText('显示方式'), { target: { value: '2d' } })
  fireEvent.click(screen.getByLabelText('轻量显示'))
  fireEvent.click(screen.getByText('保存'))
  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith(second, {
    modelSettings: { ...existing, mode: '2d', lightweight: true },
  }))
  expect(first.modelSettings).toEqual(existing)
  expect(invoke.mock.calls.every(([cmd]) => ['list_packs', 'resolve_pack_action'].includes(cmd))).toBe(true)
})

it('opens bindings only on demand and commits a per-pet override separately from the profile form', async () => {
  const original = { ...defaults().pets[0]!, packId: shared.packId, revision: 2 }
  const onSave = vi.fn(async () => {})
  const onClose = vi.fn()
  const catalog = builtinSnapshot()
  let skipped = false
  invoke.mockImplementation(async name => {
    if (name === 'list_packs') return [shared]
    if (name === 'resolve_pack_action') return { candidates: [{ kind: 'still', assetId: 0 }], resolvedAction: 'core:idle' }
    if (name === 'query_action_catalog') return { ...catalog, revision: skipped ? 12 : 11 }
    if (name === 'read_action_bindings') return [skipped ? 'skip' : null, null]
    if (name === 'action_media') return { assets: [], nodes: [], bones: [], model: shared.model }
    if (name === 'patch_action_binding') { skipped = true; return 12 }
    throw Error(name)
  })
  render(<Editor original={original} persistent onSave={onSave} onClose={onClose} />)
  fireEvent.click(screen.getByRole('tab', { name: '形象' }))
  const open = await screen.findByText('编辑本只映射', {}, { timeout: 10000 })
  expect(invoke.mock.calls.some(([name]) => name === 'query_action_catalog')).toBe(false)
  fireEvent.click(open)
  const mode = await screen.findByLabelText('映射方式')
  fireEvent.change(mode, { target: { value: 'skip' } })
  expect((screen.getByText('保存') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('保存本只映射'))
  await screen.findByText(/已保存方案 · 本只跳过直接映射/)
  expect(invoke).toHaveBeenCalledWith('patch_action_binding', { patch: {
    petId: original.id, appearanceId: shared.packId, sourceId: 'builtin', actionId: catalog.items[0]!.actionId,
    profileRevision: 2, catalogRevision: 11, change: { type: 'skip' },
  } })
  expect(onSave).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  expect((screen.getByText('保存') as HTMLButtonElement).disabled).toBe(false)
})
