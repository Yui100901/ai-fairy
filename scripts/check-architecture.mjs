// Static boundaries, not a replacement for native authorization or protocol tests.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const core = '@tauri-apps/api/core'
const hash = text => createHash('sha256').update(text.replaceAll('\r\n', '\n')).digest('hex')
const sorted = values => [...values].sort().join(',')
const managed = /^src\/(?:psychology|reminders|metrics|calendar|quota)\//
const privatePath = /\/(?:internal|private)(?:\/|$)/
const engine = /^src\/psychology\/(?:engine\/|resolve$|live$)/
const writes = /^(?:commit|write|replace|update|set|save)_(?:.*_)?(?:psychology|mind|behavior|relation|decision|quota|reminder)_?(?:state|snapshot|result|decision|ledger|reward|outcome)s?$/
const typesOnly = node => ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) ||
  ts.isImportDeclaration(node) && node.importClause?.isTypeOnly || ts.isExportDeclaration(node) && node.isTypeOnly

function inspect(file, text, report, record) {
  if (!/\.[cm]?[jt]sx?$/.test(file) || /\.(?:test|spec|d)\.[cm]?[jt]sx?$/.test(file)) return
  // #533 permits only deleting the unchanged v1 diary after native import.
  // Pin the entire adapter. Remove this exception together with the v1 importer.
  const calendarImport = file === 'src/calendar/migration.ts' &&
    hash(text) === 'b3c175507f20457a4e63f064d1d1104701157bf50a51181dc87af702ada5010d'
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const here = posix.dirname(file)
  const fail = (node, why) => report(file + ':' + (ast.getLineAndCharacterOfPosition(node.getStart()).line + 1) + ' ' + why)
  const calls = new Set()
  const namespaces = new Set()
  const psych = file.startsWith('src/psychology/')
  const isEngine = engine.test(file.replace(/\.tsx?$/, ''))
  if (isEngine && ast.statements.some(node => !typesOnly(node))) {
    record(file, 'frozen ' + hash(text), ast, '正式心理计算必须归 Rust')
  }

  function dependency(node, value) {
    if (!ts.isStringLiteralLike(value)) return
    const id = value.text
    if (id === core) {
      if (!ts.isImportDeclaration(node)) return fail(node, 'IPC 必须通过静态导入调用')
      const binding = node.importClause?.namedBindings
      if (binding && ts.isNamespaceImport(binding)) namespaces.add(binding.name.text)
      if (binding && ts.isNamedImports(binding)) {
        for (const e of binding.elements) if ((e.propertyName ?? e.name).text === 'invoke') calls.add(e.name.text)
      }
    }
    if (!id.startsWith('.') && !id.startsWith('src/') && !id.startsWith('@/')) return
    const target = (id.startsWith('.') ? posix.join(here, id) : id.replace(/^@\//, 'src/')).replace(/\.[tj]sx?$/, '')
    if (target.startsWith('src-tauri/') || target.startsWith('tests/') || /\.(test|spec)$/.test(target))
      fail(node, '运行代码不可引用宿主私有实现或测试替身')
    if (privatePath.test(target) && file.split('/')[1] !== target.split('/')[1]) fail(node, '禁止跨层引用 private 或 internal')
    if (engine.test(target) && target !== 'src/psychology/engine/options') fail(node, '禁止从界面导入心理决策实现')
    if (psych && /^src\/(?:pet|play|runtime|studio|social|work)\//.test(target))
      fail(node, '心理模块不能反向驱动执行器')
    if (managed.test(file) && !['src/profiles/model', 'src/social/model', 'src/studio/model'].includes(target) &&
      /^src\/(?:pet|play|profiles|social|studio|work)\//.test(target))
      record(file, 'import ' + target, node, '跨层运行依赖需要使用公开接口')
  }

  for (const node of ast.statements) {
    if (typesOnly(node)) continue
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const spec = node.importClause?.namedBindings
      if (!node.importClause?.name && spec && ts.isNamedImports(spec) && spec.elements.every(e => e.isTypeOnly)) continue
      dependency(node, node.moduleSpecifier)
    }
  }

  function command(node, arg, data) {
    if (arg && ts.isConditionalExpression(arg)) {
      command(node, arg.whenTrue, data)
      command(node, arg.whenFalse, data)
      return
    }
    if (!arg || !ts.isStringLiteralLike(arg) || !/^[a-z][a-z0-9_]*$/.test(arg.text)) {
      return fail(node, 'IPC 需要静态命令名')
    }
    if (writes.test(arg.text)) fail(node, '窗口不能写回正式状态或结算结果')
    const fields = []
    if (data && ts.isNewExpression(data) && ts.isIdentifier(data.expression) && data.expression.text === 'Uint8Array' &&
      data.arguments?.length === 1 && node.arguments.length === 2) fields.push('@binary')
    else if (data && !ts.isObjectLiteralExpression(data)) fields.push('opaque:' + hash(data.getText()))
    else for (const prop of data?.properties ?? []) {
      if (!prop.name || ts.isComputedPropertyName(prop.name) || prop.name.text === '@binary') fields.push('opaque:' + hash(prop.getText()))
      else fields.push(prop.name.text)
    }
    if (/(?:mind|psychology|behavior|decision|quota|reminder)/.test(arg.text) &&
      fields.some(key => /^(state|snapshot|probability|outcome|reward|permissions|roll)$/i.test(key)))
      fail(node, '窗口只能上报输入事实与回执')
    record(file, 'ipc ' + arg.text + '(' + sorted(fields) + ')', node, 'IPC 未登记或输入字段有变化')
  }

  function visit(node) {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return
    if (ts.isIdentifier(node) && ['__TAURI__', '__TAURI_INTERNALS__'].includes(node.text)) fail(node, '不得绕开 Tauri 客户端')
    if (ts.isIdentifier(node) && calls.has(node.text)) {
      if (!ts.isCallExpression(node.parent) || node.parent.expression !== node) fail(node, '不得转交 invoke')
      else command(node.parent, ...node.parent.arguments)
    }
    if (ts.isIdentifier(node) && namespaces.has(node.text)) {
      const access = node.parent
      if (!ts.isPropertyAccessExpression(access)) fail(node, '禁止动态索引 Tauri 模块')
      else if (access.name.text === 'invoke') {
        if (ts.isCallExpression(access.parent) && access.parent.expression === access) command(access.parent, ...access.parent.arguments)
        else fail(node, '不得转交 invoke')
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText()
      if ((callee === 'import' || callee === 'require') && node.arguments[0]) dependency(node, node.arguments[0])
      if (managed.test(file) && /^(?:window\.)?(?:setInterval|localStorage\.(?:setItem|removeItem|clear)|openChannel|Math\.random)$/.test(callee)) {
        if (!(calendarImport && callee === 'localStorage.removeItem'))
          record(file, 'state ' + callee, node, '共享存储、轮询或抽签应归原生宿主')
      }
    }
    if (managed.test(file) && ts.isNewExpression(node) && /BroadcastChannel$/.test(node.expression.getText()))
      fail(node, '禁止用广播维护共享真值')
    if (psych && !isEngine && (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
      /^(?:decide|advanceMind|appraise|decay|resolvePsychology|settle|chooseIntent|commitMind|rollAction|applyReward)/i.test(node.name?.getText() ?? ''))
      fail(node, '正式心理计算应放入 Rust')
    ts.forEachChild(node, visit)
  }
  visit(ast)
}

function hostProtocol(files) {
  const registered = new Set()
  const signatures = new Map()
  for (const [path, source] of files) {
    if (!path.endsWith('.rs')) continue
    const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')
    for (const group of code.matchAll(/\bgenerate_handler!\s*\[([^\]]*)\]/g)) {
      for (const name of group[1].split(',')) if (name.trim()) registered.add(name.trim().split('::').at(-1))
    }
    // A unit type inside State<'_, Mutex<()>> does not end the parameter list.
    for (const fn of code.matchAll(/#\[tauri::command(?:\([^\]]*\))?\]\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)\s*\(((?:[^()]|\(\s*\))*)\)/g)) {
      const args = []
      for (const param of fn[2].matchAll(/(?:^|,)\s*(?:mut\s+)?(\w+)\s*:\s*([^,]+)/g)) {
        if (/^(?:tauri::ipc::)?Request\b/.test(param[2].trim())) { args.push('@binary'); continue }
        if (/^(?:tauri::)?(?:AppHandle|WebviewWindow|Window|State)\b/.test(param[2].trim())) continue
        args.push(param[1].replace(/_(\w)/g, (_, c) => c.toUpperCase()))
      }
      signatures.set(fn[1], sorted(args))
    }
  }
  return { registered, signatures }
}

export function audit(files, baseline = {}, contracts = {}) {
  const errors = []
  const seen = new Map()
  const host = hostProtocol(files)
  const used = new Set()
  // Registration is an API even when the WebView has no caller yet.
  for (const name of host.registered) {
    const key = 'host ' + name
    seen.set(key, 1)
    if (writes.test(name)) errors.push(name + ' 不允许窗口提交正式状态')
    if (!baseline[key] && !Object.hasOwn(contracts, name)) errors.push(name + ' 新增原生命令缺少契约')
  }
  for (const [file, text] of files) {
    if (!file.startsWith('src/')) continue
    inspect(file, text, msg => errors.push(msg), (name, key, node, reason) => {
      const id = name + ' ' + key
      const count = (seen.get(id) ?? 0) + 1
      seen.set(id, count)
      const ipc = /^ipc (\w+)\((.*)\)$/.exec(key)
      if (ipc && !host.registered.has(ipc[1])) errors.push(name + ' 未注册的命令 ' + ipc[1])
      const declared = ipc && Object.hasOwn(contracts, ipc[1])
      // Retire all legacy signatures for this client and command. Other
      // frozen clients (e.g. Wardrobe's export_pack) keep their exact limits.
      if (count <= (baseline[id] ?? 0) && (!declared || contracts[ipc[1]].client !== file)) return
      if (declared) {
        const spec = contracts[ipc[1]]
        used.add(ipc[1])
        const fields = spec.transport === 'binary'
          ? ipc[2] === '@binary' && spec.input?.length === 0 && spec.frame
          : !spec.transport && !ipc[2].includes('@binary') && !ipc[2].includes('opaque:') && Array.isArray(spec.input) && sorted(spec.input) === ipc[2]
        if (spec.client === file && count === 1 && Array.isArray(spec.input) && fields &&
          host.signatures.get(ipc[1]) === ipc[2] &&
          spec.caller && spec.output && spec.bounds && spec.cancel) return
      }
      errors.push(id + ' ' + reason)
    })
  }
  for (const name of Object.keys(contracts)) if (!used.has(name)) errors.push('协议没有对应的调用 ' + name)
  return { errors, observed: Object.fromEntries([...seen].sort(([a], [b]) => a.localeCompare(b, 'en'))) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = execFileSync('git', ['ls-files', '-z', '--', 'src', 'src-tauri/src']).toString().split('\0').filter(Boolean)
  const files = new Map(paths.filter(p => /\.(?:rs|[cm]?[jt]sx?)$/.test(p)).map(p => [p, readFileSync(p, 'utf8')]))
  const baseline = readFileSync('scripts/architecture-legacy.json', 'utf8')
  const contracts = JSON.parse(readFileSync('scripts/ipc-contracts.json', 'utf8'))
  const { errors, observed } = audit(files, JSON.parse(baseline), contracts)
  if (process.argv.includes('--inventory')) console.log(JSON.stringify(observed, null, 2))
  else {
    if (hash(baseline) !== 'b2c1b22e052b5340e5024bcded2d3df24b70958d14b036baf873972c40c3bd3e') errors.push('存量例外清单已冻结，请使用 IPC 契约')
    if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1 }
    else console.log('架构与 IPC 检查通过，已核对 ' + Object.keys(observed).length + ' 项边界')
  }
}
