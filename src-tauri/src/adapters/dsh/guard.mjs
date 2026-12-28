// Cordis plugin for this disposable SDK process. Never inspect user settings,
// plugin options, prompts or authentication material.
export const name = 'ai-fairy-guard'

async function isolated(ctx) {
  const presets = ctx.get('agentPresets')
  const active = await presets.resolve()
  if (active.id !== 'chat' || active.broken !== undefined) return {}
  const inventory = await presets.compositionInventory()
  const rows = inventory.find(p => p.id === 'chat' && p.isDefault && p.broken === undefined)?.rows
  const expected = ['@deepseek-ai/dsh-persona', '@deepseek-ai/dsh-tool-registry-native']
  if (rows?.length !== expected.length ||
      !rows.every((row, i) => row.enabled === true && row.moduleName === expected[i])) return {}
  const scope = await presets.acquireScope('chat')
  try {
    const entries = ctx.get('tools').getAll(scope.key)
    if (!Array.isArray(entries)) return {}
    return {
      chatPreset: true,
      toolsDisabled: entries.length === 0 && !ctx.get('mcpManager'),
      webDisabled: !entries.some(t => ['web_search', 'web_fetch'].includes(t.name)),
    }
  } finally {
    await scope[Symbol.asyncDispose]()
  }
}

// Called after Loader settlement. The SDK does not expose a getBalance RPC.
// Both the opt-in plugin and a dedicated query process are required.
export async function assess(ctx, requestBalance) {
  const account = ctx.get('deepseekAccount')
  const plugin = ctx.get('aiFairyBalance')
  const balancePlugin = typeof plugin?.read === 'function'
  const providers = ctx.get('llm')?.listProviders()
  const accountProvider = !!account && Array.isArray(providers) &&
    providers.filter(p => p.id === 'deepseek-account').length === 1
  const policy = await isolated(ctx).catch(() => ({}))
  const capabilities = {
    chatPreset: policy.chatPreset === true, toolsDisabled: policy.toolsDisabled === true,
    webDisabled: policy.webDisabled === true, accountProvider, balancePlugin,
  }
  const login = accountProvider ? (await account.getState()).status : 'unknown'
  const result = { version: 1, capabilities, login: login === 'credential-stored' ||
    login === 'signed-out' ? login : 'unknown' }
  if (requestBalance && balancePlugin && accountProvider && result.login === 'credential-stored') {
    result.balance = await plugin.read('deepseek-account')
  }
  return result
}

export function apply(ctx) {
  let closed = false
  const requestBalance = process.env.AI_FAIRY_DSH_BALANCE === 'deepseek-account'
  // Loader settlement cannot be awaited by a plugin while it is mounting.
  const timer = setImmediate(async () => {
    let params
    try {
      await ctx.get('loader').await()
      if (closed || !ctx.get('sdkSessionActivation')?.ready) return
      params = await assess(ctx, requestBalance)
    } catch {
      params = { version: 1, failed: true }
    }
    if (!closed) process.stdout.write(JSON.stringify({
      jsonrpc: '2.0', method: 'ai-fairy.capabilities', params,
    }) + '\n')
  })
  return () => { closed = true; clearImmediate(timer) }
}
