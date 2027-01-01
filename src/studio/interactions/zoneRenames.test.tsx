// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Hotspot } from '../../appearance/hotspots'
import type { PartDesign } from '../../appearance/partBindings'
import { testPng } from '../../appearance/pngFixture'
import { defaults } from '../../profiles/model'
import type { Pack } from '../../wardrobe/Preview'
import { PartStudio, type PartStudioProps } from './PartStudio'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))

const visor: Hotspot = { id: 'visor', action: 'core:idle', base: 'head', priority: 4, accepts: ['touch'],
  x: .1, y: .1, width: .3, height: .3, shape: 'rect' }
const belly: Hotspot = { ...visor, id: 'belly', base: 'body', y: .6, priority: 8 }
const pack: Pack = {
  packId: 'sample', displayName: '测试原画', attribution: '', actions: ['idle', 'happy'], counts: { idle: 1, happy: 1 },
  kinds: ['still'], hasAudio: false, hasPoster: false, bytes: 256, warnings: [], regions: [],
}
const save = vi.fn<PartStudioProps['onSave']>()
const button = (name: string) => screen.getByText(name, { selector: 'button' }) as HTMLButtonElement
const click = (name: string) => fireEvent.click(button(name))
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const change = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const rename = (id: string) => change('热区编号', id)

beforeEach(() => {
  save.mockResolvedValue(undefined)
  invoke.mockImplementation(async (command: string, args: { action?: string }) => {
    if (command === 'query_action_catalog') return { items: [] }
    if (command === 'resolve_pack_action') return {
      requestedAction: args.action, resolvedAction: args.action, catalogRevision: 8, regions: [],
      candidates: [{ kind: 'still', assetId: 1, frameCount: 1 }],
    }
    if (command === 'read_pack_still') return testPng()
    throw Error('unexpected ' + command)
  })
  vi.stubGlobal('createImageBitmap', async () => ({ width: 120, height: 80, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ drawImage() {} } as unknown as CanvasRenderingContext2D)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks() })

async function open(design: PartDesign) {
  const pet = { ...defaults().pets[0]!, packId: pack.packId, partDesigns: { sample: design } }
  const view = render(<PartStudio pet={pet} pack={pack} chat={undefined} onSave={save} />)
  await screen.findByLabelText('热区编号')
  return view
}

it.each([
  { id: 'visor', part: '', final: 'visor-edge' },
  { id: 'forehead', part: 'crown', final: 'belly' },
])('isolates a locked $id through duplicate IDs, correction, undo and save', async ({ id, part, final }) => {
  const bindings: Record<string, string> = part ? { [id]: part } : {}
  const view = await open({ packId: pack.packId, hotspots: [{ ...visor, id }, belly],
    interactions: { zones: { ...bindings, belly: 'body' } },
    notes: { [id]: { source: 'offline', locked: true }, belly: { source: 'author', locked: false } } })
  click('belly · 8')
  rename(id)
  expect(screen.getByText(/编号与其他位置重复/)).toBeTruthy()
  expect(button('保存部位互动').disabled).toBe(true)
  click(id + ' · 4 · 已锁定')
  expect(field('部位编号').value).toBe(part)
  expect(field('锁定热区').checked).toBe(true)
  click(id + ' · 8')
  expect(field('部位编号').value).toBe('body')
  rename('belly')
  click('撤销')
  expect(button('保存部位互动').disabled).toBe(true)
  click('重做')
  expect(field('热区编号').value).toBe('belly')
  expect(button('保存部位互动').disabled).toBe(false)
  if (final !== 'belly') {
    rename(id)
    rename(final)
  }
  expect(save).not.toHaveBeenCalled()
  await act(async () => { click('保存部位互动') })
  const saved = save.mock.lastCall![0]!
  expect(saved.interactions.zones).toEqual({ ...bindings, [final]: 'body' })
  expect(saved.notes).toEqual({ [id]: { source: 'offline', locked: true }, [final]: { source: 'manual', locked: false } })
  view.unmount()
  await open(saved)
  expect(field('部位编号').value).toBe(part)
  expect(field('锁定热区').checked).toBe(true)
  click(final + ' · 8')
  expect(field('部位编号').value).toBe('body')
})

it('keeps both mappings when switching poses and resolving the duplicate by editing the other pose', async () => {
  await open({ packId: pack.packId, hotspots: [visor, { ...belly, action: 'core:happy' }],
    interactions: { zones: { visor: 'ear-left', belly: 'body' } } })
  rename('belly')
  expect(button('保存部位互动').disabled).toBe(true)
  change('标定姿势', 'core:happy')
  await screen.findByText('belly · 8')
  expect(field('部位编号').value).toBe('body')
  rename('torso')
  expect(button('保存部位互动').disabled).toBe(false)
  await act(async () => { click('保存部位互动') })
  expect(save.mock.lastCall![0]!.interactions.zones).toEqual({ belly: 'ear-left', torso: 'body' })
})
