// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { afterEach, expect, it, vi } from 'vitest'
import sample from '../../docs/solo.sample.json'
import { defaults, type Snapshot } from '../profiles/model'
import { initialService } from '../voice/tts'
import { profile, type Info } from './host'
import { readSolo } from './manifest'
import { ServicesPanel } from './ServicesPanel'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const state: Info = {
  manifest: { ...readSolo(JSON.stringify(sample)), preset: 'full', optional: ['systemVoice', 'networkVoice'] },
  preferences: { muted: false, through: false, topmost: true, scale: 1 },
  content: { libraryId: 'lines', autoLines: 2, hasFlat: true }, services: true, status: 'ready',
  copies: { extra: 0, mode: 'sync' }, key: 'sample', hostVersion: '1', tray: false, shown: true,
  canThrough: false, canTopmost: true,
}
const service = { ...initialService('openai'), serviceId: 'reader', revision: 8, enabled: true,
  url: 'https://example.test/v1', model: 'local', defaults: { voice: 'sample' } }
const permission = { libraryId: 'lines', serviceId: 'reader', revision: 8 }
function snapshot(revision: number, enabled: boolean, granted = false): Snapshot {
  return { ...defaults(), tts: { services: [service], revision: 1, global: { serviceId: service.serviceId } },
    pets: [{ ...profile(state), revision, tts: { disabled: !enabled }, grant: granted ? permission : undefined }] }
}
const rpc = vi.mocked(invoke)
const voice = () => screen.getByLabelText('允许本只朗读') as HTMLInputElement
const click = (node: HTMLElement) => act(async () => { fireEvent.click(node) })

async function mount(initial: Snapshot) {
  const stop = vi.fn()
  vi.mocked(listen).mockResolvedValue(stop)
  rpc.mockResolvedValueOnce(initial)
  const view = render(<ServicesPanel state={state} />)
  await screen.findByLabelText('允许本只朗读')
  const [event, refresh] = vi.mocked(listen).mock.calls.find(([name]) => name === 'solo-services-changed')!
  async function update(next: Snapshot) {
    rpc.mockResolvedValueOnce(next)
    await act(async () => { refresh({ id: 1, event, payload: null }) })
    expect(rpc).toHaveBeenLastCalledWith('solo_services')
  }
  return { update, stop, view }
}

it('waits for the host refresh on both voice switches and never renders a returned snapshot', async () => {
  const { update } = await mount(snapshot(4, false))
  for (const [revision, enabled] of [[4, true], [5, false]] as const) {
    const next = snapshot(revision + 1, enabled)
    rpc.mockResolvedValueOnce(next)
    await click(voice())
    expect(rpc).toHaveBeenLastCalledWith('solo_voice', { revision, enabled })
    expect(voice().checked).toBe(!enabled)
    expect(screen.queryByRole('status')).toBeNull()
    await update(next)
    expect(voice().checked).toBe(enabled)
    expect(!!screen.queryByText('语音服务')).toBe(enabled)
  }
})

it('sends the selected endpoint revision for grant and null for revocation', async () => {
  const { update } = await mount(snapshot(7, true))
  const grant = screen.getByText('确认授权场景朗读')
  rpc.mockRejectedValueOnce('版本已变化')
  await click(grant)
  expect(screen.getByRole('alert').textContent).toBe('版本已变化')
  rpc.mockResolvedValueOnce(snapshot(8, true, true))
  await click(grant)
  expect(rpc).toHaveBeenLastCalledWith('solo_grant', { revision: 7, permission })
  expect(screen.queryByRole('alert')).toBeNull()
  await update(snapshot(8, true, true))
  rpc.mockResolvedValueOnce(snapshot(9, true))
  await click(screen.getByText('撤销场景朗读授权'))
  expect(rpc).toHaveBeenLastCalledWith('solo_grant', { revision: 8, permission: null })
  await update(snapshot(9, true))
  expect(screen.queryByText('撤销场景朗读授权')).toBeNull()
  expect(screen.getByText('确认授权场景朗读')).toBeTruthy()
})

it('keeps pending replies from restoring the panel after close', async () => {
  const { view, stop } = await mount(snapshot(2, true))
  let finish!: (value: Snapshot) => void
  rpc.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await click(voice())
  expect(voice().matches(':disabled')).toBe(true)
  view.unmount()
  await act(async () => { finish(snapshot(3, false)) })
  expect(stop).toHaveBeenCalledOnce()
  expect(screen.queryByLabelText('允许本只朗读')).toBeNull()
  expect(rpc).toHaveBeenCalledTimes(2)
})

it('does not revive an invalidated service from a late grant reply', async () => {
  const { update } = await mount(snapshot(3, true))
  let finish!: (value: Snapshot) => void
  rpc.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  await click(screen.getByText('确认授权场景朗读'))
  await update({ ...snapshot(5, false), status: 'unavailable' })
  await act(async () => { finish(snapshot(4, true, true)) })
  expect(screen.getByRole('alert').textContent).toContain('本只的服务设置不可用')
  expect(screen.queryByText('撤销场景朗读授权')).toBeNull()
  expect(screen.queryByLabelText('允许本只朗读')).toBeNull()
})
