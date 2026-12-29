import { expect, it, vi } from 'vitest'
import { authorApi, type ActionDocument } from './api'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

it('binds edits to draft hashes and catalog revisions, preserving explicit skips and clip zero', async () => {
  const document: ActionDocument = {
    library: { format: 'ai-fairy-actions', version: 1, id: 'tea', revision: 2, atoms: [], composites: [], rules: [] },
    bindings: [
      { appearanceId: 'first', actionId: 'tea:bite', candidates: [{ clip: 0, inMs: 0 }] },
      { appearanceId: 'second', actionId: 'tea:bite', candidates: null },
    ],
  }
  invoke.mockResolvedValueOnce('second-hash').mockResolvedValueOnce({ token: 'proof' })
  const hash = await authorApi.save(document, 'first-hash')
  expect(invoke).toHaveBeenCalledWith('save_action_draft', { ...document, expected: 'first-hash' })
  const review = await authorApi.validate('tea', hash)
  expect(invoke).toHaveBeenCalledWith('validate_action_library', { id: 'tea', expected: 'second-hash' })
  await authorApi.publish(review.token)
  expect(invoke).toHaveBeenCalledWith('publish_action_library', { token: 'proof' })
  await authorApi.switch('tea', 1, 7)
  expect(invoke).toHaveBeenCalledWith('switch_action_library', { id: 'tea', version: 1, revision: 7 })
  await authorApi.switch('tea', null, 8)
  expect(invoke).toHaveBeenCalledWith('switch_action_library', { id: 'tea', version: null, revision: 8 })
  await authorApi.export('tea', 9)
  expect(invoke).toHaveBeenCalledWith('export_action_library', { id: 'tea', revision: 9 })
  await authorApi.discard('tea', hash)
  expect(invoke).toHaveBeenCalledWith('discard_action_draft', { id: 'tea', expected: hash })
})
