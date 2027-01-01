// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { autoView } from '../../appearance/model3d'
import type { PartDesign } from '../../appearance/partBindings'
import { studioApi } from '../api'
import { defaultStudio } from '../model'
import { PartWorkbench, type PartChange } from '../PartWorkbench'
import { defaults } from '../../profiles/model'
import type { Pack } from '../../wardrobe/Preview'
import type { SpatialEditorProps } from '../spatial/SpatialEditor'
import type { InstalledFramesProps } from './InstalledFrames'
import { PartStudio, type PartStudioProps } from './PartStudio'
import { previewPartReply } from './partTrial'

vi.mock('./partTrial', () => ({ previewPartReply: vi.fn() }))
vi.mock('../../appearance/Fairy', () => ({
  Fairy: ({ purpose, action }: { purpose: string; action: string }) => <output>{purpose + '/' + action}</output>,
}))
vi.mock('./InstalledFrames', () => ({
  InstalledFrames: ({ onHit, onChange, zones, parts, notes }: InstalledFramesProps) => <>
    <button onClick={() => onHit?.(zones[0])}>点左耳</button>
    <button onClick={() => onHit?.()}>点空白</button>
    <button onClick={() => onChange(zones, parts, notes.map(n => ({ ...n, locked: !n.locked })))}>切换锁</button>
    <output>{notes[0]?.locked ? '已锁' : '未锁'}</output>
  </>,
}))
vi.mock('../spatial/SpatialEditor', () => ({
  SpatialEditor: ({ zones, annotations, onHit, onPendingChange, revision }: SpatialEditorProps) => <>
    <output aria-label="模型版本">{revision}</output>
    <button onClick={() => onHit?.(zones[0])}>点节点</button>
    <button onClick={() => annotations!.lock(zones[0]!.id, true)}>锁住节点</button>
    <button onClick={() => onPendingChange?.(true)}>手工新增</button>
    <button onClick={() => onPendingChange?.(false)}>放弃改动</button>
    {annotations!.locks.has('node-ear') && <span>节点已锁</span>}
  </>,
}))

const save = vi.fn<PartStudioProps['onSave']>()
const dirty = vi.fn()
const pet = { ...defaults().pets[0]!, packId: 'sample' }
const pack: Pack = {
  packId: 'sample', displayName: '立绘', attribution: '', actions: ['idle'], counts: { idle: 1 },
  kinds: ['still'], hasAudio: false, hasPoster: false, bytes: 256, warnings: [], regions: [],
  hotspots: [{ id: 'visor', action: 'core:idle', base: 'head', priority: 4, accepts: ['touch'],
    x: .1, y: .1, width: .3, height: .3, shape: 'rect' }],
  model: { assetId: 0, type: 'glb', view: autoView, clips: {}, expressions: [], animations: [] },
  modelRevision: 'installed-model-r1',
  interactionActions: ['custom:ears'],
  interactions: { zones: { visor: 'ear-left' }, rules: [
    { id: 'tickle', partId: 'ear-left', gesture: 'tap', line: '作者原句' },
  ], spatial: [{ id: 'node-ear', partId: 'ear-left', target: 'node:LeftEar', priority: 80,
    base: 'head', accepts: ['touch'] }] },
}
const props = { pet, pack, chat: undefined, onSave: save, onDirty: dirty }
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const tap = (name: string) => fireEvent.click(button(name))
const select = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('shares one rule set across both views, requires explicit application and saves both locks with the owner', async () => {
  save.mockResolvedValue(undefined)
  render(<PartStudio {...props} />)
  expect(button('保存部位互动').disabled).toBe(true)
  tap('切换锁')
  tap('三维骨骼')
  tap('手工新增')
  expect(button('保存部位互动').disabled).toBe(true)
  expect(button('二维热区').disabled).toBe(true)
  tap('放弃改动')
  tap('锁住节点')
  tap('撤销')
  expect(screen.queryByText('节点已锁')).toBeNull()
  tap('重做')
  expect(screen.getByText('节点已锁')).toBeTruthy()
  select('本组设置', 'custom')
  select('反馈动作', 'custom:ears')
  expect(button('撤销').disabled).toBe(true)
  expect(button('保存部位互动').disabled).toBe(true)
  tap('应用本组')
  tap('二维热区')
  expect(screen.getByText('已锁')).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
  tap('保存部位互动')
  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false))
  const result = save.mock.lastCall![0]!
  expect(result.notes).toEqual({ visor: { source: 'author', locked: true }, 'node-ear': { source: 'author', locked: true } })
  expect(result.interactions.rules?.[0]).toMatchObject({ action: 'custom:ears', line: '作者原句', partId: 'ear-left' })
  expect(result.replaceSpatial).toBe(true)
  expect(pack.interactions?.rules?.[0]).not.toHaveProperty('action')
})

