import { buildSummary, checkDeb, checkNsis } from './check-installer.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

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
