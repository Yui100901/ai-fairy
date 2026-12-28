// A release represents a complete minor milestone. Feature PRs can update
// development versions without creating additional downloads or tags.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const read = path => readFileSync(path, 'utf8')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const { version } = JSON.parse(read('package.json'))
assert.equal(JSON.parse(read('src-tauri/tauri.conf.json')).version, version)
for (const file of ['src-tauri/Cargo.toml', 'src-tauri/Cargo.lock']) {
  assert.equal(read(file).match(/name = "ai-fairy"\r?\nversion = "([^"]+)"/)?.[1], version)
}
assert.match(version, /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-z]+\.\d+)?$/)

function releaseTag() {
  if (process.env.GITHUB_EVENT_NAME !== 'push' || process.env.GITHUB_REF !== 'refs/heads/main') return
  if (!/^\d+\.\d+\.0$/.test(version)) return

  const tag = 'v' + version
  const note = '.github/releases/' + tag + '.md'
  const added = git('diff', '--no-renames', '--diff-filter=A', '--name-only', 'HEAD^1', 'HEAD', '--', note)
  if (added !== note || !read(note).trim()) return

  // The web job checks out all tags. An existing tag also suppresses a
  // workflow rerun or a removed and re-added release note.
  const minor = tag.slice(0, -2)
  const existing = git('tag', '--sort=refname', '--list', minor, minor + '.*', minor + '-*')
  if (existing) {
    // Exactly one transition from the three previous 0.2 previews on main.
    if (tag !== 'v0.2.0' || git('rev-parse', 'HEAD^1') !== 'b2e4fe204d0453ef3f982803c3b9b8a8e4a683d5' ||
      existing !== 'v0.2.0-alpha.1\nv0.2.0-alpha.2\nv0.2.0-alpha.3') return
  }
  return tag
}

const tag = releaseTag()
if (tag) console.log('tag=' + tag)
