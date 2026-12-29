// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Settings } from '../src/solo/Settings'
import { profile, type Info } from '../src/solo/host'
import { readSolo, type Preset } from '../src/solo/manifest'
import { defaultTts, initialService } from '../src/voice/tts'
import { defaultBinding, defaultChat } from '../src/panels/chat/binding'
import type { Snapshot } from '../src/profiles/model'

const { invoke, listen } = vi.hoisted(() => ({
  invoke: vi.fn<(cmd: string, args?: unknown) => Promise<unknown>>(),
  listen: vi.fn(async (_name: string, _listener: () => void) => () => {}),
}))
vi.mock('@tauri-apps/api/core', async original => ({ ...(await original<object>()), invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen }))
const voices = vi.fn(() => [])
const fetch = vi.fn()

function fixture(preset: Preset) {
  const manifest = readSolo(readFileSync('docs/solo.sample.json', 'utf8'))
  manifest.preset = preset
  if (preset !== 'offline') manifest.required.push('chat', 'memory', 'networkVoice')
  const state: Info = {
    manifest, hostVersion: 'test', services: true, key: 'a'.repeat(64),
    preferences: { scale: 1, muted: false, topmost: true, through: false },
    status: 'fresh', copies: { extra: 2, mode: 'sync' }, shown: true, tray: true, canThrough: false,
    content: { hasFlat: false, persona: { style: '公开说明' }, libraryId: 'pack-' + manifest.release.slice(0, 24), autoLines: 3 },
  }
  const pet = { ...profile(state), tts: { disabled: true }, chat: { ...defaultBinding(), mode: 'off' as const } }
  const snapshot: Snapshot = { pets: [pet], tts: defaultTts(), chat: defaultChat(), status: 'ready',
    hasBackup: false, rosterRevision: 1, schemaVersion: 7 }
  invoke.mockImplementation(async command => command === 'solo_services' ? snapshot : undefined)
  return { state, pet, snapshot }
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('speechSynthesis', { getVoices: voices, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks() })

it.each(['offline', 'ai', 'full'] as const)('loads only the owner and keeps all services off initially for %s', async preset => {
  const { state } = fixture(preset)
  await act(async () => { render(<Settings state={state} />) })
  expect(screen.getByLabelText('允许本只朗读')).toBeTruthy()
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['solo_services'])
  expect(voices).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  expect(screen.queryByText('模型服务') !== null).toBe(preset !== 'offline')
  expect(screen.queryByText('作者的公开人设') !== null).toBe(preset !== 'offline')
  expect(screen.queryByText('公开说明')).toBeNull()
  if (preset !== 'offline') {
    await act(async () => { fireEvent.click(screen.getByText('与小白聊天')) })
    expect(screen.getByRole('dialog', { name: '精灵对话' })).toBeTruthy()
    expect(invoke.mock.calls.map(([command]) => command)).toEqual(['solo_services'])
  }
})

it('binds an explicit scene grant to the displayed destination and original only', async () => {
  const { state, snapshot, pet } = fixture('ai')
  const custom = { ...initialService('http'), enabled: true, serviceId: 'tts-one', revision: 3,
    url: 'http://localhost:18277/speak', template: '{"text":"{{text}}"}' }
  pet.tts.disabled = false
  snapshot.tts!.services.push(custom)
  snapshot.tts!.global.serviceId = custom.serviceId
  await act(async () => { render(<Settings state={state} />) })
  expect(screen.getByText(custom.url)).toBeTruthy()
  expect(screen.getByText(/3 句允许合成/)).toBeTruthy()
  expect(invoke).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent.click(screen.getByText('确认授权场景朗读')) })
  expect(invoke).toHaveBeenCalledWith('solo_grant', {
    revision: pet.revision, permission: { libraryId: state.content?.libraryId, revision: 3, serviceId: 'tts-one' },
  })
  expect(fetch).not.toHaveBeenCalled()
})

it('fails closed when the bridge returns another pet and retains desktop settings', async () => {
  const { state, pet } = fixture('full')
  pet.id = 'dsh'
  await act(async () => { render(<Settings state={state} />) })
  expect(screen.getByRole('alert').textContent).toContain('仍可离线陪伴')
  expect(screen.getByText('临时分身')).toBeTruthy()
  expect(screen.queryByText('模型服务')).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})
