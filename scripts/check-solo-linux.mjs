// Linux CI only. This exercises the real export API and the published type 2
// extractor without assuming access to /dev/fuse or a graphical session.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmSync, rmdirSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkedDownload, checkElf } from './solo-template-linux.mjs'

const sha = data => createHash('sha256').update(data).digest('hex')
const text = path => readFileSync(path, 'utf8')

function verifyPack(file, receipt) {
  const data = readFileSync(file)
  assert.equal(data.subarray(0, 16).toString(), 'FAIRY-SOLO-DATA1')
  const trailer = data.subarray(-72)
  assert.equal(trailer.subarray(0, 16).toString(), 'FAIRY-SOLO-PACK1')
  assert.equal(trailer.readBigUInt64LE(16), 16n)
  assert.equal(trailer.subarray(40).toString('hex'), sha(data.subarray(0, -32)))
  const end = 16 + Number(trailer.readBigUInt64LE(24))
  const manifest = data.subarray(16, end)
  const payload = data.subarray(end, -72)
  assert.equal(sha(manifest), receipt.manifestDigest)
  assert.equal(payload.length, receipt.payloadBytes)
  assert.equal(payload.length, Number(trailer.readBigUInt64LE(32)))
  const json = JSON.parse(manifest)
  assert.equal(json.runtime.os, 'linux')
  assert.equal(json.runtime.arch, 'x64')
  assert.deepEqual(json.files.map(f => f.key), ['icon.png', 'manifest.json', 'appearance.json', 'pet.png'])
  for (const f of json.files) {
    assert.equal(sha(payload.subarray(f.offset, f.offset + f.length)), f.sha256)
  }
  return json
}

// Tauri restarts the AppImage with the host's arguments. Probe the packaged
// launcher without a desktop by substituting an argv printer for this copy only.
function checkRestart(root, launcher, image, env) {
  const extracted = 'appimage_extracted_' + 'a'.repeat(32)
  const args = (name, flags, appImage = image) => {
    const app = join(root, name)
    const script = join(app, 'AppRun')
    mkdirSync(join(app, 'usr/bin'), { recursive: true })
    copyFileSync(launcher, script)
    copyFileSync('/bin/echo', join(app, 'usr/bin/fairy-solo'))
    return execFileSync(script, flags, {
      env: { ...env, APPIMAGE: appImage, DISPLAY: ':invalid' }, encoding: 'utf8', timeout: 10000,
    }).trim()
  }
  assert.equal(args(extracted, []), '--appimage-extract-and-run')
  assert.equal(args(extracted, ['--compat']), '--appimage-extract-and-run --compat')
  assert.equal(args(extracted, ['--solo-self-check']), '--solo-self-check')
  assert.equal(args(extracted, ['--compat'], ''), '--compat')
  assert.equal(args('.mount_fairy123456', ['--compat']), '--compat')
  assert.equal(args('manual', []), '')
}

// A loader may report missing weak symbols with exit status 0. Test the
// packaged launcher with deterministic ldd output, including mixed failures.
function checkLoader(root, launcher, env) {
  const app = join(root, '检查 共享库')
  const host = join(app, 'usr/bin/fairy-solo')
  const script = join(app, 'AppRun')
  mkdirSync(join(app, 'usr/bin'), { recursive: true })
  copyFileSync(launcher, script)
  copyFileSync('/bin/echo', host)
  const mock = join(app, 'ldd')
  writeFileSync(mock, '#!/bin/sh\n[ "$LC_ALL" = C ] || exit 2\nprintf "%s\\n" "$REPORT"\nexit "$CODE"\n', { mode: 0o755 })
  function check(report, expected, code = 0) {
    const result = spawnSync(script, ['--solo-self-check'], {
      env: { ...env, PATH: app + ':' + env.PATH, REPORT: report, CODE: String(code) },
      encoding: 'utf8', timeout: 10000,
    })
    assert.equal(result.status, expected, result.stderr)
    assert.equal(result.stdout.trim(), expected === 0 ? '--solo-self-check' : '')
    return result.stderr
  }
  const weak = host + ": /lib/x86_64-linux-gnu/libc.so.6: weak version `GLIBC_2.39' not found (required by " + host + ")"
  const missing = '  libmissing.so => not found'
  const strong = weak.replace('weak version', 'version')
  assert.match(check(weak, 0), /weak version/)
  assert.match(check(weak + '\n' + missing, 69), /libmissing\.so/)
  assert.match(check(missing + '\n' + weak, 69), /libmissing\.so/)
  assert.match(check(weak + '\n' + strong, 69), /GLIBC_2\.39/)
  assert.match(check(weak, 69, 1), /GLIBC_2\.39/)
}

