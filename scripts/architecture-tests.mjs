import test from 'node:test'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { audit } from './check-architecture.mjs'

const host = `
#[tauri::command]
pub(crate) async fn report_event(window: WebviewWindow, hub: State<'_, Service>, event_id: u32) -> Result<Plan, String> {}
let commands = tauri::generate_handler![events::report_event,];
`
const contract = {
  report_event: { client: 'src/events/client.ts', input: ['eventId'], caller: 'main', output: 'Plan', bounds: '1', cancel: 'expiry' },
}
const call = "import {invoke as send} from '@tauri-apps/api/core'; send('report_event', { eventId })"
const inspect = (code, file = 'src/events/client.ts', rust = host, rules = contract) =>
  audit(new Map([[file, code], ['src-tauri/src/main.rs', rust]]), {}, rules).errors.join('\n')

test('accepts a registered command, UI effects, type-only edges and test algorithms', () => {
  assert.equal(inspect(call), '')
  for (const [file, code] of [
    ['src/pet/Glitter.tsx', 'export const flicker = () => Math.random()'],
    ['src/pet/Card.tsx', 'import type { Plan } from "../psychology/engine/types"'],
    ['src/psychology/engine/types.ts', 'export interface Plan { id: string }'],
    ['src/psychology/engine/plan.test.ts', 'const decide = () => Math.random()'],
    ['src/calendar/generated.d.ts', 'declare const commit: () => void'],
  ]) assert.equal(inspect(code, file, '', {}), '')
})

test('rejects undeclared clients, drift on either side, dynamic commands and missing native handlers', () => {
  assert.match(inspect(call, 'src/pet/Popup.tsx'), /未登记/)
  assert.match(inspect(call.replace('eventId', 'other')), /字段/)
  assert.match(inspect(call, undefined, host.replace('event_id', 'other')), /字段/)
  assert.match(inspect(call, undefined, host.split('let commands')[0]), /未注册/)
  assert.match(inspect(call.replace("'report_event'", 'external')), /静态命令/)
  assert.match(inspect(call.replace('{ eventId }', '{ ...other }')), /未登记/)
  assert.match(inspect(call + ';send("report_event", {eventId})'), /未登记/)
  assert.match(inspect("import * as api from '@tauri-apps/api/core'; api.invoke('commit_mind_state',{state})"), /写回正式状态/)
  assert.match(inspect(call.replace('send(', 'const copy = send; copy(')), /转交/)
})

test('enforces an explicit IPC contract even when the call was in the frozen inventory', () => {
  const file = 'src/events/client.ts'
  const frozen = { 'host report_event': 1, [file + ' ipc report_event(eventId)']: 1 }
  const check = (spec, code = call, rust = host) =>
    audit(new Map([[file, code], ['src-tauri/src/main.rs', rust]]), frozen, spec).errors.join('\n')
  assert.equal(check({}), '')
  assert.equal(check(contract), '')
  assert.match(check({ report_event: { ...contract.report_event, client: 'src/other.ts' } }), /没有对应的调用/)
  assert.match(check({ report_event: { ...contract.report_event, cancel: '' } }), /未登记/)
  assert.match(check({ report_event: { ...contract.report_event, input: ['changed'] } }), /字段/)
  assert.match(check(contract, call, host.replace('event_id', 'other')), /字段/)
  assert.match(check(contract, call + ';send("report_event", {eventId})'), /未登记/)
  assert.match(check(contract, ''), /没有对应的调用/)
})

