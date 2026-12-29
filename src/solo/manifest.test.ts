// @vitest-environment node
import { expect, it } from 'vitest'
import sample from '../../docs/solo.sample.json'
import cases from '../../docs/solo.cases.json'
import { effectiveFeatures, readSolo, soloFeatures, SoloError, verifySolo } from './manifest'

function merge(base: Record<string, unknown>, patch: Record<string, unknown>) {
  for (const [key, value] of Object.entries(patch)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      merge(base[key] as Record<string, unknown>, value as Record<string, unknown>)
    } else base[key] = value
  }
}

it.each(cases)('reads the shared envelope fixture $name', async ({ patch, error }) => {
  const manifest = structuredClone(sample)
  merge(manifest, patch)
  const json = JSON.stringify(manifest)
  if (error) {
    expect(() => readSolo(json)).toThrow(expect.objectContaining({ code: error, path: expect.stringMatching(/^\$/u) }))
  } else {
    const data = new TextEncoder().encode('abc'.repeat(manifest.files.length))
    expect(await verifySolo(json, data)).toEqual(manifest)
    if (data.length) {
      data[0] = 0
      await expect(verifySolo(json, data)).rejects.toMatchObject({ code: 'digest' })
      await expect(verifySolo(json, data.subarray(1))).rejects.toMatchObject({ code: 'bounds' })
    }
  }
})

it('rejects duplicate keys even if the second one is escaped', () => {
  const duplicate = JSON.stringify(sample).replace('"name":', '"name":"a","na\\u006de":')
  expect(() => readSolo(duplicate)).toThrow(SoloError)
  expect(() => readSolo(duplicate)).toThrow(/duplicate/u)
})

it('can only use granted features present in the template and manifest', () => {
  const full = readSolo(JSON.stringify({ ...sample, preset: 'full', optional: ['audio', 'memory', 'work'] }))
  expect(effectiveFeatures(full, soloFeatures, ['memory', 'networkVoice'])).toEqual(['play', 'audio', 'memory'])
  expect(effectiveFeatures(full, ['play'], ['memory'])).toEqual(['play'])
  expect(() => effectiveFeatures(full, [], soloFeatures)).toThrow(/capability/u)
})
