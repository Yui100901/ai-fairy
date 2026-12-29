import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from './index.mjs'
import { assess } from '../../../src-tauri/src/adapters/runtimes/dsh/guard.mjs'

const ready = {
  status: 'ready',
  value: [{ currency: 'CNY', balance: '4.80', other: 'private' }],
  bonusWallets: [{ currency: 'CNY', balance: '0E-16' }, { currency: 'USD', balance: '.25' }],
  unexpected: 'private',
}

function fixture({ mounted = true, provider = 'deepseek-account', tools = [],
  login = 'credential-stored', answer = ready } = {}) {
  const calls = []
  let releases = 0
  const services = {
    deepseekAccount: {
      getState: async () => ({ status: login, links: 'private' }),
      async getBalance(args) { calls.push(args); return answer },
    },
    llm: { listProviders: () => [{ id: provider }] },
    agentPresets: {
      resolve: async () => ({ id: 'chat' }),
      compositionInventory: async () => [{
        id: 'chat', isDefault: true,
        rows: ['persona', 'tool-registry-native'].map(id => ({
          enabled: true, moduleName: '@deepseek-ai/dsh-' + id,
        })),
      }],
      acquireScope: async () => ({ key: 'chat-only', [Symbol.asyncDispose]: () => { releases++ } }),
    },
    tools: { getAll(scope) { assert.equal(scope, 'chat-only'); return tools } },
  }
  const ctx = { provide(key, value) { services[key] = value }, get: key => services[key] }
  if (mounted) apply(ctx)
  return { services, calls, run: flag => assess(ctx, flag), releases: () => releases }
}

function authorize(t) {
  for (const [key, value] of Object.entries({
    AI_FAIRY_DSH_BALANCE: 'deepseek-account', AI_FAIRY_DSH_CLIENT_VERSION: '0.4.0-rc.1',
  })) {
    const before = process.env[key]
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before })
    process.env[key] = value
  }
}

test('diagnostic, missing plugin, API key provider and signed-out checks do not read balance', async t => {
  authorize(t)
  for (const options of [{}, { mounted: false }, { provider: 'deepseek-official' }, { login: 'signed-out' }]) {
    const fake = fixture(options)
    const result = await fake.run(Object.keys(options).length > 0)
    assert.equal(result.balance, undefined)
    assert.equal(fake.calls.length, 0)
    assert.equal(fake.releases(), 1)
    assert.equal(result.capabilities.balancePlugin, options.mounted !== false)
  }
  delete process.env.AI_FAIRY_DSH_BALANCE
  const disabled = fixture()
  assert.equal((await disabled.run(true)).balance.status, 'unsupported')
  assert.equal(disabled.calls.length, 0)
})

test('only one explicit refresh can query the active account, preserving wallet decimals', async t => {
  authorize(t)
  const fake = fixture()
  const result = await fake.run(true)
  assert.equal(result.balance.status, 'ready')
  assert.ok(Number.isSafeInteger(result.balance.observedAt))
  assert.deepEqual(result.balance.wallets, [
    { kind: 'recharge', currency: 'CNY', balance: '4.80' },
    { kind: 'bonus', currency: 'CNY', balance: '0E-16' },
    { kind: 'bonus', currency: 'USD', balance: '.25' },
  ])
  assert.equal(JSON.stringify(result).includes('private'), false)
  assert.equal((await fake.run(true)).balance.status, 'unsupported')
  assert.equal(fake.calls.length, 1)
  assert.deepEqual(Object.keys(fake.calls[0]).sort(), ['locale', 'timezoneOffsetSeconds', 'version'])
})

test('balance failures never fabricate zero and do not mutate independent chat evidence', async t => {
  authorize(t)
  for (const [answer, outcome] of [
    [null, 'signedOut'], [{ status: 'failed' }, 'failed'],
    [{ ...ready, value: [{ currency: 'USD', balance: 'Infinity' }] }, 'failed'],
    [{ ...ready, value: [...ready.value, { currency: 'CNY', balance: '9' }] }, 'failed'],
  ]) {
    const fake = fixture({ answer })
    const result = await fake.run(true)
    assert.deepEqual(result.balance, { status: outcome })
    assert.equal(result.capabilities.toolsDisabled, true)
  }
})

test('scoped runtime evidence rejects extra plugins, live web tools and an unverified scope', async () => {
  const web = fixture({ tools: [{ name: 'web_fetch' }] })
  const live = await web.run(false)
  assert.equal(live.capabilities.toolsDisabled, false)
  assert.equal(live.capabilities.webDisabled, false)
  const unknown = fixture()
  unknown.services.agentPresets.compositionInventory = async () => []
  assert.equal((await unknown.run(false)).capabilities.chatPreset, false)
  const broken = fixture()
  broken.services.tools.getAll = () => { throw new Error('private') }
  const report = await broken.run(false)
  assert.equal(broken.releases(), 1)
  assert.equal(report.capabilities.toolsDisabled, false)
  assert.equal(JSON.stringify(report).includes('private'), false)
})
