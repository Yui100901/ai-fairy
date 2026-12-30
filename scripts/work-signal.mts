// Optional, user-configured hook command. It never reads stdin. Accept only
// three preconfigured constants, never the hook's JSON or agent arguments.
import { closeSync, lstatSync, openSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const codes = new Map([
  ['codex:UserPromptSubmit', 'c-submit'], ['codex:active', 'c-active'],
  ['codex:waitingOnApproval', 'c-wait'], ['codex:systemError', 'c-error'],
  ['codex:idle', 'c-idle'], ['codex:Stop', 'c-idle'],
  ['agy:PreInvocation', 'a-invoke'], ['agy:PreToolUse', 'a-tool'], ['agy:Stop', 'a-stop'],
  ...['thinking', 'busy', 'waiting', 'done', 'failed', 'testing', 'compacting', 'workspace', 'assisting'].map(value => [value, value] as const),
])

export function mark([code, slot, event, ...extra]: string[]) {
  if (!code || !slot || !event || extra.length || !/^[A-Za-z0-9]{22}$/.test(code) ||
    !/^[1-9][0-9]{0,3}$/.test(slot)) return false
  const kind = codes.get(event)
  if (!kind) return false
  const dir = join(tmpdir(), 'ai-fairy-work-' + code)
  try {
    if (!lstatSync(dir).isDirectory()) return false
    const active = lstatSync(join(dir, '.active'))
    const now = Date.now()
    const age = now - active.mtimeMs
    if (!active.isFile() || active.size !== 0 || age < -1000 || age >= 60_000) return false
    closeSync(openSync(join(dir, slot + '.' + now + '.' + kind + '.fairy'), 'wx', 0o600))
    return true
  } catch { return false } // Missing, duplicate or closed. Never recreate the inbox.
}

if (import.meta.main) {
  mark(process.argv.slice(2))
  // Supply no decision, approval, input, response text, or continuation request.
  process.stdout.write('{}\n')
}
