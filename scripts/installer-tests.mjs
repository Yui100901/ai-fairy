import { buildSummary, checkDeb, checkDebTemplate, checkNsis } from './check-installer.mjs'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { checkPortable } from './solo-template.mjs'
import { appImageHost, checkElf, checkedDownload } from './solo-template-linux.mjs'
import { qaConfig, verifyQaIdentity } from './windows-qa.mjs'
import { checkAppleRuntime } from './solo-macos.mjs'
import { checkWindowsFixtures, checkWindowsTemplate } from './check-solo.mjs'

const commands = 'Load command 12\n      cmd LC_BUILD_VERSION\n  platform MACOS\n     minos 13.0\n       sdk 15.5\n'
const system = '/tmp/fairy-solo:\n\t/System/Library/Frameworks/WebKit.framework/Versions/A/WebKit (compatibility version 1)\n\t/usr/lib/libSystem.B.dylib (compatibility version 1)\n'

test('the DMG embeds the solo host and macOS CI verifies the resulting apps', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
  const { scripts } = JSON.parse(read('../package.json'))
  assert.equal(scripts['build:solo-macos'], 'pnpm build:solo && node scripts/solo-macos.mjs build')
  const [prepare, build] = scripts['package:dmg'].split(/\s*&&\s*/)
  assert.equal(prepare, 'pnpm build:solo-macos')
  assert.match(build, /^tauri build\b.*--bundles dmg\b.*--features embed-solo\b/)
  assert.equal(scripts['check:solo-macos'], 'node scripts/solo-macos.mjs check')

  // Ordinary PRs run this contract even when no Apple runner is scheduled.
  const steps = read('../.github/workflows/desktop.yml').split(/^      - /m)
  const pack = steps.findIndex(step => step.includes('run: pnpm run package:${{ matrix.format }}'))
  const verify = steps.findIndex(step => step.includes("if: runner.os == 'macOS'")
    && /^\s*run: pnpm check:solo-macos\s*$/m.test(step))
  const upload = steps.findIndex(step => step.startsWith('uses: actions/upload-artifact@'))
  assert.ok(pack >= 0 && pack < verify && verify < upload, 'verify the Mac export after packaging and before upload')
})

test('macOS templates require a single native arm64 host targeted at macOS 13.0', () => {
  checkAppleRuntime('arm64', commands, system)
  checkAppleRuntime('arm64', commands.replace('13.0', '13.0.0'), system)
  for (const arch of ['x86_64', 'x86_64 arm64', 'arm64e']) {
    assert.throws(() => checkAppleRuntime(arch, commands, system))
  }
  for (const value of ['14.0', '13.1', '13x0', '12.5']) {
    assert.throws(() => checkAppleRuntime('arm64', commands.replace('13.0', value), system))
  }
  assert.throws(() => checkAppleRuntime('arm64', commands.replace('MACOS', 'IOS'), system))
})

test('a template cannot depend on libraries in a local checkout or package manager', () => {
  for (const root of ['/opt/homebrew/lib', '@rpath', '/usr/local/lib', '/tmp/checkout', '/usr/lib-old']) {
    assert.throws(() => checkAppleRuntime('arm64', commands, system.replace('/usr/lib', root)))
  }
  assert.throws(() => checkAppleRuntime('arm64', commands, '/tmp/fairy-solo:\n'))
})

test('isolates each Windows candidate and rejects a production or stale binary', () => {
  const first = 'a'.repeat(40)
  const second = 'b'.repeat(40)
  const config = qaConfig(first)
  assert.deepEqual(qaConfig(first), config)
  assert.notEqual(qaConfig(second).identifier, config.identifier)
  assert.notEqual(qaConfig(second).productName, config.productName)
  assert.throws(() => qaConfig('../branch'))
  assert.throws(() => qaConfig(first.slice(0, 12)))
  const binary = Buffer.concat([
    Buffer.from(config.identifier), Buffer.from(config.productName, 'utf16le'),
  ])
  verifyQaIdentity(binary, first)
  assert.throws(() => verifyQaIdentity(binary, second))
  assert.throws(() => verifyQaIdentity(Buffer.from('com.yui100901.ai-fairy\0AI Fairy'), first))
  assert.throws(() => verifyQaIdentity(Buffer.from(config.identifier), first))
})

