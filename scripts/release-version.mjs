// Only a new release note matching all four version fields can publish.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const read = path => readFileSync(path, 'utf8')
const { version } = JSON.parse(read('package.json'))
assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version, version)
for (const file of ['src-tauri/Cargo.toml', 'src-tauri/Cargo.lock']) {
  assert.equal(read(file).match(/name = "ai-fairy"\r?\nversion = "([^"]+)"/)?.[1], version)
}
assert.match(version, /^\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?$/)
const tag = 'v' + version
const note = '.github/releases/' + tag + '.md'
if (process.env.GITHUB_EVENT_NAME === 'push' && process.env.GITHUB_REF === 'refs/heads/main') {
  const added = execFileSync('git', ['diff', '--diff-filter=A', '--name-only', 'HEAD^1', 'HEAD', '--', note], { encoding: 'utf8' })
  if (added.trim() === note && read(note).trim()) console.log('tag=' + tag)
}
