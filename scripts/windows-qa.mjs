// The test installer must not take the product name or data directory of
// a production install. The same commit can be reinstalled in place.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function qaConfig(commit) {
  assert.match(commit, /^[0-9a-f]{40}$/)
  const code = commit.slice(0, 12)
  return {
    identifier: 'com.yui100901.ai-fairy.qa-' + code,
    productName: 'AI Fairy QA ' + code,
  }
}

export function verifyQaIdentity(bytes, commit) {
  const { identifier, productName } = qaConfig(commit)
  assert.ok(bytes.includes(identifier), 'missing QA identifier in compiled application')
  assert.ok(bytes.includes(productName) || bytes.includes(Buffer.from(productName, 'utf16le')),
    'missing QA product name in compiled application')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (process.env.GITHUB_ACTIONS) {
    assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch')
    assert.equal(process.env.GITHUB_SHA, commit)
  }
  const config = qaConfig(commit)
  if (process.argv[2] === 'configure') {
    mkdirSync('src-tauri/gen', { recursive: true })
    writeFileSync('src-tauri/gen/windows-qa.json', JSON.stringify(config) + '\n')
  } else {
    assert.equal(process.argv[2], 'verify')
    verifyQaIdentity(readFileSync('src-tauri/target/release/ai-fairy.exe'), commit)
  }
  console.log('Windows QA', commit, config.productName, config.identifier)
}
