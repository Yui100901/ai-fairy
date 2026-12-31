import { expect, it } from 'vitest'
import { validHotspots } from '../../appearance/hotspots'
import { hitThreshold } from '../../appearance/frame'
import { partById, standardParts } from './parts'
import { recognizeParts } from './recognition'
import { adopt, checkZone, duplicate, freeId } from './zoneDraft'

function mask(width = 100, height = 100) {
  const data = new Uint8ClampedArray(width * height * 4)
  function paint(left: number, top: number, right: number, bottom: number, alpha = 255) {
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) data[(x + y * width) * 4 + 3] = alpha
  }
  return { width, height, data, paint }
}

function figure(chibi = true) {
  const img = mask()
  const neck = chibi ? 42 : 21
  img.paint(0, 0, 2, 2)
  img.paint(22, 5, 78, neck, hitThreshold)
  img.paint(45, neck, 55, neck + 4)
  img.paint(27, neck + 4, 73, neck + 9)
  img.paint(27, neck + 8, 33, 68)
  img.paint(67, neck + 8, 73, 68)
  img.paint(39, neck + 8, 61, 70)
  img.paint(39, 70, 46, 95)
  img.paint(54, 70, 61, 95)
  return img
}

it('uses anatomical side names, reciprocal pairs and real fallback parts', () => {
  expect(new Set(standardParts.map(p => p.id)).size).toBe(standardParts.length)
  for (const p of standardParts) {
    if (p.opposite) expect(partById(p.opposite)?.opposite).toBe(p.id)
    if (p.parent) expect(partById(p.parent)?.base).toBe(p.base)
  }
  expect(partById('ear-left')).toMatchObject({ name: '左耳', base: 'head' })
  expect(partById('hand-left')?.parent).toBe('arm-left')
})

it.each([true, false])('finds a neck, ignores padding and dust, and only swaps side labels on mirror (%s)', chibi => {
  const img = figure(chibi)
  const template = chibi ? 'chibi' : 'human'
  const { candidates, warnings, missing } = recognizeParts(img, template)
  expect(warnings).toEqual([])
  expect(missing).toEqual([])
  expect(candidates).toHaveLength(10)
  expect(candidates[0]).toMatchObject({ partId: 'head', x: .22, y: .05, width: .56, confidence: 'likely' })
  expect(candidates[0]!.height).toBeCloseTo(chibi ? .4 : .18, 1)
  expect(candidates.find(c => c.partId === 'hand-left')).toMatchObject({ x: .67, confidence: 'review' })
  expect(recognizeParts(img, template, true).candidates.find(c => c.partId === 'hand-left')?.x).toBe(.27)
  expect(candidates.every(c => !!c.reason)).toBe(true)

  const { zones, notes } = adopt(candidates, 'core:idle', ['head', 'body'], 4)
  expect(validHotspots(zones, () => ({ first: 2, last: 4 }))).toBe(true)
  expect(validHotspots(zones, () => ({ first: 2, last: 3 }))).toBe(false)
  expect(zones[0]).toMatchObject({ id: 'head-2', priority: 0, firstFrame: 4, lastFrame: 4, accepts: ['touch'] })
  expect(notes[0]).toMatchObject({ partId: 'head', source: 'offline' })
  expect(JSON.stringify(zones)).not.toMatch(/reason|confidence|source|locked|partId/)
})

it('asks for confirmation instead of inventing limbs on a solid costume', () => {
  const img = mask(1024, 1024)
  img.paint(256, 128, 768, 896)
  const { candidates, missing, warnings } = recognizeParts(img, 'human')
  expect(candidates.map(c => c.partId)).toEqual(['head','body'])
  expect(candidates.every(c => c.confidence === 'review')).toBe(true)
  expect(candidates[0]).toMatchObject({ x: .25, y: .125, width: .5 })
  expect(missing).toContain('hand-left')
  expect(warnings.join('')).toContain('头肩')
})

it('limits side animals to two visible legs with the near side kept consistent', () => {
  const img = mask()
  img.paint(10, 20, 90, 66)
  img.paint(20, 66, 30, 90)
  img.paint(70, 66, 80, 90)
  const left = recognizeParts(img, 'quadruped')
  const right = recognizeParts(img, 'quadruped', true)
  expect(left.missing).toEqual([])
  expect(left.candidates.every(c => c.confidence === 'review')).toBe(true)
  expect(left.candidates.find(c => c.partId === 'hand-left')?.x).toBe(.2)
  expect(right.candidates.find(c => c.partId === 'hand-right')?.x).toBe(.7)
  expect(right.candidates.find(c => c.partId === 'foot-right')?.x).toBe(.2)
  expect(right.candidates.map(c => c.partId)).not.toContain('foot-left')
})

it('fails closed on blank, almost opaque, tiny, malformed or multiple subjects', () => {
  const img = mask()
  const check = (warning: string) => {
    const result = recognizeParts(img, 'chibi')
    expect(result.candidates).toEqual([])
    expect(result.warnings.join('')).toContain(warning)
    expect(result.missing).toContain('head')
  }
  img.paint(0, 0, 100, 100, hitThreshold - 1)
  check('没有可见像素')
  img.paint(0, 0, 3, 5)
  check('太小')
  img.paint(10, 10, 40, 90)
  img.paint(60, 10, 90, 90)
  check('多个分离主体')
  img.paint(0, 0, 99, 100)
  check('透明背景')
  img.width = 80
  check('读取完整画面')
})

it('keeps explicit duplicates independent and reports collisions, invalid purposes, frames and geometry', () => {
  const id = 'x'.repeat(64)
  expect(freeId(id, [id])).toBe('x'.repeat(62) + '-2')
  const { zones, notes } = adopt(recognizeParts(figure(), 'human').candidates, 'core:idle', [], 2)
  const zone = zones[0]!, note = notes[0]!
  const moved = duplicate(zone, { ...note, locked: true }, 'core:walk', [zone.id], 3)
  expect(moved.zone).toMatchObject({ id: 'head-2', action: 'core:walk', firstFrame: 3, lastFrame: 3 })
  expect(moved.note).toEqual({ source: 'manual', partId: 'head', locked: false })
  expect(moved.zone.accepts).not.toBe(zone.accepts)
  const check = (patch: Partial<typeof zone>, ids: string[] = []) => checkZone({ ...zone, ...patch }, 'core:idle', 0, 4, ids)
  expect(check({})).toBeUndefined()
  expect(check({}, [zone.id])).toContain('重复')
  expect(check({ accepts: [] })).toContain('用途')
  expect(check({ priority: 256 })).toContain('优先级')
  expect(check({ lastFrame: 5 })).toContain('帧段')
  expect(check({ height: 1 })).toContain('画面内')
})
