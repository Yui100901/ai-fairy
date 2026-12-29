// One immutable namespace per webview, selected by the native bootstrap
// before React mounts. The house keeps its existing channel names.
let owner: string | undefined

export function bindSoloChannels(verifiedKey: string) {
  if (!/^[a-f0-9]{64}$/u.test(verifiedKey) || (owner !== undefined && owner !== verifiedKey)) {
    throw new Error('独立精灵的通信标识无效或已变更')
  }
  owner = verifiedKey
}

export function openChannel(name: string) {
  owner ??= ''
  return new window.BroadcastChannel(owner ? 'solo:' + owner + ':' + name : name)
}
