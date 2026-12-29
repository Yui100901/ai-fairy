// Build a trusted Windows host at packaging time. End users never compile
// code or choose a template path when exporting.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const target = resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target')
export const template = resolve('src-tauri/gen/solo-template/windows-x64.exe')
export const runtime = join(target, 'x86_64-pc-windows-msvc/release/fairy-solo.exe')

export function checkPortable(bytes) {
  assert.equal(bytes.subarray(0, 2).toString(), 'MZ')
  const pe = bytes.readUInt32LE(60)
  assert.equal(bytes.readUInt32LE(pe), 0x4550)
  assert.equal(bytes.readUInt16LE(pe + 4), 0x8664, 'expected x64 PE')
  assert.equal(bytes.readUInt16LE(pe + 22) & 0x2002, 2, 'expected executable, not DLL')
  assert.equal(bytes.readUInt16LE(pe + 24), 0x20b)
  assert.equal(bytes.readUInt16LE(pe + 92), 2, 'expected Windows GUI subsystem')
  assert.equal(bytes.readBigUInt64LE(pe + 168), 0n, 'unexpected Authenticode signature')
  assert.ok(!bytes.includes('NullsoftInst'), 'an NSIS installer is not a portable runtime')
  const sections = pe + 24 + bytes.readUInt16LE(pe + 20)
  const offset = rva => {
    for (let i = 0; i < bytes.readUInt16LE(pe + 6); i++) {
      const section = sections + i * 40
      const start = bytes.readUInt32LE(section + 12)
      const size = bytes.readUInt32LE(section + 16)
      if (start <= rva && rva - start < size) return bytes.readUInt32LE(section + 20) + rva - start
    }
    throw new Error('PE resource or import section missing')
  }
  const imports = []
  for (let entry = offset(bytes.readUInt32LE(pe + 144)); ; entry += 20) {
    const name = bytes.readUInt32LE(entry + 12)
    if (!name) break
    const start = offset(name)
    const end = bytes.indexOf(0, start)
    assert.ok(end > start && end - start < 256)
    imports.push(bytes.subarray(start, end).toString('ascii'))
  }
  assert.ok(imports.length)
  for (const name of imports) {
    assert.doesNotMatch(name, /^(webview2loader|libgcc|libstdc\+\+|vcruntime|msvcp\d)/i, 'requires a non-system DLL')
  }
  const resources = offset(bytes.readUInt32LE(pe + 152))
  const count = bytes.readUInt16LE(resources + 12) + bytes.readUInt16LE(resources + 14)
  const ids = Array.from({ length: count }, (_, i) => bytes.readUInt32LE(resources + 16 + i * 8))
  for (const id of [3, 14, 16]) assert.ok(ids.includes(id), 'missing icon or version resources')
}

function build() {
  assert.equal(process.platform, 'win32')
  const env = { ...process.env, RUSTFLAGS: [process.env.RUSTFLAGS, '-Ctarget-feature=+crt-static'].filter(Boolean).join(' ') }
  execFileSync('cargo', ['build', '--release', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
    '--target', 'x86_64-pc-windows-msvc', '--bin', 'fairy-solo', '--features', 'solo-host'], { stdio: 'inherit', env })
  const bytes = readFileSync(runtime)
  checkPortable(bytes)
  const digest = createHash('sha256').update(bytes).digest('hex')
  mkdirSync('src-tauri/gen/solo-template', { recursive: true })
  writeFileSync(template, bytes)
  writeFileSync(template.replace(/\.exe$/, '.sha256'), digest + '\n')
  console.log('Standalone runtime bytes', bytes.length, 'SHA-256', digest)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) build()
