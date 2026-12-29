// Optional Cordis plugin for the user's sdk-preset profile. No dependencies,
// file reads, stdout, timers, HTTP client, credentials, or model calls.
export const name = 'ai-fairy-balance'

function project(result) {
  if (result === null) return { status: 'signedOut' }
  if (result?.status !== 'ready') return { status: 'failed' }
  const wallets = []
  for (const [kind, list] of [['recharge', result.value], ['bonus', result.bonusWallets]]) {
    if (!Array.isArray(list) || list.length > 16) return { status: 'failed' }
    const seen = new Map()
    for (const { currency, balance } of list) {
      if (!['CNY', 'USD'].includes(currency) || typeof balance !== 'string' ||
          balance.length > 48 || !/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(balance) ||
          !Number.isFinite(Number(balance))) return { status: 'failed' }
      // The account service supplies no wallet identity. Conflicting rows
      // cannot be combined or assigned to separate wallets reliably.
      if (seen.has(currency)) {
        if (seen.get(currency) !== balance) return { status: 'failed' }
        continue
      }
      seen.set(currency, balance)
      wallets.push({ kind, currency, balance })
    }
  }
  return wallets.length ? { status: 'ready', wallets, observedAt: Date.now() } : { status: 'unsupported' }
}

export function apply(ctx) {
  let consumed = false
  ctx.provide('aiFairyBalance', {
    async read(provider) {
      if (consumed || provider !== 'deepseek-account' ||
          process.env.AI_FAIRY_DSH_BALANCE !== provider) return { status: 'unsupported' }
      consumed = true
      try {
        const account = ctx.get('deepseekAccount')
        const providers = ctx.get('llm')?.listProviders()
        if (!account || !Array.isArray(providers) ||
            providers.filter(p => p.id === provider).length !== 1) return { status: 'unsupported' }
        if ((await account.getState()).status !== 'credential-stored') return { status: 'signedOut' }
        const result = await account.getBalance({
          version: process.env.AI_FAIRY_DSH_CLIENT_VERSION,
          locale: 'zh-CN', timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
        })
        return project(result)
      } catch {
        return { status: 'failed' }
      }
    },
  })
}
