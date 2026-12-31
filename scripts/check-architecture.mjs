import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { posix as path } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

// Exceptions may only shrink. #558 resolver is used by its fixtures until #576.
const frozen = new Map([
  ['src/psychology/resolve.ts','6761190929b1eba16305ebbbda6464946fafe312e34d623277201d04efbcc434'],
])
const repository = 'src/psychology/repository.ts'
const protocol = new Map([
  ['read_psychology',[repository,'id']],
  ['my_psychology',[repository,'']],
  ['save_psychology',[repository,'enabled expectedRevision id local module']],
  ['save_psychology_presets',[repository,'expectedRevision presets']],
  ['read_psychology_presets',[repository,'']],
  ['validate_psychology',[repository,'module']],
])

function names(node) {
  if (!node) return ''
  if (!ts.isObjectLiteralExpression(node)) return '?'
  return node.properties.map(p => p.name?.text ?? '?').sort().join(' ')
}

export function check(file, source, registrations) {
  const errors = []
  if (/\.(test|spec|d)\.tsx?$/.test(file) || /\/(tests|__tests__)\//.test(file)) return errors
  if (frozen.has(file)) {
    if (createHash('sha256').update(source.replaceAll('\r\n','\n')).digest('hex') !== frozen.get(file))
      errors.push(file + ' — frozen #576 resolver changed')
    return errors
  }
  const typed = file.startsWith('src/psychology/engine/')
  if (typed && !/\/(options|model|index)\.ts$/.test(file)) errors.push(file+' — new engine module')
  const ast = ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true)
  const invoke = new Set(['invoke'])
  for (const statement of ast.statements) {
    const bindings = statement.importClause?.namedBindings
    if (bindings && ts.isNamedImports(bindings)) {
      for (const el of bindings.elements) if (el.propertyName?.text === 'invoke') invoke.add(el.name.text)
    }
  }
  function visit(node) {
    const fail = message => errors.push(file+':'+(ast.getLineAndCharacterOfPosition(node.getStart()).line+1)+' — '+message)
    const call = ts.isCallExpression(node)
    const spec = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier :
      call && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : undefined
    if (spec && ts.isStringLiteralLike(spec)) {
      const id = path.normalize(spec.text.startsWith('.') ? path.join(path.dirname(file),spec.text) : spec.text)
        .replace(/\.[jt]sx?$/, '')
      const typeOnly = node.isTypeOnly || node.importClause?.isTypeOnly
      if (/\bpsychology\/(resolve|engine(?!\/(model|options)$)|internal|private)(\/|$)/.test(id) && !typeOnly)
        fail('private psychology implementation imported')
      if (/\bpsychology\/debugger\//.test(id) && !file.startsWith('src/psychology/') && !typeOnly)
        fail('debugger internals imported by runtime')
    }
    if (call) {
      const fn = node.expression.name?.text ?? node.expression.text
      const [arg, fields] = node.arguments
      if (invoke.has(fn)) {
        if ((!arg || !ts.isStringLiteralLike(arg)) && file.startsWith('src/psychology/')) fail('dynamic command')
        else if (arg && ts.isStringLiteralLike(arg) && /(^|_)(mind|psychology)(_|$)/.test(arg.text)) {
          const contract = protocol.get(arg.text)
          if (!contract || contract[0] !== file || contract[1] !== names(fields) || node.arguments.length>2)
            fail('unapproved IPC caller or fields for '+arg.text)
          if (!registrations.has(arg.text)) fail('unregistered command '+arg.text)
        }
      }
    }
    if (ts.isStringLiteralLike(node) && /^(commit|write|set|replace|update)_(psychology|mind)(_state)?$/.test(node.text))
      fail('whole-state write command')
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isMethodDeclaration(node)) &&
      /^(commitMind|resolvePsychology|decideMind|chooseIntent|advanceMind|applyStimulus|settleReward)$/.test(node.name?.text))
      fail('business operation in renderer')
    if (typed && !file.endsWith('/options.ts') &&
        (ts.isFunctionLike(node) && node.body || ts.isVariableDeclaration(node) && node.initializer))
      fail('engine contract must be type-only')
    ts.forEachChild(node,visit)
  }
  visit(ast)
  return errors
}

export function registered(source) {
  const body = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g,'').match(/generate_handler!\s*\[([\s\S]*?)\]/)?.[1] ?? ''
  return new Set(body.split(',').map(entry => entry.trim().split('::').at(-1)))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const commands = registered(readFileSync('src-tauri/src/main.rs','utf8'))
  const errors = []
  for (const cmd of commands) if (/(^|_)(mind|psychology)(_|$)/.test(cmd) && !protocol.has(cmd)) errors.push('Undeclared IPC '+cmd)
  for (const name of readdirSync('src',{recursive:true})) {
    const file = 'src/'+name.replaceAll('\\','/')
    if (/\.[jt]sx?$/.test(file)) errors.push(...check(file,readFileSync(file,'utf8'),commands))
  }
  if (errors.length) throw Error(errors.join('\n'))
  console.log('Psychology boundaries and desktop IPC contracts checked')
}
