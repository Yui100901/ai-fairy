import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { checkPortable, runtime, template } from './solo-template.mjs'

// Cargo exits successfully even when a filter matches no tests or the test is ignored.
export function checkWindowsFixtures({ error, status, stdout }) {
  if (error) throw error
  assert.equal(status, 0, 'Windows house export or self-check failed')
  const completed = stdout.split(/\r?\n/).filter(line => line.startsWith('solo-windows-fixture-ok '))
  assert.deepEqual(completed, [
    'solo-windows-fixture-ok pet offline',
    'solo-windows-fixture-ok work offline',
    'solo-windows-fixture-ok pet ai',
    'solo-windows-fixture-ok work full',
  ], 'missing or unexpected Windows export self-checks')
}

function checkProgram(file, status) {
  // No project directory or developer-tool search path reaches the receiver.
  const cwd = dirname(file)
  const win = process.env.SystemRoot
  const env = {
    SystemRoot: win, WINDIR: win, Path: join(win, 'System32'),
    TEMP: tmpdir(), TMP: tmpdir(), LOCALAPPDATA: process.env.LOCALAPPDATA,
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
  }
  const result = spawnSync(file, ['--solo-self-check'], { cwd, env, timeout: 30000, windowsHide: true })
  if (result.error) throw result.error
  assert.equal(result.status, status, 'unexpected offline self-check result')
}

export function checkWindowsTemplate(house, bundled) {
  const start = house.indexOf(bundled)
  assert.ok(start > 0 && bundled.length > 0, 'missing or altered offline template in the NSIS payload')
  assert.equal(house.indexOf(bundled, start + 1), -1, 'duplicate offline template in the NSIS payload')
}

export function checkSolo(house) {
  const source = readFileSync(runtime)
  const bundled = readFileSync(template)
  checkPortable(source)
  checkWindowsTemplate(house, bundled)
  assert.ok(source.equals(bundled), 'template differs from the compiled runtime')
  const base = resolve(tmpdir())
  const root = mkdtempSync(join(base, 'fairy-solo-'))
  try {
    const out = join(root, '作者')
    execFileSync('cargo', ['run', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
      '--example', 'solo_windows', '--features', 'embed-solo', '--', out], { stdio: 'inherit' })
    assert.deepEqual(readdirSync(out), ['测试小白.exe'])
    const fixtures = spawnSync('cargo', ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
      '--bin', 'ai-fairy', '--features', 'embed-solo', 'core::solo_export::tests::solo_selected_programs_run_without_the_house',
      '--', '--exact', '--nocapture'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
    if (fixtures.stdout) process.stdout.write(fixtures.stdout)
    checkWindowsFixtures(fixtures)
    const destination = join(root, '独立 测试')
    mkdirSync(destination)
    const file = join(destination, '测试小白.exe')
    copyFileSync(join(out, '测试小白.exe'), file)
    const bytes = readFileSync(file)
    checkPortable(bytes)
    assert.ok(bytes.length < source.length + 1024 * 1024, 'unexpected recursive template')
    const readVersion = String.raw`
      $info = (Get-Item -LiteralPath $env:FAIRY_SOLO_CANDIDATE).VersionInfo
      [Console]::OutputEncoding = [Text.Encoding]::UTF8
      ConvertTo-Json -Compress @($info.FileDescription, $info.ProductName, $info.FileVersion)
    `
    const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', readVersion], {
      env: { ...process.env, FAIRY_SOLO_CANDIDATE: file }, encoding: 'utf8', windowsHide: true,
    })
    assert.deepEqual(JSON.parse(output.trim()), ['测试小白', '测试小白', '1.0.0'])
    // Deny creating files and subdirectories only in this new disposable
    // directory. Restore the temporary ACL even if the self-check fails.
    const acl = (...args) => execFileSync('icacls.exe', [destination, ...args], { windowsHide: true })
    acl('/deny', '*S-1-1-0:(WD,AD)')
    try { checkProgram(file, 0) }
    finally { acl('/remove:d', '*S-1-1-0') }
    assert.deepEqual(readdirSync(destination), ['测试小白.exe'])
    assert.ok(readFileSync(file).equals(bytes))
    writeFileSync(file, bytes.subarray(0, bytes.length - 1))
    checkProgram(file, 2)
    return { runtime: source.length, template: bundled.length, sample: bytes.length }
  } finally {
    assert.ok(dirname(root) === base && basename(root).startsWith('fairy-solo-'))
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
