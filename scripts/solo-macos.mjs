// Build only on an Apple Silicon Mac. CI exports its synthetic fixtures to
// private temporary directories, never to the house's installer directory.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const target = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target')
const runtime = join(target, 'release/fairy-solo')
const folder = resolve('src-tauri/gen/solo-template')
const template = join(folder, 'macos-arm64.bin')
const receipt = join(folder, 'macos-arm64.sha256')
const cargo = ['--manifest-path', 'src-tauri/Cargo.toml', '--locked']
const digest = data => createHash('sha256').update(data).digest('hex')
const output = (bin, args) => execFileSync(bin, args, { encoding: 'utf8' }).trim()

export function checkAppleRuntime(arch, commands, links) {
  assert.equal(arch.trim(), 'arm64', 'expected a single Apple Silicon executable')
  assert.match(commands, /^\s*platform\s+MACOS\s*$/im, 'not a macOS binary')
  assert.match(commands, /^\s*minos\s+13\.0(?:\.0)?\s*$/m, 'expected macOS 13.0 deployment target')
  const libraries = links.trim().split(/\r?\n/).slice(1).map(line => line.trim())
  assert.ok(libraries.length, 'missing library list')
  for (const lib of libraries) {
    assert.match(lib, /^\/(?:System\/Library|usr\/lib)\//, 'runtime requires a non-system library')
  }
}

function nativeHost() {
  assert.equal(process.platform, 'darwin', 'requires a macOS host')
  assert.equal(process.arch, 'arm64', 'use native Apple Silicon tools')
  assert.match(output('rustc', ['-vV']), /^host: aarch64-apple-darwin$/m)
  const major = Number(output('/usr/bin/sw_vers', ['-productVersion']).split('.')[0])
  assert.ok(major >= 13, 'requires macOS 13 or later')
}

function readRuntime() {
  const metadata = statSync(runtime)
  assert.ok(metadata.size > 0 && metadata.size <= 256 * 1024 * 1024 && (metadata.mode & 0o111))
  checkAppleRuntime(
    output('/usr/bin/lipo', ['-archs', runtime]),
    output('/usr/bin/xcrun', ['vtool', '-show-build', runtime]),
    output('/usr/bin/otool', ['-L', runtime]),
  )
  return readFileSync(runtime)
}

function build() {
  nativeHost()
  execFileSync('cargo', ['build', ...cargo, '--release', '--bin', 'fairy-solo', '--features', 'solo-host'], {
    stdio: 'inherit', env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: '13.0' },
  })
  const binary = readRuntime()
  const hash = digest(binary)
  mkdirSync(folder, { recursive: true })
  writeFileSync(template, binary)
  writeFileSync(receipt, hash + '\n')
  console.log('macOS arm64 runtime bytes', binary.length, 'SHA-256', hash)
}

function check() {
  nativeHost()
  const source = readRuntime()
  const bytes = readFileSync(template)
  assert.ok(source.equals(bytes), 'the compiled runtime and template differ')
  assert.equal(digest(bytes), readFileSync(receipt, 'utf8').trim())
  const house = join(target, 'release/ai-fairy')
  assert.equal(output('/usr/bin/lipo', ['-archs', house]), 'arm64')
  assert.ok(readFileSync(house).includes(bytes), 'house does not include the offline Apple Silicon template')
  const dmgFolder = join(target, 'release/bundle/dmg')
  const files = readdirSync(dmgFolder).filter(name => name.endsWith('.dmg'))
  assert.equal(files.length, 1, 'expected one house DMG')
  const dmg = join(dmgFolder, files[0])
  const previous = digest(readFileSync(dmg))
  execFileSync('cargo', ['test', ...cargo, '--features', 'solo-host', '--bin', 'fairy-solo'], { stdio: 'inherit' })
  execFileSync('cargo', ['test', ...cargo, '--features', 'embed-solo', '--lib', 'solo'], { stdio: 'inherit' })
  const result = spawnSync('cargo', ['test', ...cargo, '--features', 'embed-solo', '--bin', 'ai-fairy',
    'core::solo_export::tests::macos', '--', '--nocapture'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  if (result.error) throw result.error
  process.stdout.write(result.stdout)
  assert.equal(result.status, 0, 'isolated app export or self-check failed')
  assert.match(result.stdout, /solo-macos-fixture-ok/, 'no macOS app was tested')
  assert.equal(previous, digest(readFileSync(dmg)), 'house installer changed during export')
  assert.ok(readFileSync(template).equals(source), 'original template changed during export')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'build') build()
  else if (process.argv[2] === 'check') check()
  else throw new Error('Choose build or check')
}
