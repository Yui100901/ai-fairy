import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { generate } from './generate-models.mjs'
import { displayOrder } from '../src/appearance/model3d.ts'

test('offline model matrix is reproducible and covers independent images, covers and overrides', t => {
  assert.throws(() => generate(import.meta.dirname))
  const a = generate()
  t.after(() => rmSync(a, { recursive: true }))
  const b = generate()
  t.after(() => rmSync(b, { recursive: true }))
  const files = root => readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile()).map(file => join(file.parentPath, file.name).slice(root.length + 1)).sort()
  assert.deepEqual(files(a), files(b))
  const read = path => readFileSync(join(a, path))
  for (const name of files(a)) assert.deepEqual(read(name), readFileSync(join(b, name)))
  for (const [id, mode] of Object.entries({ M04: '3d', M05: '3d', M06: '2d', M07: '2d', M08: '2d', M09: '3d' })) {
    const manifest = JSON.parse(read(id + '/manifest.json'))
    const look = JSON.parse(read(join(id, manifest.appearance)))
    const plan = { ...look, candidates: Object.keys(look.assets ?? {}), posterAvailable: !!look.poster }
    assert.equal(displayOrder(plan, id)[0], mode)
    if (look.model) assert.ok(read(join(id, look.model.src)).length)
    if (look.assets && look.model) for (const override of ['2d', '3d']) {
      assert.equal(displayOrder(plan, id, { packId: id, mode: override })[0], override)
    }
  }
  // The two copyable snippets must describe the actual offline mixed pack.
  const guide = readFileSync(new URL('../docs/model-guide.md', import.meta.url), 'utf8')
  const examples = [...guide.matchAll(/^```json\r?\n([\s\S]+?)^```/gm)].map(match => JSON.parse(match[1]))
  assert.deepEqual(examples, [JSON.parse(read('M05/manifest.json')), JSON.parse(read('M05/appearance.json'))])
  assert.deepEqual(read('M05/shape.glb'), read('M02.glb'))
  function inspect(path) {
    const data = read(path)
    assert.equal(data.toString('ascii', 0, 4), 'glTF')
    assert.equal(data.readUInt32LE(4), 2)
    assert.equal(data.readUInt32LE(8), data.length)
    const end = 20 + data.readUInt32LE(12)
    const doc = JSON.parse(data.toString('utf8', 20, end))
    assert.equal(end + 8 + doc.buffers[0].byteLength, data.length)
    return doc
  }
  assert.equal(inspect('M01.glb').animations, undefined)
  const animated = inspect('M02.glb')
  assert.deepEqual(animated.animations.map(a => [a.name, animated.accessors[a.samplers[0].input].max[0]]),
    [['Breathe', 2], ['Hop', 1], ['Hop', 1.5], ['', 3]])
  const person = inspect('M03.vrm').extensions.VRMC_vrm
  assert.equal(Object.keys(person.humanoid.humanBones).length, 15)
  assert.equal(person.specVersion, '1.0')
  assert.deepEqual(Object.keys(person.expressions.preset), ['happy'])
  assert.throws(() => inspect('E01.glb'))
  assert.equal(inspect('E02.glb').meshes[0].primitives[0].attributes.POSITION, 999)
  assert.equal(inspect('E03.glb').asset.version, '1.0')
  assert.ok(inspect('E04.glb').extensionsRequired.length)
  assert.ok(inspect('E05.glb').buffers[0].uri)
  assert.equal(inspect('E06.glb').nodes.length, 2049)
  assert.ok(inspect('E07.glb').extensions.VRMC_vrm)
})
