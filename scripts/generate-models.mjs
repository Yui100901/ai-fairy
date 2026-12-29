// Offline synthetic test models, with no user assets. All byte offsets are
// relative to the single BIN chunk. Never write binary fixtures to the tree.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'

const integers = (...words) => {
  const b = Buffer.alloc(words.length * 4)
  words.forEach((word, i) => b.writeUInt32LE(word, i * 4))
  return b
}

function container(json, bytes) {
  const data = Buffer.from(JSON.stringify(json))
  const padded = Buffer.concat([data, Buffer.alloc((4 - data.length % 4) % 4, 32)])
  return Buffer.concat([
    integers(0x46546c67, 2, 28 + padded.length + bytes.length, padded.length, 0x4e4f534a),
    padded, integers(bytes.length, 0x004e4942), bytes,
  ])
}

function specimen() {
  const bytes = []
  const doc = {
    asset: { version: '2.0', generator: 'AI Fairy test' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [], meshes: [], materials: [],
    buffers: [{ byteLength: 0 }], bufferViews: [], accessors: [],
  }
  function accessor(rows, target) {
    const item = Buffer.alloc(rows.length * rows[0].length * 4)
    rows.flat().forEach((v, i) => item.writeFloatLE(v, i * 4))
    const bound = fn => rows[0].map((_, k) => Math.fround(fn(...rows.map(v => v[k]))))
    const bufferView = doc.bufferViews.length
    doc.bufferViews.push({ buffer: 0, byteOffset: doc.buffers[0].byteLength, byteLength: item.length, target })
    doc.buffers[0].byteLength += item.length
    bytes.push(item)
    return doc.accessors.push({
      bufferView, componentType: 5126, count: rows.length, type: rows[0].length === 1 ? 'SCALAR' : 'VEC3',
      min: bound(Math.min), max: bound(Math.max),
    }) - 1
  }
  function node(name, parent, translation, size, color = [0.04, 0.54, 0.63]) {
    const item = { name, translation }
    const id = doc.nodes.push(item) - 1
    if (parent != null) (doc.nodes[parent].children ??= []).push(id)
    if (size) {
      const material = doc.materials.push({
        pbrMetallicRoughness: { baseColorFactor: [...color, 1], metallicFactor: 0, roughnessFactor: 0.8 },
        doubleSided: true,
      }) - 1
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(i => size.map((s, j) => s * ((i >> j & 1) - 0.5)))
      const vertices = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3]]
        .flatMap(([a, b, c, d]) => [a, b, c, a, c, d]).map(i => corners[i])
      const primitive = { attributes: { POSITION: accessor(vertices, 34962) }, material }
      if (name === 'head') {
        primitive.targets = [{ POSITION: accessor(vertices.map(([x, y]) => [x * 0.22, -y * 0.28, 0]), 34962) }]
      }
      item.mesh = doc.meshes.push({ primitives: [primitive] }) - 1
    }
    return id
  }
  function motion(name, duration, path) {
    const input = accessor([[0], [duration / 2], [duration]])
    const output = accessor([[0, 0, 0], path, [0, 0, 0]])
    return { name, samplers: [{ input, output }], channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }] }
  }
  return { doc, node, motion, pack: () => container(doc, Buffer.concat(bytes)) }
}

export function glb(animated = false, change = () => {}) {
  const { doc, node, motion, pack } = specimen()
  const root = node('body', null, [0, 0, 0], [0.9, 0.7, 0.4])
  node('fin', root, [0.28, 0.49, 0], [0.22, 0.32, 0.18], [1, 0.48, 0.09])
  node('eye', root, [0.23, 0.11, 0.2], [0.12, 0.12, 0.1], [0.02, 0.04, 0.07])
  if (animated) doc.animations = [
    motion('Breathe', 2, [0, 0.1, 0]), motion('Hop', 1, [0.11, 0.14, 0]),
    motion('Hop', 1.5, [-0.12, 0, 0]), motion('', 3, [0, -0.1, 0]),
  ]
  change(doc)
  return pack()
}

