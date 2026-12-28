import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'

function scenario(run: (fixture: {
  git: (...args: string[]) => void
  write: (version: string, notes?: string) => void
  check: (event?: string, ref?: string) => string
  cwd: string
}) => void) {
  const cwd = mkdtempSync(join(tmpdir(), 'fairy-release-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd })
  const write = (version: string, notes?: string) => {
    for (const path of ['package.json', 'src-tauri/tauri.conf.json']) {
      writeFileSync(join(cwd, path), JSON.stringify({ version }))
    }
    for (const ext of ['toml', 'lock']) {
      writeFileSync(join(cwd, 'src-tauri/Cargo.' + ext), 'name = "ai-fairy"\nversion = "' + version + '"\n')
    }
    if (notes !== undefined) writeFileSync(join(cwd, '.github/releases/v' + version + '.md'), notes)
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
    write('0.1.0')
    run({ git, write, check, cwd })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

it('publishes a single 0.2 milestone and permits the next 0.3 milestone', () => {
  scenario(({ git, write, check }) => {
    write('0.2.0-alpha.1', 'first batch')
    expect(check()).toEqual('')
    write('0.2.0-alpha.2', 'second batch')
    expect(check()).toEqual('')
    write('0.2.0', 'milestone')
    expect(check('pull_request')).toEqual('')
    expect(check('workflow_dispatch')).toEqual('')
    expect(check('push', 'refs/heads/another')).toEqual('')
    expect(check()).toEqual('tag=v0.2.0\n')
    git('tag', 'v0.2.0')
    expect(check()).toEqual('')
    write('0.2.0', 'revised')
    expect(check()).toEqual('')
    write('0.2.1', 'another batch')
    expect(check()).toEqual('')
    write('0.3.0')
    expect(check()).toEqual('')
    write('0.3.0', 'next milestone')
    expect(check()).toEqual('tag=v0.3.0\n')
  })
})

it('respects an existing tag for the same minor only, including earlier previews', () => {
  scenario(({ git, write, check }) => {
    git('tag', 'v0.20.0')
    write('0.2.0', 'milestone')
    expect(check()).toEqual('tag=v0.2.0\n')
    git('tag', 'v0.2.0-alpha.3')
    expect(check()).toEqual('')
  })
})

it('rejects inconsistent versions and never publishes empty or edited notes', () => {
  scenario(({ write, check, cwd }) => {
    write('0.2.0', '  ')
    expect(check()).toEqual('')
    write('0.2.0', 'revised')
    expect(check()).toEqual('')
    writeFileSync(join(cwd, 'package.json'), '{"version":"0.0.0"}')
    expect(() => check()).toThrow()
  })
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