test('the frozen three-field export stays with Wardrobe, never a second Studio call or another file', () => {
  const legacy = 'src/wardrobe/Wardrobe.tsx'
  const client = 'src/studio/api.ts'
  const signature = ' ipc export_pack(libraryId,modules,packId)'
  const frozen = { [legacy + signature]: 1, [client + signature]: 1 }
  const input = ['packId', 'libraryId', 'modules', 'schemaVersion', 'partReview']
  const spec = { export_pack: { ...contract.report_event, client, input } }
  const rust = host.replaceAll('report_event', 'export_pack').replace('event_id: u32',
    'pack_id: String, library_id: String, modules: Modules, schema_version: Option<u8>, part_review: Option<Approval>')
  const old = "send('export_pack', { packId, libraryId, modules })"
  const current = "send('export_pack', { packId, libraryId, modules, schemaVersion, partReview })"
  const source = code => "import {invoke as send} from '@tauri-apps/api/core'; " + code
  const check = (file, previous, active = current) => audit(new Map([
    [file, source(previous)], [client, source(active)], ['src-tauri/src/main.rs', rust],
  ]), frozen, spec).errors.join('\n')
  assert.equal(check(legacy, old), '')
  assert.match(check(legacy, old + ';' + old), /未登记/)
  assert.match(check(legacy, current), /字段/)
  assert.match(check('src/other.ts', old), /未登记/)
  assert.match(check(legacy, old, current + ';' + old), /未登记/)
})

test('reads fields after a Rust State holding Mutex<()> without admitting extra fields', () => {
  const guarded = host.replace('Service', 'Mutex<()>')
  assert.equal(inspect(call, undefined, guarded), '')
  assert.match(inspect(call, undefined, guarded.replace('event_id', 'other')), /字段/)
  assert.match(inspect(call, undefined, guarded.replace('event_id:', 'extra: bool, event_id:')), /字段/)
})

test('rejects production decisions, cross-layer imports and window-owned business data', () => {
  for (const [path, source, why] of [
    ['src/psychology/engine/roll.ts', 'export const choose = t => t.chance > .5', /心理计算/],
    ['src/psychology/Trial.tsx', 'const chooseIntent = () => 3', /心理计算/],
    ['src/pet/Panel.tsx', 'export { roll } from "../psychology/engine/roll"', /心理决策/],
    ['src/reminders/card.ts', 'import("../work/internal/run")', /禁止跨层/],
    ['src/reminders/input.ts', 'localStorage.setItem("delivered", "yes")', /共享存储/],
    ['src/calendar/view.ts', 'window.setInterval(poll, 1000)', /轮询/],
    ['src/metrics/panel.ts', 'new BroadcastChannel("shared")', /广播/],
    ['src/pet/editor.ts', 'import "../../tests/fake"', /测试替身/],
  ]) assert.match(inspect(source, path, '', {}), why)
})

test('requires a contract when exposing a new native command even without a TS caller', () => {
  assert.match(inspect('', undefined, host, {}), /缺少契约/)
  assert.match(inspect('', undefined, host.replaceAll('report_event', 'commit_mind_state'), {}), /正式状态/)
})

test('allows only the pinned one-time deletion after calendar import', () => {
  const path = 'src/calendar/migration.ts'
  const code = readFileSync(path, 'utf8')
  assert.equal(inspect(code, path, '', {}), '')
  assert.match(inspect(code.replace('imported !== true', 'false'), path, '', {}), /共享存储/)
  assert.match(inspect(code, 'src/calendar/other.ts', '', {}), /共享存储/)
})

test('requires an explicit raw frame, Uint8Array and a native Request for binary uploads', () => {
  const rust = host.replace("hub: State<'_, Service>, event_id: u32", "request: Request<'_>")
  const binary = call.replace('{ eventId }', 'new Uint8Array(packet)')
  const rule = { report_event: { ...contract.report_event, input: [], transport: 'binary', frame: 'fixture v1' } }
  assert.equal(inspect(binary, undefined, rust, rule), '')
  assert.match(inspect(binary, undefined, host, rule), /未登记/)
  assert.match(inspect(binary, undefined, rust, contract), /未登记/)
  assert.match(inspect(binary, undefined, rust, { report_event: { ...rule.report_event, frame: '' } }), /未登记/)
  for (const expr of ['packet', '{}', "{ '@binary': packet }", 'new Uint8Array(packet), options', 'new DataView(packet)'])
    assert.match(inspect(binary.replace('new Uint8Array(packet)', expr), undefined, rust, rule), /未登记/)
})