function check(root) {
  // Cargo features are additive. Either package can pull Tao's global
  // XInput listener back in even when the app doesn't request it (#804, #805).
  for (const features of ['solo-host', 'embed-solo,tauri/custom-protocol']) {
    const tao = execFileSync('cargo', [
      'tree', '--locked', '--offline', '--color', 'never', '--manifest-path', 'src-tauri/Cargo.toml',
      '--features', features, '--edges', 'normal', '--invert', 'tao', '--depth', '0', '--format', '{f}',
    ], { encoding: 'utf8' }).trim()
    assert.ok(tao && !tao.split(',').includes('x11'), 'unexpected Tao features for ' + features + ': ' + tao)
  }
  const dir = name => {
    const path = join(root, name)
    mkdirSync(path)
    return path
  }
  const original = dir('原始目录')
  const delivery = dir('移动后的程序 directory')
  const scratch = dir('隔离运行')
  const env = {
    PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TMPDIR: dir('tmp'), HOME: dir('home'),
    XDG_CONFIG_HOME: dir('config'), XDG_DATA_HOME: dir('data'), XDG_CACHE_HOME: dir('cache'),
    XDG_STATE_HOME: dir('state'), APPDIR: original,
  }
  const run = (file, args, status = 0) => {
    const r = spawnSync(file, args, { env, cwd: scratch, encoding: 'utf8', timeout: 120000 })
    if (r.error) throw r.error
    assert.equal(r.status, status, file + ' ' + args.join(' ') + '\n' + r.stdout + r.stderr)
    return r.stdout + r.stderr
  }
  const output = execFileSync('cargo', [
    'run', '--quiet', '--locked', '--offline', '--manifest-path', 'src-tauri/Cargo.toml',
    '--features', 'embed-solo', '--example', 'solo_linux', '--', original,
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const saved = JSON.parse(output.trim().split('\n').at(-1))
  assert.equal(saved.name, '测试小白.AppImage')
  assert.equal(saved.signed, false)
  assert.deepEqual(readdirSync(original), [saved.name])
  const image = join(delivery, '改名 小白.AppImage')
  renameSync(join(original, saved.name), image)
  rmdirSync(original)
  assert.ok(!existsSync(original))
  const bytes = readFileSync(image)
  assert.equal(bytes.length, saved.bytes)
  assert.equal(lstatSync(image).mode & 0o777, 0o755)
  const offset = Number(run(image, ['--appimage-offset']).trim())
  const runtime = checkedDownload('runtime', bytes.subarray(0, offset))
  checkElf(runtime, true)
  assert.equal(bytes.subarray(offset, offset + 4).toString(), 'hsqs')
  run('unsquashfs', ['-s', '-o', String(offset), image])
  run(image, ['--appimage-extract'])
  const app = join(scratch, 'squashfs-root')
  const launcher = join(app, 'AppRun')
  const host = join(app, 'usr/bin/fairy-solo')
  const share = name => join(app, 'usr/share/fairy-solo', name)
  const content = share('content.pack')
  const manifest = verifyPack(content, saved.receipt)
  assert.equal(text(share('credits.txt')).trim(), manifest.credits.join('\n'))
  checkedDownload('license', readFileSync(share('runtime-LICENSE')))
  assert.deepEqual(readFileSync(join(app, '.DirIcon')), readFileSync(join(app, 'fairy-solo.png')))
  assert.equal(readFileSync(join(app, '.DirIcon')).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.ok(!text(launcher).includes(root))
  assert.equal(lstatSync(launcher).mode & 0o111, 0o111)
  assert.equal(lstatSync(host).mode & 0o111, 0o111)
  const hostBytes = readFileSync(host)
  checkElf(hostBytes)
  assert.ok(hostBytes.includes('__TAURI_BUNDLE_TYPE_VAR_APP') && !hostBytes.includes('__TAURI_BUNDLE_TYPE_VAR_UNK'),
    'expected the AppImage bundle type in the exported host')
  const desktop = join(app, 'fairy-solo.desktop')
  run('desktop-file-validate', [desktop])
  assert.match(text(desktop), /^Exec=fairy-solo$/m)
  assert.match(text(desktop), /^Icon=fairy-solo$/m)
  assert.equal(text(desktop).split('\n').find(s => s.startsWith('Name=')), 'Name=' + manifest.program)
  assert.ok(text(desktop).includes('X-AppImage-Version=' + manifest.edition + '\n'))
  checkRestart(root, launcher, image, env)
  checkLoader(root, launcher, env)
  const deps = run(launcher, ['--solo-dependencies'])
  for (const item of ['libgtk-3.so.0', 'libwebkit2gtk-4.1.so.0', 'GStreamer', '/dev/fuse', 'WebGL']) {
    assert.ok(deps.includes(item), item)
  }
  const leftovers = join(env.TMPDIR, 'play-stale')
  mkdirSync(leftovers)
  writeFileSync(join(leftovers, 'manifest.json'), 'damaged')
  const tree = [delivery, image, app, ...readdirSync(app, { recursive: true }).map(path => join(app, path))]
  const modes = tree.map(path => {
    const info = lstatSync(path)
    assert.ok(!info.isSymbolicLink())
    return info.mode & 0o777
  })
  try {
    tree.forEach((path, i) => chmodSync(path, modes[i] & ~0o222))
    run(launcher, ['--solo-self-check'])
    run(image, ['--appimage-extract-and-run', '--solo-self-check'])
    assert.match(run(launcher, ['--solo-diagnose'], 69), /X11.*Wayland/)
    assert.equal(text(join(leftovers, 'manifest.json')), 'damaged')
    assert.deepEqual(readdirSync(env.XDG_DATA_HOME), [])
  } finally {
    tree.forEach((path, i) => chmodSync(path, modes[i]))
  }
  const damaged = readFileSync(content)
  damaged[damaged.length - 73] ^= 1
  writeFileSync(content, damaged)
  run(launcher, ['--solo-self-check'], 2)
  run('patchelf', ['--replace-needed', 'libwebkit2gtk-4.1.so.0', 'libmissing-ci-check.so', host])
  assert.match(run(launcher, ['--solo-self-check'], 69), /libmissing-ci-check\.so/)
  assert.equal(sha(readFileSync(image)), sha(bytes))
  console.log('Verified Linux x86_64 AppImage via extraction and isolated self-check. FUSE mounting and desktop interaction were not tested.')
}

assert.equal(process.platform, 'linux')
const root = mkdtempSync(join(tmpdir(), 'fairy-appimage-'))
try {
  check(root)
} finally {
  rmSync(root, { recursive: true, force: true })
}
