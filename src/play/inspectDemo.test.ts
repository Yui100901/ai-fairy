import { afterEach, expect, it, vi } from 'vitest'
import type { ActionId, ActionLibrary, CompositeAction } from '../appearance/actionProtocol'
import { readLibrary } from '../appearance/catalog'
import { resolveAction, type Plan } from '../appearance/pack'
import { defaults } from '../profiles/model'
import { inspectDemo } from './inspectDemo'
import { sample, starMail } from './score'

vi.mock('../appearance/pack', () => ({ resolveAction: vi.fn() }))
afterEach(() => vi.resetAllMocks())
const pets = defaults().pets
const library = async (): Promise<ActionLibrary> => structuredClone(await readLibrary('builtin'))
function group(id: ActionId, name: string, keys: ActionId[]): CompositeAction {
  return { id, name, tags: [], entries: ['demo'], slots: keys.length, segments: [
    { id: 'opening', startMs: 0, durationMs: 1200, steps: keys.map((action, slot) => ({
      id: 'part' + slot, kind: 'body', action, slot, atMs: 0, durationMs: 1200,
    })) },
  ] }
}
function plan(resolvedAction: string, assetId = 1): Plan {
  return { resolvedAction, regions: [], posterAvailable: false, idleStillId: null, candidates: [
    { assetId, kind: 'strip', frameCount: 12, fps: 10, perStrip: 12, hasAudio: false, hasPoster: false },
  ] }
}

it('inspects a broadcast in casting order and rejects duplicate participants', async () => {
  const lib = await library()
  const happy = await inspectDemo(lib, 'core:happy', [...pets].reverse(), 'builtin')
  expect(happy.support).toBe('full')
  expect(happy.details[0]).toContain(pets[1]!.name)
  expect(sample(happy.score!, 0).roles.map(r => r.action)).toEqual(['happy', 'happy'])
  expect((await inspectDemo(lib, 'core:happy', [pets[0]!, pets[0]!], 'builtin')).support).toBe('unavailable')
  expect((await inspectDemo(lib, 'duet:wave', pets, 'builtin')).score).toBeUndefined()
  expect(resolveAction).not.toHaveBeenCalled()
})

it('reports a whole-scene substitution and the actual timeline without playing it', async () => {
  const lib = await library()
  const ride = group('demo:ride', '搭乘', ['duet:wave', 'duet:give'])
  const fly = group('demo:fly', '伴飞', ['core:moving', 'core:happy'])
  ride.fallback = fly.id
  lib.composites = [ride, fly]
  const result = await inspectDemo(lib, ride.id, pets, 'demo')
  expect(result.support).toBe('substitute')
  expect(result.details.join(' ')).toContain('整段替代为「伴飞」')
  expect(result.score?.title).toBe('伴飞')
  expect(sample(result.score!, 100).roles.map(r => r.action)).toEqual(['moving', 'happy'])
  expect((await inspectDemo(lib, ride.id, pets.slice(0, 1), 'demo')).support).toBe('unavailable')
})

it('swaps actors only for a better fit, keeps the source and pins the selected plans', async () => {
  const cast = pets.map((pet, i) => ({ ...pet, packId: 'pack-' + i }))
  const lib = await library()
  const scene = group('demo:gift', '送礼物', ['duet:give', 'duet:open'])
  lib.composites = [scene]
  vi.mocked(resolveAction).mockImplementation(async (pack, id) =>
    plan((pack === 'pack-0') === (id === 'duet:open') ? id : 'core:idle', pack.endsWith('0') ? 5 : 2))
  const result = await inspectDemo(lib, scene.id, cast, 'demo')
  expect(result.support).toBe('full')
  expect(result.score?.order).toEqual([1, 0])
  expect(result.details.join(' ')).toContain('换位')
  expect(result.details.join(' ')).toContain('序列帧 #2')
  expect(result.score?.plans?.[0]?.get('duet:give')?.candidates[0]?.assetId).toBe(2)
  expect(resolveAction).toHaveBeenCalledWith('pack-1', 'duet:give', { petId: pets[1]!.id, sourceId: 'demo' })
})

it('can inspect draft bindings without publishing a library or touching the live pack adapter', async () => {
  const draft = vi.fn(async (_pack: string, id: string) => plan(id, 77))
  const result = await inspectDemo(await library(), 'core:happy', [{ ...pets[0]!, packId: 'pack' }], 'draft', draft)
  expect(result.details.join(' ')).toContain('#77')
  expect(resolveAction).not.toHaveBeenCalled()
  expect(draft).toHaveBeenCalledOnce()
})

it('uses declared dependencies and withholds playback on review failures or a stale dependency', async () => {
  const lib: ActionLibrary = {
    id: 'author', format: 'ai-fairy-actions', version: 1, revision: 4,
    dependencies: [{ sourceId: 'builtin', major: 1, actions: ['core:happy'] }],
    atoms: [], composites: [group('demo:hello', '问好', ['core:happy'])], rules: [],
  }
  const result = await inspectDemo(lib, 'demo:hello', [pets[0]!], 'author')
  expect(result.score?.sources?.get('core:happy')).toBe('builtin')
  lib.dependencies![0]!.major = 2
  expect((await inspectDemo(lib, 'demo:hello', [pets[0]!], 'author')).support).toBe('review')
  vi.mocked(resolveAction).mockRejectedValue(new Error('expired'))
  const expired = await inspectDemo(await library(), 'core:happy', [{ ...pets[0]!, packId: 'pack' }], 'builtin')
  expect(expired.support).toBe('review')
  expect(expired.score).toBeUndefined()
})

it('rehearses the fifteen desktop encounters using default branches and no host commands', async () => {
  const lib = await library()
  const encounters = lib.composites.filter(item => item.id.startsWith('social:'))
  expect(encounters).toHaveLength(15)
  for (const item of encounters) {
    const result = await inspectDemo(lib, item.id, pets, 'builtin')
    expect(result.support, item.id).toBe(item.id === 'social:snack' ? 'substitute' : 'full')
    const score = result.score!
    expect(score.steps.every(step => ['body', 'dialogue'].includes(step.kind))).toBe(true)
    expect(sample(score, 0).roles).toHaveLength(2)
    if (item.id === 'social:snack') {
      expect(sample(score, 0).roles[0]!.action).toBe('playing')
      expect(sample(score, 2100).roles[0]!.message).toBe('分你一半！')
      expect(score.steps.some(step => step.text === '有人来了！')).toBe(false)
    }
  }
  expect(resolveAction).not.toHaveBeenCalled()
})

it('inspects every star mail rehearsal with two or three virtual actors and declared fallbacks', async () => {
  const cast = [...pets, { ...pets[0]!, id: 'dsh' }]
  for (const action of starMail.composites) {
    const result = await inspectDemo(starMail, action.id, cast.slice(0, action.slots), 'builtin')
    expect(result.score?.actions).toHaveLength(action.slots)
    expect(result.score?.steps.every(s => !s.action || s.action.startsWith('core:'))).toBeTruthy()
  }
})
