// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { CatalogItem } from '../src/appearance/catalog'
import { bindActions, type SoloCatalog } from '../src/solo/actions'
import { ActionPicker } from '../src/solo/ActionPicker'
import { profile, type Info } from '../src/solo/host'
import { readSolo } from '../src/solo/manifest'
import type { Selection } from '../src/solo/export'

afterEach(cleanup)
const snack: CatalogItem = {
  sourceId: 'cafe', sourceKind: 'library', actionId: 'picnic:snack', version: 1,
  name: '午后点心', kind: 'composite', tags: [], entries: ['shortcut', 'rule'], slots: 1, broadcast: false,
  composite: { id: 'picnic:snack', name: '午后点心', tags: [], entries: ['shortcut', 'rule'], slots: 1,
    segments: [{ id: 'bite', startMs: 0, durationMs: 1000, steps: [
      { id: 'pose', kind: 'body', slot: 0, action: 'core:happy', atMs: 0, durationMs: 1000 },
      { id: 'cookie', kind: 'prop', prop: 'cookie', optional: true, slot: 0, atMs: 0, durationMs: 500 },
      { id: 'line', kind: 'dialogue', slot: 0, text: '来一口', atMs: 0, durationMs: 500 },
    ] }] },
}
const happy: CatalogItem = {
  sourceId: 'cafe', sourceKind: 'library', actionId: 'core:happy', version: 1,
  name: '开心', kind: 'atom', tags: [], entries: ['shortcut', 'rule'], slots: 1, broadcast: false,
  atom: { id: 'core:happy', name: '开心', tags: [], entries: ['shortcut', 'rule'], durationMs: 800, markers: [] },
}

it('shares the recipient catalog across shortcuts, idle rules and lines with no publisher', async () => {
  const manifest = JSON.parse(readFileSync('docs/solo.sample.json', 'utf8'))
  manifest.pet.shortcuts = ['head', 'cafe/picnic:snack']
  const state: Info = {
    manifest: readSolo(JSON.stringify(manifest)), hostVersion: 'test', key: 'a'.repeat(64),
    preferences: { scale: 1, muted: false, topmost: true, through: false },
    status: 'fresh', copies: { extra: 2, mode: 'sync' }, shown: true, tray: false, canThrough: false, canTopmost: true,
  }
  const pet = profile(state)
  const catalog: SoloCatalog = {
    revision: 1, items: [snack, happy],
    candidates: [{ petId: pet.id, appearanceId: pet.appearance, sourceId: 'cafe', ruleId: 'local:snack',
      event: 'pet.idle', actionId: 'picnic:snack', enabled: true, order: 0, weight: 1, priority: 0,
      cooldownMs: 0, afterMs: 0, allowFallback: false }],
  }
  const { shortcut, resolveRule, lineAction } = bindActions(pet, catalog)
  expect(await shortcut('cafe/picnic:snack', 1)).toBe(snack)
  await expect(shortcut('cafe/core:happy', 1)).rejects.toThrow()
  await expect(shortcut('cafe/picnic:snack', 2)).rejects.toThrow()
  const rule = catalog.candidates[0]!
  const choice = { variant: rule, target: rule }
  expect(await resolveRule(choice, 2)).toBeUndefined()
  expect(await resolveRule({ ...choice, target: happy }, 1)).toBeUndefined()
  const sequence = await resolveRule(choice, 1)
  expect(sequence?.beats.filter(b => b.message)).toEqual([{ action: 'core:happy', at: 0, message: '来一口',
    prop: { kind: 'cookie', at: 0, duration: 500 } }])
  expect((await lineAction(pet, 'cafe/core:happy'))?.actionId).toBe('core:happy')
  expect(await lineAction(pet, 'cafe/picnic:snack')).toBeUndefined()
  expect(await lineAction(pet, 'other/core:happy')).toBeUndefined()
})

it('offers only published single shortcuts on demand and requires explicit removal consent', async () => {
  const read = vi.fn(async () => ({ revision: 1, items: [snack, happy] }))
  const patch = vi.fn()
  function Wizard() {
    const [input, set] = useState<Selection>({
      source: { kind: 'pet', id: 'codex' }, program: '甜品', nickname: '小白', edition: '1.0.0',
      lines: true, audio: true, behavior: true, persona: true,
    })
    return <ActionPicker saved={['head', 'jump', 'sleep']} read={read} input={input}
      patch={next => { patch(next); set({ ...input, ...next }) }} />
  }
  const { container } = render(<Wizard />)
  expect(read).not.toHaveBeenCalled()
  const details = container.querySelector('details')!
  await act(async () => { details.open = true; fireEvent(details, new Event('toggle')) })
  fireEvent.click(screen.getByLabelText(/午后点心/))
  expect(patch).toHaveBeenCalledWith({ extras: ['cafe/picnic:snack'] })
  expect(screen.getByLabelText(/开心/).hasAttribute('disabled')).toBe(true)
  const remove = screen.getByLabelText(/允许移除/) as HTMLInputElement
  expect(remove.checked).toBe(false)
  fireEvent.click(remove)
  expect(patch).toHaveBeenLastCalledWith({ removeUnavailable: true })
})
