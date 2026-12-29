// Keep the platform-neutral part of the S12 regression matrix executable in CI.
// This validates fixture coverage only; it does not claim graphical desktop or
// real Windows acceptance.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sample = JSON.parse(readFileSync('docs/solo.sample.json', 'utf8'))
const cases = JSON.parse(readFileSync('docs/solo.cases.json', 'utf8'))

assert.equal(sample.format, 'ai-fairy-solo')
assert.equal(sample.version, 1)
assert.equal(sample.pet?.name, '小白')
assert.ok(Array.isArray(sample.required) && sample.required.includes('play'))

const names = new Set(cases.map(item => item.name))
for (const name of ['builtin', 'transparent', 'glb', 'vrm', 'mixed', 'original',
  'future', 'old template', 'admin', 'missing', 'orphan', 'case collision']) {
  assert.ok(names.has(name), `solo matrix is missing ${name}`)
}

const positive = cases.filter(item => !item.error)
assert.deepEqual(positive.slice(0, 6).map(item => item.name),
  ['builtin', 'transparent', 'glb', 'vrm', 'mixed', 'original'])
const negative = cases.filter(item => item.error)
assert.ok(negative.length >= 12, 'matrix must retain malformed and downgrade cases')
for (const item of negative) assert.match(item.error, /^(format|upgrade|capability|invalid|reference|undeclared|duplicate|bounds)$/)

const mediaKinds = new Set(positive.flatMap(item => item.patch?.files?.map(file => file.kind) ?? []))
for (const kind of ['json', 'png', 'glb', 'vrm', 'mp3']) assert.ok(mediaKinds.has(kind), `matrix lacks ${kind}`)

console.log(`solo matrix: ${positive.length} valid variants, ${negative.length} rejection cases`)
