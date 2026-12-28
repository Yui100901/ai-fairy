import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

it('publishes only on a new matching note on main, never for a pull request or later edits', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'fairy-release-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd })
  const note = join(cwd, '.github/releases/v0.2.0-alpha.1.md')
  const commit = () => {
    git('add', '.')
    git('-c', 'user.name=Offline', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'sample')
  }
  const check = (event = 'push', ref = 'refs/heads/main') => execFileSync(process.execPath,
    [resolve('scripts/release-version.mjs')], { cwd, encoding: 'utf8', stdio: 'pipe',
      env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_REF: ref } })
  try {
    git('init', '-q')
    mkdirSync(join(cwd, 'src-tauri'))
    mkdirSync(join(cwd, '.github/releases'), { recursive: true })
    for (const path of ['package.json', 'src-tauri/tauri.conf.json']) {
      writeFileSync(join(cwd, path), JSON.stringify({ version: '0.2.0-alpha.1' }))
    }
    for (const ext of ['toml', 'lock']) {
      writeFileSync(join(cwd, 'src-tauri/Cargo.' + ext), 'name = "ai-fairy"\nversion = "0.2.0-alpha.1"\n')
    }
    commit()
    writeFileSync(note, 'first')
    commit()
    expect(check('pull_request')).toEqual('')
    expect(check('push', 'refs/heads/another')).toEqual('')
    expect(check()).toEqual('tag=v0.2.0-alpha.1\n')
    writeFileSync(note, 'revised')
    commit()
    expect(check()).toEqual('')
    writeFileSync(join(cwd, 'package.json'), '{"version":"0.0.0"}')
    expect(() => check()).toThrow()
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

it.runIf(process.platform === 'linux')('hashes GitHub download names and rejects duplicate installers', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'fairy-packages-'))
  const prepare = () => execFileSync('bash', [resolve('scripts/prepare-installers.sh')], { cwd, stdio: 'pipe' })
  try {
    const source = join(cwd, 'installers', 'linux', 'nested')
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'AI Fairy_preview.deb'), 'linux')
    const exe = join(cwd, 'installers', 'AI Fairy_setup.exe')
    writeFileSync(exe, 'windows')
    const extra = join(source, 'old.exe')
    writeFileSync(extra, 'old')
    expect(prepare).toThrow()
    rmSync(extra)
    prepare()
    const dist = join(cwd, 'release')
    const sums = readFileSync(join(dist, 'SHA256SUMS'), 'utf8')
    expect(sums.trim().split('\n').map(line => line.slice(66))).toEqual(['AI.Fairy_setup.exe', 'AI.Fairy_preview.deb'])
    execFileSync('sha256sum', ['--check', '--strict', 'SHA256SUMS'], { cwd: dist })
    expect(readFileSync(join(dist, 'AI.Fairy_setup.exe'), 'utf8')).toBe('windows')
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
