// Extract one x64 QA executable. No installer execution or machine changes.
import assert from 'node:assert/strict'
import { readdirSync, statSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { qaConfig, verifyQaIdentity } from '../windows-qa.mjs'
import { readNsisApp, checkNsis } from '../check-installer.mjs'

const sha = execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim()
assert.equal(process.platform, 'win32')
assert.equal(sha, process.env.GITHUB_SHA)
assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch')
const dir = 'src-tauri/target/release/bundle/nsis'
const files = readdirSync(dir).filter(f => f.endsWith('.exe'))
assert.equal(files.length, 1)
const path = join(dir, files[0])
checkNsis(readFileSync(path))
const bytes = readNsisApp(path, statSync('src-tauri/target/release/ai-fairy.exe').size)
verifyQaIdentity(bytes, sha)
assert.equal(bytes.readUInt16LE(bytes.readUInt32LE(60) + 4), 0x8664)
const dest = process.argv[2]
assert.equal(readdirSync(dest).length, 0)
writeFileSync(join(dest, 'ai-fairy.exe'), bytes, {flag:'wx'})
console.log(JSON.stringify({sha, id:qaConfig(sha).identifier, bytes:bytes.length, hash:createHash('sha256').update(bytes).digest('hex')}))
