// Validate CI output without installing it. Never treat a package as a desktop test.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checkSolo } from './check-solo.mjs'

export function checkDeb({ architecture, version, dependencies, files }, expected) {
  assert.equal(architecture, 'amd64')
  assert.equal(version, expected)
  assert.match(dependencies, /\blibwebkit2gtk-4\.1-0\b/)
  assert.match(dependencies, /\blibgtk-3-0(?:t64)?\b/)
  assert.match(files, /(?:^|[ \t])(?:\.\/)?usr\/bin\/ai-fairy\s*$/m)
  assert.match(files, /(?:^|[ \t])(?:\.\/)?usr\/share\/applications\/[^\n]*\.desktop\s*$/m)
  assert.doesNotMatch(files, /\.(?:onnx|wav|whl|webm|tflite)\s*$/mi)
}

export function checkDebTemplate(house, template) {
  const start = house.indexOf(template)
  assert.ok(start > 0 && template.length > 0, 'missing or altered offline template in the deb payload')
  assert.equal(house.indexOf(template, start + 1), -1, 'duplicate offline template in the deb payload')
  const deb = '__TAURI_BUNDLE_TYPE_VAR_DEB'
  assert.ok(house.subarray(0, start).includes(deb) || house.subarray(start + template.length).includes(deb),
    'missing Tauri deb marker outside the embedded host')
}

// Tauri restores the build-tree binary after bundling. Only the copy in
// the actual deb reveals whether the embedded AppImage host was changed.
function checkDebPayload(path) {
  const dir = mkdtempSync(join(tmpdir(), 'fairy-deb-'))
  try {
    execFileSync('dpkg-deb', ['--extract', path, dir])
    const app = join(dir, 'usr/bin/ai-fairy')
    assert.ok(lstatSync(app).isFile(), 'expected a regular Linux application')
    const template = readFileSync('src-tauri/gen/solo-template/linux-x64.bin')
    checkDebTemplate(readFileSync(app), template)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export function checkNsis(buffer) {
  assert.equal(buffer.subarray(0, 2).toString(), 'MZ')
  assert.ok(buffer.length >= 64)
  const offset = buffer.readUInt32LE(60)
  assert.equal(buffer.subarray(offset, offset + 4).toString('hex'), '50450000')
  assert.ok(buffer.includes('NullsoftInst'), 'missing NSIS signature')
  assert.ok(buffer.length <= 15 * 1024 * 1024, 'Windows installer exceeds 15 MiB')
}

// Tauri restores the build-tree EXE after patching the copy sent to NSIS.
// Read just the installed executable, without running the installer or writing files.
export function readNsisApp(path, expectedBytes) {
  const sevenZip = join(process.env.ProgramFiles || 'C:\\Program Files', '7-Zip', '7z.exe')
  const app = execFileSync(existsSync(sevenZip) ? sevenZip : '7z',
    ['e', '-so', '-bd', '-y', '--', path, 'ai-fairy.exe'],
    { maxBuffer: expectedBytes + 1, windowsHide: true })
  assert.equal(app.length, expectedBytes, 'unexpected NSIS application size')
  return app
}

// Only publish results from a validated package. Build outputs, on-disk
// installation footprint and resident memory are different measurements.
export function buildSummary({ commit, version, format, bytes, sha256, appBytes, arch, solo }) {
  assert.match(commit, /^[0-9a-f]{40}$/)
  assert.match(version, /^\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?$/)
  assert.match(sha256, /^[0-9a-f]{64}$/)
  const platform = { nsis: 'Windows', deb: 'Linux', dmg: 'macOS' }
  assert.ok(Object.hasOwn(platform, format))
  assert.ok(['arm64', 'x64', 'x86_64', 'amd64', 'universal'].includes(arch))
  assert.ok([bytes, appBytes].every(n => Number.isSafeInteger(n) && n > 0))
  return [
    '### AI Fairy ' + version + ' · ' + platform[format] + ' ' + arch,
    '',
    '| 构建提交 | 格式 | 下载字节 | 主程序字节 |',
    '| --- | --- | ---: | ---: |',
    '| ' + commit + ' | ' + format + ' | ' + bytes + ' | ' + appBytes + ' |',
    '',
    ...(solo ? ['| 单宠运行时字节 | 内置模板字节 | 未签名示例 EXE 字节 |', '| ---: | ---: | ---: |',
      '| ' + solo.runtime + ' | ' + solo.template + ' | ' + solo.sample + ' |', ''] : []),
    '**安装包 SHA-256**  ' + sha256,
    '',
    '已完成构建产物校验。实际安装增量、系统 WebView、内存及 CPU 须另行实测。',
    '',
  ].join('\n')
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
  const binary = join('src-tauri', 'target', 'release', format === 'nsis' ? 'ai-fairy.exe' : 'ai-fairy')
  let arch, solo
  if (format === 'nsis') {
    checkNsis(bytes)
    // The installer stub may be 32-bit. Check the application payload separately.
    const app = readNsisApp(path, statSync(binary).size)
    assert.equal(app.readUInt16LE(app.readUInt32LE(60) + 4), 0x8664, 'x64 application expected')
    arch = 'x64'
    if (process.argv.includes('--solo')) solo = checkSolo(app)
  } else if (format === 'deb') {
    const dpkg = (action, ...fields) => execFileSync('dpkg-deb', [action, path, ...fields],
      { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim()
    const dependencies = dpkg('--field', 'Depends')
    console.log('Depends', dependencies)
    arch = dpkg('--field', 'Architecture')
    checkDeb({ architecture: arch, version: dpkg('--field', 'Version'),
      dependencies, files: dpkg('--contents') }, version)
    checkDebPayload(path)
  } else {
    execFileSync('hdiutil', ['verify', path], { stdio: 'inherit' })
    const targets = execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim().split(/\s+/)
    arch = targets.length === 1 ? targets[0] : 'universal'
  }
  const record = { commit: process.env.GITHUB_SHA, version, format, bytes: bytes.length,
    sha256: hash, arch, appBytes: statSync(binary).size }
  if (solo) record.solo = solo
  console.log(JSON.stringify(record))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, buildSummary(record))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv[2])
