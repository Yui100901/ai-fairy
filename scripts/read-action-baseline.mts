// Offline import of the pre-migration inventory. Never evaluate archived
// code or load the previous controller in a current application.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const revision = 'feb4731b6108e03e9390e84771134d7dc2a5c6eb'
const root = fileURLToPath(new URL('../', import.meta.url))
const fixture = new URL('../tests/support/action-baseline.json', import.meta.url)
const read = (path: string) => execFileSync('git', ['show', revision + ':' + path], { cwd: root, encoding: 'utf8' })
const parse = (path: string) => ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true)

function literal(node: ts.Expression): unknown {
  if (ts.isStringLiteral(node)) return node.text
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
    return node.kind === ts.SyntaxKind.TrueKeyword
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal)
  if (ts.isObjectLiteralExpression(node)) {
    const entries = node.properties.map(p => {
      assert(ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))
      return [p.name.text, literal(p.initializer)] as const
    })
    assert.equal(new Set(entries.map(([k]) => k)).size, entries.length, 'Duplicate key in ' + node.getSourceFile().fileName)
    return Object.fromEntries(entries)
  }
  throw Error('Expected literal data in ' + node.getSourceFile().fileName + ' at ' + node.pos)
}

function constant<T = Record<string, unknown>>(file: ts.SourceFile, name: string): T {
  for (const line of file.statements) {
    if (!ts.isVariableStatement(line)) continue
    for (const item of line.declarationList.declarations) {
      if (ts.isIdentifier(item.name) && item.name.text === name && item.initializer)
        return literal(item.initializer) as T
    }
  }
  throw Error('Missing ' + name + ' in ' + file.fileName)
}

function strings(node: ts.Node) {
  const values: string[] = []
  function visit(n: ts.Node) {
    if (ts.isStringLiteral(n)) values.push(n.text)
    else ts.forEachChild(n, visit)
  }
  visit(node)
  return values
}

function poseDefaults(file: ts.SourceFile, keys: string[]) {
  const fn = file.statements.filter(ts.isFunctionDeclaration).find(f => f.name?.text === 'actionPose')
  assert(fn?.body)
  const fallback = fn.body.statements.at(-1)
  assert(fallback && ts.isReturnStatement(fallback) && fallback.expression && ts.isStringLiteral(fallback.expression))
  const defaultPose = fallback.expression.text
  const poses = Object.fromEntries(keys.map(key => [key, defaultPose]))
  for (const line of fn.body.statements.filter(ts.isIfStatement)) {
    const result = line.thenStatement
    assert(ts.isReturnStatement(result) && result.expression && ts.isStringLiteral(result.expression))
    for (const key of strings(line.expression)) {
      assert(Object.hasOwn(poses, key))
      poses[key] = result.expression.text
    }
  }
  return poses
}

// The old lists can still be inspected in a shallow checkout during cutover.
export function readLegacyShortcuts(source: string) {
  const play = ts.createSourceFile('Play.tsx', source, ts.ScriptTarget.Latest, true)
  const choices = constant(play, 'choices')
  const feedback = constant(play, 'feedback')
  return {
    shortcuts: Object.fromEntries(Object.keys(choices).map(key => [key, [choices[key], feedback[key]]])),
    defaultShortcuts: constant<string[]>(play, 'defaultShortcuts'),
    maxShortcuts: constant<number>(play, 'maxShortcuts'),
  }
}

export function readLegacyStories(source: string) {
  return constant<string[][]>(ts.createSourceFile('duets.ts', source, ts.ScriptTarget.Latest, true), 'stories')
}

export function readEvents(source: string) {
  return constant(ts.createSourceFile('scenes.ts', source, ts.ScriptTarget.Latest, true), 'sceneAction')
}

function extract() {
  const actions = parse('src/appearance/actions.ts')
  const pose = actions.statements.filter(ts.isTypeAliasDeclaration).find(t => t.name.text === 'Pose')
  assert(pose)
  const names = constant(actions, 'actionNames')
  const scenes = parse('src/studio/scenes.ts')
  const social = constant(parse('src/social/scene.ts'), 'duets')
  // Durations were supplied by the native coordinator. Keep the published
  // frontend test inputs alongside the two old role tracks.
  const durations = constant(parse('src/social/scene.test.ts'), 'durations')
  assert.deepEqual(Object.keys(durations).sort(), Object.keys(social).sort())
  return {
    revision,
    names,
    poses: strings(pose.type),
    defaults: poseDefaults(scenes, Object.keys(names)),
    related: constant(parse('src/appearance/model3d.ts'), 'related'),
    ...readLegacyShortcuts(read('src/pet/Play.tsx')),
    events: constant(scenes, 'sceneAction'),
    social: Object.fromEntries(Object.keys(social).map(key => [key, [durations[key], social[key]]])),
    duet: JSON.parse(read('src/appearance/duetActions.json')),
    stories: readLegacyStories(read('src/play/duets.ts')),
  }
}

// Keep each legacy row on one line to make drift easy to review.
function format(value: unknown, depth = 0): string {
  const flat = JSON.stringify(value)
  if (depth >= 2 || flat.length <= 100) return flat
  assert(value && typeof value === 'object')
  const array = Array.isArray(value)
  const indent = '  '.repeat(depth)
  const lines = Object.entries(value).map(([key, item]) =>
    indent + '  ' + (array ? '' : JSON.stringify(key) + ': ') + format(item, depth + 1))
  return (array ? '[\n' : '{\n') + lines.join(',\n') + '\n' + indent + (array ? ']' : '}')
}

if (import.meta.main) {
  const data = extract()
  if (process.argv[2] === '--write') writeFileSync(fixture, format(data) + '\n')
  else assert.deepEqual(JSON.parse(readFileSync(fixture, 'utf8')), data)
  console.log('Verified archived actions at ' + revision)
}
