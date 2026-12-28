// Validate CI output without installing it. Never treat a package as a desktop test.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function checkDeb({ architecture, version, dependencies, files }, expected) {
  assert.equal(architecture, 'amd64')
  assert.equal(version, expected)
  assert.match(dependencies, /\blibwebkit2gtk-4\.1-0\b/)
  assert.match(dependencies, /\blibgtk-3-0(?:t64)?\b/)
  assert.match(files, /(?:^|[ \t])(?:\.\/)?usr\/bin\/ai-fairy\s*$/m)
  assert.match(files, /(?:^|[ \t])(?:\.\/)?usr\/share\/applications\/[^\n]*\.desktop\s*$/m)
  assert.doesNotMatch(files, /\.(?:onnx|wav|whl|webm|tflite)\s*$/mi)
}

export function checkNsis(buffer) {
  assert.equal(buffer.subarray(0, 2).toString(), 'MZ')
  assert.ok(buffer.length >= 64)
  const offset = buffer.readUInt32LE(60)
  assert.equal(buffer.subarray(offset, offset + 4).toString('hex'), '50450000')
  assert.ok(buffer.includes('NullsoftInst'), 'missing NSIS signature')
  assert.ok(buffer.length <= 15 * 1024 * 1024, 'Windows installer exceeds 15 MiB')
}

function main(format) {
  assert.ok(['deb', 'nsis', 'dmg'].includes(format))
  const folder = join('src-tauri', 'target', 'release', 'bundle', format)
  const ext = format === 'nsis' ? 'exe' : format
  const files = readdirSync(folder).filter(path => path.endsWith('.' + ext))
  assert.equal(files.length, 1, 'one installer per operating system')
  const path = join(folder, files[0])
  const bytes = readFileSync(path)
  assert.ok(bytes.length)
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version
  const hash = createHash('sha256').update(bytes).digest('hex')
  console.log(JSON.stringify({ commit: process.env.GITHUB_SHA, version, format, bytes: bytes.length, sha256: hash }))
  if (format === 'nsis') {
    checkNsis(bytes)
    // The installer stub may be 32-bit. Check the application payload separately.
    const app = readFileSync(join('src-tauri', 'target', 'release', 'ai-fairy.exe'))
    assert.equal(app.readUInt16LE(app.readUInt32LE(60) + 4), 0x8664, 'x64 application expected')
  } else if (format === 'deb') {
    const dpkg = (action, ...fields) => execFileSync('dpkg-deb', [action, path, ...fields],
      { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim()
    const dependencies = dpkg('--field', 'Depends')
    console.log('Depends', dependencies)
    checkDeb({ architecture: dpkg('--field', 'Architecture'), version: dpkg('--field', 'Version'),
      dependencies, files: dpkg('--contents') }, version)
  } else {
    execFileSync('hdiutil', ['verify', path], { stdio: 'inherit' })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2])