it('previews the exact hit and gesture silently, clears stale results and restores the author only on save', async () => {
  const design: PartDesign = { packId: 'sample', interactions: { rules: [
    { id: 'mine', partId: 'ear-left', gesture: 'tap', line: '咦' },
  ] } }
  const owner = { ...pet, partDesigns: { sample: design } }
  const trial = vi.mocked(previewPartReply)
  trial.mockResolvedValueOnce({ partId: 'ear-left', source: 'owner', action: 'custom:ears', line: '咦', emotion: 'joy' })
  render(<PartStudio {...props} pet={owner} />)
  tap('点左耳')
  tap('静音试演')
  expect(await screen.findByText('preview/custom:ears')).toBeTruthy()
  expect(screen.getByText('咦')).toBeTruthy()
  expect(trial).toHaveBeenCalledWith(owner, design, 'visor', 'tap')
  tap('点空白')
  expect(button('静音试演').disabled).toBe(true)
  expect(screen.queryByText('preview/custom:ears')).toBeNull()
  tap('恢复作者设置')
  tap('三维骨骼')
  tap('点节点')
  select('模拟手势', 'hold')
  trial.mockResolvedValueOnce({ partId: 'ear-left', source: 'fallback', reason: '未允许此手势' })
  tap('静音试演')
  expect(await screen.findByText('未允许此手势')).toBeTruthy()
  expect(trial).toHaveBeenLastCalledWith(owner, null, 'node-ear', 'hold')
  expect(save).not.toHaveBeenCalled()
  await act(async () => { tap('保存部位互动') })
  expect(save).toHaveBeenCalledWith(null)
})

it('retains the draft after a native failure, blocks duplicate submissions and discards delayed trials on a revision change', async () => {
  let complete!: () => void
  save.mockRejectedValueOnce('请先调整抓点引用').mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  const ui = render(<PartStudio {...props} />)
  tap('切换锁')
  tap('保存部位互动')
  expect(await screen.findByText('请先调整抓点引用')).toBeTruthy()
  expect(screen.getByText('已锁')).toBeTruthy()
  const submit = button('保存部位互动')
  fireEvent.click(submit)
  expect(submit.disabled).toBe(true)
  fireEvent.click(submit)
  expect(save).toHaveBeenCalledTimes(2)
  await act(async () => complete())
  let later!: () => void
  vi.mocked(previewPartReply).mockImplementation(() => new Promise(resolve => {
    later = () => resolve({ source: 'author', partId: 'ear-left', line: '旧形象反馈' })
  }))
  tap('点左耳')
  tap('静音试演')
  ui.rerender(<PartStudio {...props} pet={{ ...pet, revision: pet.revision + 1 }} />)
  await act(async () => later())
  expect(screen.queryByText('旧形象反馈')).toBeNull()
  expect(screen.getByText('未锁')).toBeTruthy()
})