test('checks the packaged version, architecture, WebView runtime and desktop entry', () => {
  const base = { architecture: 'amd64', version: '0.3.0-dev.0',
    dependencies: 'libgtk-3-0t64, libwebkit2gtk-4.1-0',
    files: './usr/bin/ai-fairy\n./usr/share/applications/AI Fairy.desktop' }
  checkDeb(base, base.version)
  checkDeb({ ...base, files: '-rwxr-xr-x 0/0 100 2026-12-28 07:24 usr/bin/ai-fairy\n' +
    '-rw-r--r-- 0/0 161 2026-12-28 07:24 usr/share/applications/AI Fairy.desktop' }, base.version)
  for (const changed of [{ files: base.files.replace('./usr/bin/', './extra/usr/bin/') }, { architecture: 'arm64' }, { dependencies: 'libgtk-3-0' },
    { version: '0.2.0' }, { files: base.files.split('\n')[0] },
    { files: base.files + '\n./usr/share/model.onnx' }]) {
    assert.throws(() => checkDeb({ ...base, ...changed }, base.version))
  }
})

test('the nested AppImage host is marked before hashing and survives either deb link order', () => {
  const unknown = '__TAURI_BUNDLE_TYPE_VAR_UNK'
  const deb = '__TAURI_BUNDLE_TYPE_VAR_DEB'
  const inner = 'ELF-solo-' + unknown + '-end'
  const outer = 'ELF-house-' + unknown
  const pack = text => Buffer.from(text.replace(unknown, deb))
  const original = Buffer.from(inner)
  assert.throws(() => checkDebTemplate(pack('ELF-' + inner + outer), original), /altered/)

  const host = appImageHost(original)
  assert.equal(original.toString(), inner)
  assert.equal(host.toString(), 'ELF-solo-__TAURI_BUNDLE_TYPE_VAR_APP-end')
  assert.equal(host.length, original.length)
  checkDebTemplate(pack('ELF-' + host + outer), host)
  checkDebTemplate(pack(outer + host), host)
  assert.throws(() => checkDebTemplate(pack(outer), host), /missing/)
  assert.throws(() => checkDebTemplate(pack(outer + host + host), host), /duplicate/)
  assert.throws(() => checkDebTemplate(Buffer.from(outer + host), host), /deb marker/)
  assert.throws(() => checkDebTemplate(Buffer.from(outer + host + deb), Buffer.from(host + deb)), /deb marker/)
  assert.throws(() => appImageHost(Buffer.from('ELF-solo')), /missing/)
  assert.throws(() => appImageHost(Buffer.from(inner + unknown)), /duplicate/)
})

test('checks PE and NSIS signatures and the inclusive size ceiling', () => {
  const data = Buffer.alloc(15 * 1024 * 1024 + 1)
  data.write('MZ')
  data.writeUInt32LE(128, 60)
  data.write('PE', 128)
  const ok = data.subarray(0, -1)
  assert.throws(() => checkNsis(ok))
  data.write('NullsoftInst', 200)
  checkNsis(ok)
  assert.throws(() => checkNsis(data))
  assert.throws(() => checkNsis(data.subarray(0, 8)))
})

test('the NSIS bundle marker must change in the house, never inside the embedded host', () => {
  const marker = '__TAURI_BUNDLE_TYPE_VAR_UNK'
  const patch = bytes => Buffer.from(bytes.replace(marker, '__TAURI_BUNDLE_TYPE_VAR_NSS'))
  const host = 'MZ-solo-' + marker
  const original = Buffer.from(host)
  checkWindowsTemplate(patch('MZ-house-' + marker + host), original)
  // The restored build output still contains the original bytes in both layouts.
  assert.throws(() => checkWindowsTemplate(patch('MZ-house-' + host + marker), original), /altered/)
  assert.throws(() => checkWindowsTemplate(patch('MZ-house-' + marker), original), /missing/)
  assert.throws(() => checkWindowsTemplate(patch('MZ-house-' + marker + host + host), original), /duplicate/)
})

