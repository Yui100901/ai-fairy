// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const guard = fileURLToPath(new URL('../scripts/check-core.mjs', import.meta.url))
// Hooks can inherit the caller's Git index. Keep every command, including the
// guard's child processes, inside the disposable repository.
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))

describe('source-only Git index', () => {
  let cwd: string
  let env: NodeJS.ProcessEnv

  beforeEach(() => {
    // Windows Git does not treat the `NUL` device as an empty global config.
    // Keep a real empty file inside the disposable repository instead.
    cwd = mkdtempSync(join(tmpdir(), 'ai-fairy-index-中文-'))
    const globalConfig = join(cwd, 'empty-git-config')
    writeFileSync(globalConfig, '')
    env = { ...baseEnv, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig }
    execFileSync('git', ['init', '-q'], { cwd, env })
    writeFileSync(join(cwd, '.gitignore'), '*.png\nassets/\n')
  })

  afterEach(() => {
    rmSync(cwd, { recursive: true, force: true })
  })

  function stage(path: string, data: string | Uint8Array) {
    const file = join(cwd, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
    execFileSync('git', ['add', '-f', '--', path], { cwd, env })
  }

  function index(input: string) {
    execFileSync('git', ['update-index', '--index-info'], { cwd, env, input })
  }

  function blob(input: string) {
    return execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, env, input, encoding: 'utf8' }).trim()
  }

  function check(...nodeOptions: string[]) {
    const result = spawnSync(process.execPath, [...nodeOptions, guard], { cwd, env, encoding: 'utf8' })
    if (result.error) throw result.error
    return result
  }

  it('allows UTF-8 sources, manifests and documentation with asset references', () => {
    stage('src/main.ts', 'export const title = "AI精灵"')
    stage('docs/角色 说明.md', '可引用 assets/demo.png 和外部角色目录。')
    stage('Cargo.lock', 'version = 4')
    const result = check()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('共检查 3 个暂存文件')
  })

  it('checks empty and repeated blobs across batches larger in total than the single-file limit', { timeout: 30000 }, () => {
    expect(check().stdout).toContain('共检查 0 个暂存文件')
    const empty = blob('')
    const full = blob('x '.repeat(128 * 1024))
    const files = Array.from({ length: 129 }, (_, i) => '100644 ' + full + '\tsrc/' + i + '.ts\n')
    index('100755 ' + empty + '\tA\n' + files.join('') + '100644 ' + empty + '\tz\n')
    const trace = join(cwd, 'git-commands.jsonl')
    env.GIT_TRACE2_EVENT = trace
    const result = check()
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('共检查 131 个暂存文件')
    const reads = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(e => e.event === 'start' && e.argv.includes('cat-file'))
    expect(reads.filter(e => e.argv.includes('--batch')).length).toBeGreaterThan(1)
    expect(reads.length).toBeLessThan(files.length)
  })

  it('checks each staged ID even when local replacement refs point at harmless content', () => {
    const bad = blob('hidden\0binary')
    const good = blob('source text')
    index('100644 ' + bad + '\tfirst.ts\n100644 ' + good + '\tmiddle.ts\n100644 ' + bad + '\tsecond.ts\n')
    execFileSync('git', ['replace', bad, good], { cwd, env })
    const result = check()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('first.ts 禁止二进制内容')
    expect(result.stderr).toContain('second.ts 禁止二进制内容')
    expect(result.stderr).not.toContain('middle.ts')
  })

  it('rejects conflict stages, non-regular entries and case-folded TypeScript collisions in the same index', () => {
    const id = blob('harmless')
    index(['100644 ' + id + ' 1\tconflict.ts', '100644 ' + id + ' 2\tconflict.ts', '100644 ' + id + ' 3\tconflict.ts',
      '120000 ' + id + '\tlink', '160000 ' + id + '\tmodule', '100644 ' + id + '\tWidget.tsx',
      '100644 ' + id + '\twidget.TS'].join('\n') + '\n')
    const result = check()
    expect(result.status).toBe(1)
    for (const name of ['conflict.ts', 'link', 'module']) expect(result.stderr).toContain(name + ' 仅接受无冲突的普通文件')
    expect(result.stderr).toContain('TypeScript 模块名冲突')
    expect(result.stderr).toContain('Widget.tsx')
    expect(result.stderr).toContain('widget.TS')
  })

  it('fails closed on absent, non-blob and oversized staged objects before consuming their content', () => {
    const path = join(cwd, 'large.txt')
    writeFileSync(path, '')
    truncateSync(path, 32 * 1024 * 1024 + 1)
    execFileSync('git', ['add', 'large.txt'], { cwd, env })
    const tree = execFileSync('git', ['write-tree'], { cwd, env, encoding: 'utf8' }).trim()
    index('100644 ' + tree + '\ttree.txt\n100644 ' + 'a'.repeat(tree.length) + '\tmissing.txt\n')
    const result = check()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('large.txt')
    expect(result.stderr).toContain('32 MiB')
    expect(result.stderr).toContain('tree.txt')
    expect(result.stderr).toContain('missing.txt')
    expect(result.stdout).not.toContain('通过')
  })

  it.each(['metadata', 'header', 'truncated', 'separator', 'extra'])('rejects a faulty Git batch reply (%s)', fault => {
    stage('safe.txt', 'plain\ntext\n')
    // Fault injection is local to the disposable Node process, after real Git
    // has read the staged object. No fake executable or PATH changes.
    const hook = join(cwd, 'fault.cjs')
    writeFileSync(hook, [
      "const cp = require('node:child_process')",
      'const run = cp.execFileSync',
      'cp.execFileSync = (name, args, options) => {',
      '  const data = run(name, args, options)',
      "  if (name !== 'git') return data",
      "  if (args.includes('--batch-check') && process.env.FAULT === 'metadata') return data.subarray(0, -1)",
      "  if (!args.includes('--batch')) return data",
      "  if (process.env.FAULT === 'header') data[0] = 120",
      "  if (process.env.FAULT === 'truncated') return data.subarray(0, -2)",
      "  if (process.env.FAULT === 'separator') data[data.length - 1] = 32",
      "  if (process.env.FAULT === 'extra') return Buffer.concat([data, Buffer.of(10)])",
      '  return data',
      '}',
      "require('node:module').syncBuiltinESMExports()",
    ].join('\n'))
    env.FAULT = fault
    const result = check('--require', hook)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('批量读取')
    expect(result.stdout).not.toContain('通过')
  })

  it('allows only the Rust pack implementation under the source namespace', () => {
    stage('src-tauri/src/packs/importers/native.rs', 'fn load() {}')
    expect(check().status).toBe(0)
    for (const path of ['src-tauri/src/packs/user/fairy.json', 'src-tauri/src/packs/assets/demo.rs',
      'src-tauri/src/packs/skin.png', 'packs/importers/native.rs']) stage(path, 'placeholder')
    const result = check()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('user/fairy.json')
    expect(result.stderr).toContain('assets/demo.rs')
    expect(result.stderr).toContain('skin.png')
    expect(result.stderr).toMatch(/^packs\/importers\/native.rs/m)
  })

  it('rejects force-added paths and reports every offending file', () => {
    const paths = ['preview.png', 'assets/readme.md', 'src/Skins/demo.txt', 'layer.WeBm']
    for (const path of paths) stage(path, 'plain text')
    const result = check()
    expect(result.status).toBe(1)
    for (const path of paths) expect(result.stderr).toContain(path)
  })

  it.each([
    ['NUL inside a source file', Uint8Array.of(65, 0, 66), '禁止二进制内容'],
    ['invalid UTF-8', Uint8Array.of(0xc3, 0x28), '仅接受 UTF-8 文本'],
    ['inline image', ['data:image/png', 'base64,AAAA'].join(';'), '内嵌素材'],
    ['inline vector', ['<', 'svg>', '</', 'svg>'].join(''), '内嵌素材'],
    ['long encoded block', 'A'.repeat(4096), '长编码块'],
    ['LFS pointer', ['version', 'https://git-lfs.github.com/spec/v1'].join(' '), 'LFS 指针'],
  ] as const)('rejects %s even with a source extension', (_, payload, message) => {
    stage('src/disguised.ts', payload)
    const result = check()
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('src/disguised.ts')
    expect(result.stderr).toContain(message)
  })

  it('uses the staged blob regardless of unstaged fixes or new local assets', () => {
    const path = 'README.md'
    stage(path, Uint8Array.of(0))
    writeFileSync(join(cwd, path), 'fixed locally')
    expect(check().status).toBe(1)

    stage(path, 'fixed and staged')
    writeFileSync(join(cwd, path), Uint8Array.of(0))
    writeFileSync(join(cwd, 'local.png'), 'untracked')
    const result = check()
    expect(result.status, result.stderr).toBe(0)
  })
})
