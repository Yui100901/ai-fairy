// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import paper from '../schemas/ai-fairy-actions-v1.paper.json'
import picnic from '../schemas/picnic/actions.json'
import look from '../schemas/picnic/2d/appearance.json'
import flat from '../schemas/picnic/2d/bindings.json'
import glb from '../schemas/picnic/glb/bindings.json'
import vrm from '../schemas/picnic/vrm/bindings.json'
import { validateActionLibrary } from '../src/appearance/actionProtocol'
import { listRules, queryCatalog, type CatalogItem } from '../src/appearance/catalog'
import { autoView } from '../src/appearance/model3d'
import { resolveAction, type Plan } from '../src/appearance/pack'
import { inspectDemo } from '../src/play/inspectDemo'
import { sample } from '../src/play/score'
import { cueAt, stagePlan } from '../src/play/stagePlan'
import { defaults } from '../src/profiles/model'
import { checkRule, getRuleView, newRule } from '../src/profiles/ruleDraft'
import { inbox, opportunity, ruleHistory } from '../src/runtime/opportunity'
import { readRuntimeRules, selectRule } from '../src/runtime/rules'
import { prepareSingle } from '../src/runtime/single'
import { tryRules } from '../src/studio/actions/ruleTrial'

vi.mock('../src/appearance/catalog', async importOriginal => ({
  ...await importOriginal<typeof import('../src/appearance/catalog')>(), queryCatalog: vi.fn(), listRules: vi.fn(),
}))
vi.mock('../src/appearance/pack', async importOriginal => ({
  ...await importOriginal<typeof import('../src/appearance/pack')>(), resolveAction: vi.fn(),
}))

beforeEach(() => { vi.resetAllMocks() })

function checked(raw: unknown) {
  const result = validateActionLibrary(raw)
  if (!result.ok) throw Error(JSON.stringify(result.diagnostics))
  return result.value
}

const library = checked(picnic)
const bite = library.atoms[0]!
const snack = library.composites[0]!
const rule = library.rules[0]!
const card: CatalogItem = { ...snack, actionId: snack.id, sourceId: library.id, sourceKind: 'library',
  version: library.revision, kind: 'composite', composite: snack, broadcast: false }
const pet = { ...defaults().pets[0]!, enabled: true, packId: '2d' }

function material(packId: string, action: string): Plan {
  const base: Plan = { requestedAction: action, resolvedAction: action, catalogRevision: 7,
    idleStillId: null, regions: [], posterAvailable: false, candidates: [] }
  if (packId === '2d') {
    const clip = flat['picnic:bite'][0]!
    return { ...base, candidates: [{ kind: 'strip', assetId: 1, frameCount: 12, perStrip: 12,
      fps: 12, hasAudio: false, hasPoster: false, cut: { ...clip, mode: 'hold' } }] }
  }
  const type = packId === 'vrm' ? 'vrm' : 'glb'
  const clip = (type === 'vrm' ? vrm : glb)['picnic:bite'][0]!
  return { ...base, model: { type, assetId: 0, clips: {}, expressions: [], view: autoView,
    animations: [{ name: 'Taste', duration: 2.5 }] }, modelBinding: {
    packId, revision: 'v1', slots: [{ action, clips: [
      { index: clip.clip, weight: clip.weight, cut: { ...clip, mode: 'hold' } },
    ] }],
  } }
}