export function vrm() {
  const { doc, node, pack } = specimen()
  const humanBones = {}
  function bone(name, ...args) {
    const id = node(name, ...args)
    humanBones[name] = { node: id }
    return id
  }
  const hips = bone('hips', null, [0, 0.86, 0], [0.34, 0.2, 0.2])
  const spine = bone('spine', hips, [0, 0.25, 0], [0.33, 0.36, 0.19])
  const head = bone('head', spine, [0, 0.43, 0], [0.41, 0.4, 0.34], [1, 0.55, 0.16])
  for (const side of ['left', 'right']) {
    const d = side === 'left' ? -1 : 1
    node(side + 'Dot', head, [d * 0.1, 0.01, 0.17], [0.04, 0.06, 0.02], [0.03, 0.03, 0.07])
    const thigh = bone(side + 'UpperLeg', hips, [d * 0.1, -0.23, 0], [0.14, 0.32, 0.14])
    const shin = bone(side + 'LowerLeg', thigh, [0, -0.34, 0], [0.13, 0.34, 0.14])
    bone(side + 'Foot', shin, [0, -0.22, 0.05], [0.14, 0.1, 0.23])
    const arm = bone(side + 'UpperArm', spine, [d * 0.31, 0.1, 0], [0.28, 0.11, 0.11])
    const elbow = bone(side + 'LowerArm', arm, [d * 0.26, 0, 0], [0.23, 0.09, 0.09])
    bone(side + 'Hand', elbow, [d * 0.17, 0, 0], [0.1, 0.12, 0.1], [1, 0.55, 0.16])
  }
  doc.extensionsUsed = ['VRMC_vrm']
  doc.extensions = { VRMC_vrm: {
    specVersion: '1.0',
    meta: {
      name: 'Block Pilot', version: '1.0', authors: ['AI Fairy fixtures'],
      licenseUrl: 'https://vrm.dev/licenses/1.0/', avatarPermission: 'everyone',
      allowRedistribution: false, creditNotation: 'required',
    },
    humanoid: { humanBones },
    expressions: { preset: { happy: { morphTargetBinds: [{ node: head, index: 0, weight: 1 }] } } },
  } }
  return pack()
}

export function generate(parent = tmpdir()) {
  const rel = relative(realpathSync(join(import.meta.dirname, '..')), realpathSync(parent))
  if (!isAbsolute(rel) && rel.split(sep)[0] !== '..') throw Error('请选择仓库外的目录')
  const out = mkdtempSync(join(parent, 'fairy-models-'))
  const save = (file, data) => writeFileSync(join(out, file), data)
  const json = (file, data) => save(file, JSON.stringify(data, null, 2) + '\n')
  const image = execFileSync(process.execPath, [join(import.meta.dirname, 'generate-test-pack.mjs'), '--minimal', out],
    { encoding: 'utf8' }).trim()
  const animated = glb(true)
  save('M01.glb', glb())
  save('M02.glb', animated)
  save('M03.vrm', vrm())
  const model = { type: 'glb', src: 'shape.glb', clips: { idle: 0, touched: 1 } }
  const flat = { assets: { rest: { type: 'image', src: 'rest.png' } }, actions: { idle: ['rest'] } }
  function pack(id, data) {
    mkdirSync(join(out, id))
    json(id + '/manifest.json', { format: 'ai-fairy', schemaVersion: 2, name: id, appearance: 'appearance.json' })
    json(id + '/appearance.json', data)
    if (data.model) copyFileSync(join(out, data.model.type === 'vrm' ? 'M03.vrm' : 'M02.glb'), join(out, id, data.model.src))
    if (data.assets || data.poster) copyFileSync(join(image, 'portrait.png'), join(out, id, 'rest.png'))
  }
  pack('M04', { model, poster: 'rest.png' })
  pack('M05', { model, ...flat, preferred: '3d' })
  pack('M06', { model, ...flat, preferred: '2d' })
  pack('M07', { model, ...flat })
  pack('M08', flat)
  pack('M09', { model: { type: 'vrm', src: 'pilot.vrm' }, regions: [
    { id: 'head', x: 0.28, y: 0.02, width: 0.44, height: 0.28 },
    { id: 'body', x: 0.31, y: 0.3, width: 0.38, height: 0.65 },
  ] })
  rmSync(image, { recursive: true })
  save('E01.glb', animated.subarray(0, -4))
  save('E02.glb', glb(false, d => { d.meshes[0].primitives[0].attributes.POSITION = 999 }))
  save('E03.glb', glb(false, d => { d.asset.version = '1.0' }))
  save('E04.glb', glb(false, d => { d.extensionsRequired = d.extensionsUsed = ['UNSUPPORTED_example'] }))
  save('E05.glb', glb(false, d => { d.buffers[0].uri = 'https://invalid.test/not-loaded' }))
  save('E06.glb', glb(false, d => { while (d.nodes.length <= 2048) d.nodes.push({}) }))
  save('E07.glb', vrm())
  return out
}

if (import.meta.main) console.log(generate(process.argv[2]))
