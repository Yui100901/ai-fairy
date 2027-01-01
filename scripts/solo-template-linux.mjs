// The house embeds this exact runtime and the protocol-matched host. Only
// packaging CI needs network access to AppImage. Exports work fully offline.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const tag = '20251108'
const digest = data => createHash('sha256').update(data).digest('hex')
const official = {
  runtime: ['https://github.com/AppImage/type2-runtime/releases/download/' + tag + '/runtime-x86_64',
    944632, '2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d'],
  license: ['https://raw.githubusercontent.com/AppImage/type2-runtime/' + tag + '/LICENSE',
    1678, 'aa154fc9070614bbe7921f89db11efd1dba7a1f3a41685958110e2230f9c0ca1'],
}

export function checkedDownload(name, bytes) {
  const [, length, expected] = official[name]
  assert.equal(bytes.length, length, name + ' size')
  assert.equal(digest(bytes), expected, name + ' SHA-256')
  return bytes
}

async function download(name) {
  const [url, length] = official[name]
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) })
  if (!response.ok) throw Error(name + ' HTTP ' + response.status)
  const bytes = Buffer.alloc(length)
  let offset = 0
  for await (const chunk of response.body) {
    offset += chunk.length
    assert.ok(offset <= length, 'oversized ' + name)
    bytes.set(chunk, offset - chunk.length)
  }
  return checkedDownload(name, bytes.subarray(0, offset))
}

export function checkElf(bytes, runtime = false) {
  assert.equal(bytes.subarray(0, 7).toString('hex'), '7f454c46020101', 'expected little-endian ELF64')
  assert.ok([2, 3].includes(bytes.readUInt16LE(16)), 'expected an executable')
  assert.equal(bytes.readUInt16LE(18), 62, 'expected x86_64')
  assert.ok(bytes.readBigUInt64LE(24) > 0n, 'missing ELF entry point')
  assert.equal(bytes.subarray(8, 11).toString('hex') === '414902', runtime, 'type 2 runtime')
  if (runtime) {
    const end = bytes.readBigUInt64LE(40) + BigInt(bytes.readUInt16LE(58) * bytes.readUInt16LE(60))
    assert.equal(end, BigInt(bytes.length), 'unexpected SquashFS offset')
  }
}

// Tauri patches the first unknown bundle type in the house, even when it
// belongs to an embedded ELF. Set the inner host's real type before hashing
// the template. The outer bundler can then only mark the house as a deb.
export function appImageHost(source) {
  const unknown = '__TAURI_BUNDLE_TYPE_VAR_UNK'
  const app = '__TAURI_BUNDLE_TYPE_VAR_APP'
  const offset = source.indexOf(unknown)
  assert.ok(offset >= 0, 'missing Tauri bundle type in the Linux host')
  assert.equal(source.indexOf(unknown, offset + 1), -1, 'duplicate Tauri bundle type in the Linux host')
  assert.equal(app.length, unknown.length)
  const host = Buffer.from(source)
  host.write(app, offset, 'ascii')
  return host
}

function dependencies(host) {
  const dynamic = execFileSync('readelf', ['--wide', '-d', host], {
    encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' },
  })
  const names = [...dynamic.matchAll(/\(NEEDED\).*?\[([^\]]+)\]/g)].map(m => m[1]).sort()
  for (const lib of ['libwebkit2gtk-4.1.so.0', 'libgtk-3.so.0']) {
    assert.ok(names.includes(lib), 'missing WebView dependency ' + lib)
  }
  assert.ok(names.every(n => /^[a-zA-Z0-9+._-]+$/.test(n)))
  assert.doesNotMatch(dynamic, /\((?:RPATH|RUNPATH)\)/, 'host must not use build paths')
  return Buffer.from([
    'AI Fairy · Linux x86_64 · Ubuntu 24.04',
    '随包提供独立宿主、公开精灵快照和静态 AppImage type 2 runtime ' + tag + '。不捆绑系统共享库。',
    '系统提供 GTK 3、WebKitGTK 4.1、图形会话和视频驱动。3D 需要 WebGL 2。',
    '音视频依赖 GStreamer、系统音频及对应编码插件。系统朗读需要可用语音服务。',
    '直接运行需可执行权限与 /dev/fuse，无法挂载时可用 --appimage-extract-and-run。',
    '宿主直接依赖的系统库（另需各库自身的依赖）', ...names, '',
  ].join('\n'))
}

async function build() {
  assert.equal(process.platform, 'linux')
  assert.equal(process.arch, 'x64')
  const runtime = await download('runtime')
  checkElf(runtime, true)
  const license = await download('license')
  execFileSync('cargo', ['build', '--release', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
    '--bin', 'fairy-solo', '--features', 'solo-host'], { stdio: 'inherit' })
  const hostPath = join(resolve(process.env.CARGO_TARGET_DIR || 'src-tauri/target'), 'release/fairy-solo')
  const host = appImageHost(readFileSync(hostPath))
  checkElf(host)
  const libs = dependencies(hostPath)
  const header = Buffer.alloc(28)
  header.write('FAIRY-LNX-X64-01')
  for (const [i, part] of [runtime, license, libs].entries()) header.writeUInt32LE(part.length, 16 + i * 4)
  const bytes = Buffer.concat([header, runtime, license, libs, host])
  const stem = 'src-tauri/gen/solo-template/linux-x64'
  mkdirSync('src-tauri/gen/solo-template', { recursive: true })
  writeFileSync(stem + '.bin', bytes)
  writeFileSync(stem + '.sha256', digest(bytes) + '\n')
  console.log('Standalone Linux template bytes', bytes.length, 'SHA-256', digest(bytes))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await build()
