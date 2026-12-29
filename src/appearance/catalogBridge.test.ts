import { beforeEach, expect, it, vi } from 'vitest'
import { listRules, onCatalogChanged, patchBinding, patchRule, readBindings, type RulePatch } from './catalog'

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  isTauri: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => api)
vi.mock('@tauri-apps/api/event', () => api)

const target = { petId: 'codex', appearanceId: 'blue', sourceId: 'builtin', actionId: 'core:playing' } as const
const revisions = { profileRevision: 7, catalogRevision: 12 }
const rule: RulePatch = {
  ...target, ...revisions, event: 'pet.idle', priority: 10, weight: 1, order: 0, enabled: false,
  allowFallback: false, ruleId: 'local:play', cooldownMs: 0, afterMs: 0,
}

beforeEach(() => vi.clearAllMocks())

it('keeps browser previews read-only and independent of desktop state', async () => {
  api.isTauri.mockReturnValue(false)
  expect(await listRules('codex')).toEqual([])
  expect(await readBindings('codex', 'blue', 'core:playing', 'builtin')).toEqual([null, null])
  await expect(patchRule(rule)).rejects.toThrow(/桌面版/)
  await expect(patchBinding({ ...target, ...revisions, change: { type: 'skip' } })).rejects.toThrow(/桌面版/)
  expect(api.invoke).not.toHaveBeenCalled()
})

it('preserves explicit false and zero, version checks, skip and inheritance on the wire', async () => {
  api.isTauri.mockReturnValue(true)
  api.invoke.mockResolvedValueOnce(13).mockResolvedValueOnce(14).mockResolvedValueOnce(['skip', null])
  expect(await patchRule(rule)).toBe(13)
  const { profileRevision, catalogRevision, ...fields } = rule
  expect(api.invoke).toHaveBeenCalledWith('patch_action_rule', {
    patch: { profileRevision, catalogRevision, remove: false, rule: fields },
  })
  const patch = { ...target, profileRevision, catalogRevision: 13, change: { type: 'skip' as const } }
  expect(await patchBinding(patch)).toBe(14)
  expect(api.invoke).toHaveBeenCalledWith('patch_action_binding', { patch })
  expect(await readBindings('codex', 'blue', 'core:playing', 'builtin')).toEqual(['skip', null])
  expect(api.invoke).toHaveBeenCalledWith('read_action_bindings', {
    petId: 'codex', packId: 'blue', actionId: 'core:playing', sourceId: 'builtin',
  })
  await listRules('codex')
  expect(api.invoke).toHaveBeenCalledWith('list_action_rules', { petId: 'codex' })
})

it('passes catalog revisions through and releases subscriptions', async () => {
  api.isTauri.mockReturnValue(true)
  const stop = vi.fn()
  api.listen.mockResolvedValue(stop)
  const changed = vi.fn()
  const unsubscribe = await onCatalogChanged(changed)
  expect(api.listen).toHaveBeenCalledWith('action-catalog-changed', expect.any(Function))
  api.listen.mock.calls[0]![1]({ payload: { revision: 4, removed: 'tea' } })
  expect(changed).toHaveBeenCalledWith({ revision: 4, removed: 'tea' })
  unsubscribe()
  expect(stop).toHaveBeenCalledOnce()
})
