import { invoke } from '@tauri-apps/api/core'
import { beforeEach, expect, it, vi } from 'vitest'
import type { PartDesign } from '../../appearance/partBindings'
import { defaults } from '../../profiles/model'
import { previewPartReply } from './partTrial'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
beforeEach(() => { vi.resetAllMocks() })

const packId = 'pack-123456789012345678901234'
const pet = { ...defaults().pets[0]!, packId, revision: 17, accountRef: 'private',
  partDesigns: { [packId]: { packId, interactions: { rules: [] } } } }

it('passes the complete trial draft without private profile fields or a second command', async () => {
  const design: PartDesign = { packId, replaceSpatial: true, interactions: {
    spatial: [{ id: 'ear', base: 'head', partId: 'ear-left', priority: 2, target: 'bone:head', accepts: ['touch'] }],
    rules: [{ id: 'test', partId: 'head', gesture: 'stroke', line: '早呀' }],
  }, notes: { ear: { source: 'manual', locked: true } } }
  const reply = { partId: 'ear-left', matchedPart: 'head', source: 'owner', ruleId: 'test', line: '早呀' }
  vi.mocked(invoke).mockResolvedValue(reply)
  expect(await previewPartReply(pet, design, 'ear', 'stroke')).toEqual(reply)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('preview_part_reply', {
    request: { petId: pet.id, packId, visualRevision: 17, design, zoneId: 'ear', gesture: 'stroke' },
  })
})

it('previews an explicit return to the author settings and preserves a blocked result', async () => {
  const reply = { partId: 'bag', source: 'author', ruleId: 'mute', matchedPart: 'bag', reason: '此手势已禁用' }
  vi.mocked(invoke).mockResolvedValue(reply)
  expect(await previewPartReply(pet, null, 'stamp', 'release')).toEqual(reply)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('preview_part_reply', {
    request: { petId: pet.id, packId, visualRevision: 17, design: null, zoneId: 'stamp', gesture: 'release' },
  })
})

it('rejects stale owners, stale drafts and paths before invoking the selector', async () => {
  for (const profile of [{ ...pet, enabled: false }, { ...pet, packId: null }])
    await expect(previewPartReply(profile, null, 'ear', 'tap')).rejects.toThrow('形象')
  await expect(previewPartReply(pet, { packId: 'old', interactions: {} }, 'ear', 'tap')).rejects.toThrow('形象')
  await expect(previewPartReply(pet, null, '../private', 'tap')).rejects.toThrow('区域')
  expect(invoke).not.toHaveBeenCalled()
})
