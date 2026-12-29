// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

  function check() {
    const result = spawnSync(process.execPath, [guard], { cwd, env, encoding: 'utf8' })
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