it('matches the dimensions and frame rate of the local art generator in the guide', () => {
  const parent = mkdtempSync(join(tmpdir(), 'fairy-picnic-'))
  try {
    const folder = execFileSync(process.execPath, ['scripts/generate-test-pack.mjs', parent], { encoding: 'utf8' }).trim()
    const { rest, cookie } = look.assets
    const original = JSON.parse(readFileSync(join(folder, 'appearance.json'), 'utf8'))
    expect(original.assets.bounce).toEqual(cookie)
    expect(original.assets.portrait).toEqual(rest)
    const png = readFileSync(join(folder, cookie.src))
    expect(png.readUInt32BE(16)).toBe(cookie.frameWidth * cookie.columns)
    expect(png.readUInt32BE(20)).toBe(cookie.frameHeight * cookie.rows)
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})

it('resolves the author kit on each display mode with the same action and both contacts', async () => {
  for (const packId of ['2d', 'glb', 'vrm']) {
    const cast = [{ ...pet, packId }]
    const preview = await inspectDemo(library, snack.id, cast, library.id, async (pack, id) => material(pack, id))
    expect(preview.support, preview.details.join(' ')).toBe('full')
    const score = preview.score!
    expect(score.sources?.get(bite.id)).toBe(library.id)
    const part = stagePlan(score, cast).parts[0]!
    expect(part.cues[0]?.action).toBe(bite.id)
    expect(sample(score, 400)).toMatchObject({ prop: { id: 'cookie' },
      roles: [{ action: bite.id, message: '好香呀！' }] })
    vi.mocked(resolveAction).mockImplementation(async (pack, action) => material(pack, action))
    const shortcut = await prepareSingle(card, cast[0]!, 'shortcut')
    expect(shortcut).toEqual(await prepareSingle(card, cast[0]!, 'rule'))
    expect(shortcut).toMatchObject({ duration: score.duration, substitute: false, beats: [{
      action: bite.id, at: 0, message: '好香呀！', prop: { kind: 'cookie', at: 0, duration: 1200 },
    }] })
    expect(resolveAction).toHaveBeenCalledWith(packId, bite.id, { petId: pet.id, sourceId: library.id })
    const times = bite.markers.map(marker => cueAt(part, marker.atMs))
    if (packId === '2d') expect(times.map(t => t.frame)).toEqual([3, 8])
    else expect(times.map(t => t.sourceMs)).toEqual([500, 900])
  }
})

it('keeps rehearsal isolated, draws a single ticket and scopes the rule to its owner and appearance', async () => {
  const template: CatalogItem = { ...rule, actionId: rule.id, sourceId: library.id, sourceKind: 'library',
    slots: 1, tags: [], version: library.revision, kind: 'rule', rule, broadcast: false }
  vi.mocked(queryCatalog).mockResolvedValue({ revision: 7, items: [card, template] })
  vi.mocked(listRules).mockResolvedValue([])
  vi.mocked(resolveAction).mockImplementation(async (pack, action) => material(pack, action))
  const view = await getRuleView(pet)
  expect(view.rules).toEqual([])
  expect(view.templates).toEqual([template])
  const saved = newRule(pet, view, view.templates[0])
  expect(checkRule(saved)).toBeUndefined()
  expect(saved).toMatchObject({ actionId: snack.id, enabled: true, event: 'pet.head',
    sourceId: library.id, allowFallback: false, cooldownMs: 3000 })
  const other = { ...pet, id: 'second' }
  const books = await readRuntimeRules([pet, other], async () => [saved])
  expect([...books.keys()]).toEqual([pet.id])
  const history = ruleHistory()
  const random = vi.fn(() => 0)
  const event = opportunity('house', 'pet.head', pet.id, 0, 'sample', 100)
  expect(await tryRules(library, { event: event.name, elapsed: 100, sinceLast: 60_000, near: false,
    familiar: false, alone: true, busy: false })).toBeUndefined()
  const demo = await inspectDemo(library, snack.id, [pet], library.id)
  expect(demo.support).toBe('full')
  expect(random).not.toHaveBeenCalled()
  const mailbox = inbox(pet.id)
  expect(mailbox.receive(event, 100, true)).toBe(true)
  const result = await selectRule(books.get(pet.id)!, history, event, {}, { now: () => 100, random }, () => true)
  expect(result?.target).toMatchObject({ sourceId: library.id, actionId: snack.id, substitute: false,
    beats: [{ action: bite.id, message: '好香呀！' }] })
  expect(result?.commit(100)).toBe(true)
  expect(result?.commit(100)).toBe(false)
  expect(mailbox.receive({ ...event, member: 1 }, 101, true)).toBe(false)
  expect(history.candidates([saved], { ...event, eventId: 'during-cooldown' }, {}, 101)).toEqual([])
  const ready = opportunity('window', 'pet.head', pet.id, 0, 'after-cooldown', 3100)
  expect(history.candidates([saved], ready, {}, 3100)).toEqual([saved])
  expect(random).toHaveBeenCalledOnce()
  expect(resolveAction).toHaveBeenCalledWith(pet.packId, bite.id, { petId: pet.id, sourceId: library.id })
  expect((await readRuntimeRules([{ ...pet, packId: 'vrm' }], async () => [saved])).size).toBe(0)
  expect((await readRuntimeRules([pet], async () => [{ ...saved, enabled: false }])).size).toBe(0)
})

it('requires explicit fallback consent and reports version mismatch before offering a preview', async () => {
  const cast = [{ ...pet, packId: null }]
  const demo = await inspectDemo(library, snack.id, cast, library.id)
  expect(demo.support).toBe('substitute')
  expect(demo.details.join(' ')).toContain('core:playing')
  await expect(prepareSingle(card, pet, 'rule', false, async () => 'core:playing')).rejects.toThrow('缺少')
  const accepted = await prepareSingle(card, pet, 'rule', true, async () => 'core:playing')
  expect(accepted).toMatchObject({ substitute: true, beats: [{ action: 'core:playing' }] })
  const broken = structuredClone(library)
  broken.dependencies![0]!.major += 1
  const blocked = await inspectDemo(broken, snack.id, cast, library.id)
  expect(blocked.support).toBe('review')
  expect(blocked.score).toBeUndefined()
  expect((await inspectDemo(library, snack.id, cast, library.id)).support).toBe('substitute')
})

it('projects the published paper examples with one or two complete transfers', async () => {
  const lib = checked(paper)
  for (const scene of lib.composites) {
    const cast = ['2d', 'glb', 'vrm'].slice(0, scene.slots).map((packId, i) => ({ ...pet, packId, id: 'actor-' + i }))
    const preview = await inspectDemo(lib, scene.id, cast, lib.id, async (pack, action) => material(pack, action))
    expect(preview.support, preview.details.join(' ')).toBe('full')
    const stage = stagePlan(preview.score!, cast)
    expect(stage.flights.map(({ from, to }) => [from.slot, from.atMs, to.slot, to.atMs]))
      .toEqual([[0, 400, 1, 1200], [1, 2400, 2, 3200]].slice(0, scene.slots - 1))
    expect((await inspectDemo(lib, scene.id, cast.slice(1), lib.id, async (pack, action) => material(pack, action))).score)
      .toBeUndefined()
  }
})