test('portable applications need x64 GUI, icon and version resources and system dependencies', () => {
  const data = Buffer.alloc(1024)
  data.write('MZ')
  const pe = 64
  data.writeUInt32LE(pe, 60)
  data.write('PE', pe)
  for (const [at, value] of [[4, 0x8664], [6, 1], [20, 240], [22, 2], [24, 0x20b], [92, 2]]) {
    data.writeUInt16LE(value, pe + at)
  }
  const section = pe + 264
  data.writeUInt32LE(0x1000, section + 12)
  data.writeUInt32LE(512, section + 16)
  data.writeUInt32LE(512, section + 20)
  data.writeUInt32LE(0x1000, pe + 144)
  data.writeUInt32LE(0x1040, 512 + 12)
  data.write('kernel32.dll', 576)
  data.writeUInt32LE(0x1080, pe + 152)
  data.writeUInt16LE(3, 640 + 14)
  for (const [index, id] of [3, 14, 16].entries()) data.writeUInt32LE(id, 656 + 8 * index)
  checkPortable(data)
  for (const [at, value] of [[pe + 4, 0xaa64], [pe + 22, 0x2002], [pe + 92, 3],
    [pe + 168, 1], [656, 1], [576, 'WebView2Loader.dll'], [576, 'vcruntime140.dll'], [800, 'NullsoftInst']]) {
    const bad = Buffer.from(data)
    if (typeof value === 'number') bad.writeUInt16LE(value, at)
    else bad.write(value, at)
    assert.throws(() => checkPortable(bad))
  }
})

test('Windows house exports must complete all four isolated self-checks even when Cargo exits successfully', () => {
  const reports = ['pet offline', 'work offline', 'pet ai', 'work full'].map(name => 'solo-windows-fixture-ok ' + name)
  const stdout = ['running 1 test', ...reports, 'test result: ok. 1 passed'].join('\r\n')
  checkWindowsFixtures({ status: 0, stdout })
  checkWindowsFixtures({ status: 0, stdout: reports.join('\n') })
  for (const missing of ['running 0 tests', 'test ... ignored', 'test result: ok. 1 passed',
    reports.slice(0, -1).join('\n'), stdout.replace('work full', 'pet ai')]) {
    assert.throws(() => checkWindowsFixtures({ status: 0, stdout: missing }), /missing or unexpected/)
  }
  for (const status of [1, null]) {
    assert.throws(() => checkWindowsFixtures({ status, stdout }), /self-check failed/)
  }
  assert.throws(() => checkWindowsFixtures({ error: new Error('cargo unavailable') }), /cargo unavailable/)
})

test('candidate summary pins package bytes to one commit and never claims device acceptance', () => {
  const data = { commit: 'a'.repeat(40), version: '0.3.0-dev.0', format: 'deb', arch: 'amd64',
    bytes: 4000000, appBytes: 10240000, sha256: 'f'.repeat(64) }
  for (const [format, arch] of [['deb', 'amd64'], ['nsis', 'x64'], ['dmg', 'arm64']]) {
    const summary = buildSummary({ ...data, format, arch })
    assert.ok(summary.includes(data.commit) && summary.includes(data.sha256))
    assert.ok(summary.includes(arch) && summary.includes('4000000 | 10240000'))
    assert.match(summary, /须另行实测/)
  }
  for (const invalid of [{ commit: '' }, { sha256: 'incomplete' }, { arch: 'unknown' },
    { format: 'other' }, { appBytes: 0 }, { bytes: -1 }, { version: '0.3.0\n# other' }]) {
    assert.throws(() => buildSummary({ ...data, ...invalid }))
  }
})

test('Linux template rejects the wrong ELF architecture, image offset and unpinned assets', () => {
  const host = Buffer.alloc(64)
  host.write('7f454c46020101', 0, 'hex')
  host.writeUInt16LE(3, 16)
  host.writeUInt16LE(62, 18)
  host.writeBigUInt64LE(1n, 24)
  checkElf(host)
  const runtime = Buffer.from(host)
  runtime.write('414902', 8, 'hex')
  runtime.writeBigUInt64LE(64n, 40)
  checkElf(runtime, true)
  assert.throws(() => checkElf(runtime))
  assert.throws(() => checkElf(host, true))
  for (const i of [0, 4, 5, 8, 16, 18, 24, 40]) {
    const bad = Buffer.from(runtime)
    bad[i] = 0
    assert.throws(() => checkElf(bad, true))
  }
  assert.throws(() => checkedDownload('runtime', runtime), /size/)
  assert.throws(() => checkedDownload('runtime', Buffer.alloc(944632)), /SHA-256/)
  assert.throws(() => checkedDownload('license', Buffer.alloc(1678)), /SHA-256/)
})