it('does not open a model-only pack on the flat view or bind to a different owner installation', () => {
  const ui = render(<PartStudio {...props} pack={{ ...pack, kinds: [] }} />)
  expect(screen.queryByText('点左耳')).toBeNull()
  expect(screen.getByText('点节点')).toBeTruthy()
  ui.rerender(<PartStudio {...props} pet={{ ...pet, packId: 'other' }} />)
  expect(screen.getByRole('alert').textContent).toContain('重新选择')
  expect(previewPartReply).not.toHaveBeenCalled()
})

it('reads the native model handle independently of owner edits and refuses an unbound read', () => {
  const modelOnly: Pack = { ...pack, kinds: [] }
  const ui = render(<PartStudio {...props} pack={modelOnly} />)
  const version = () => screen.getByLabelText('模型版本').textContent
  expect(version()).toBe('installed-model-r1')
  ui.rerender(<PartStudio {...props} pack={modelOnly} pet={{ ...pet, revision: pet.revision + 1 }} />)
  expect(version()).toBe('installed-model-r1')
  ui.rerender(<PartStudio {...props} pack={{ ...modelOnly, modelRevision: 'next-model' }} />)
  expect(version()).toBe('next-model')
  ui.rerender(<PartStudio {...props} pack={{ ...modelOnly, modelRevision: undefined }} />)
  expect(screen.queryByText('点节点')).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('重新选择')
})

it('keeps the actual editor draft and undo history across cleanup, then saves against the new revision', async () => {
  const old: PartDesign = { packId: 'old', hotspots: pack.hotspots, interactions: {} }
  const kept: PartDesign = { ...old, packId: 'kept' }
  const owner = { ...pet, partDesigns: { old, kept } }
  const shelf = { packs: [pack, { ...pack, packId: kept.packId }], packsReady: true, loading: false,
    library: { id: pack.packId, name: pack.displayName, lines: [] }, reload: vi.fn() }
  const commit = vi.fn(async (_revision: number, _change: PartChange) => {})
  const page = (revision = 0, writable = true) => <PartWorkbench api={studioApi} shelf={shelf} studio={defaultStudio()}
    pets={[owner]} pet={{ ...owner, revision, partDesigns: revision ? { kept } : { old, kept } }}
    busy={false} onDirty={dirty} onSelect={vi.fn()} onSave={writable ? change => commit(revision, change) : undefined}
    onAffinityBusy={vi.fn()} onAffinityDirty={vi.fn()} chat={undefined} />
  const ui = render(page())
  tap('切换锁')
  fireEvent.click(screen.getByText(/管理部位设计 · 已用 2\/16/))
  expect(screen.getByText('在库 · 立绘')).toBeTruthy()
  expect(screen.queryByLabelText('清理设计 kept')).toBeNull()
  tap('清理设计 old')
  commit.mockRejectedValueOnce('写入失败')
  await act(async () => tap('确认清理这套设计'))
  expect(screen.getByText('写入失败')).toBeTruthy()
  ui.rerender(page(0, false))
  expect(screen.getByText('已锁')).toBeTruthy()
  expect(button('保存部位互动').disabled).toBe(true)
  ui.rerender(page())
  fireEvent.click(screen.getByText(/管理部位设计 · 已用 2\/16/))
  tap('清理设计 old')
  await act(async () => tap('确认清理这套设计'))
  expect(commit).toHaveBeenLastCalledWith(0, { forgetPartDesign: 'old' })
  ui.rerender(page(1))
  expect(screen.getByText(/管理部位设计 · 已用 1\/16/)).toBeTruthy()
  expect(screen.getByText('已锁')).toBeTruthy()
  expect(dirty).toHaveBeenLastCalledWith(true)
  tap('撤销')
  expect(screen.getByText('未锁')).toBeTruthy()
  tap('重做')
  expect(screen.getByText('已锁')).toBeTruthy()
  await act(async () => tap('保存部位互动'))
  expect(commit).toHaveBeenLastCalledWith(1, { partDesign: expect.objectContaining({ packId: pack.packId }) })
  ui.rerender(page(2))
  expect(screen.getByText('未锁')).toBeTruthy()
})
