// WebKitGTK can leave a live, unmuted track on a PulseAudio output monitor
// when the original microphone disappears. Its settings can retain the old ID.
// Compare only within this recording. No device details leave the WebView.
export function watchInput(track: MediaStreamTrack, lost: () => void) {
  const media = navigator.mediaDevices
  const original = track.getSettings?.().deviceId
  if (!original || !media.enumerateDevices || !media.addEventListener) throw 'unsupported'

  let active = true
  let pending: Promise<boolean> | undefined
  let dirty = false
  let failed = false
  let abort: (() => void) | undefined

  // One in-flight enumeration, including the release check. If another
  // change arrives, repeat within the same deadline before accepting it.
  function verify(): Promise<boolean> {
    if (failed) return Promise.resolve(false)
    if (pending) {
      dirty = true
      return pending
    }
    pending = new Promise<boolean>(resolve => {
      const timeout = 1000
      const deadline = performance.now() + timeout
      let finished = false
      function complete(ok: boolean) {
        if (finished) return
        if (performance.now() >= deadline) ok = false
        if (ok && dirty) {
          void inspect().then(complete, () => complete(false))
          return
        }
        finished = true
        failed = !ok
        window.clearTimeout(timer)
        abort = undefined
        pending = undefined
        resolve(ok)
      }
      abort = () => complete(false)
      const timer = window.setTimeout(abort, timeout)
      async function inspect() {
        dirty = false
        if (track.getSettings().deviceId !== original) return false
        const entries = await media.enumerateDevices()
        // WebKitGTK may assign the same ID to two different PulseAudio
        // sources with identical descriptions. Neither is safe to assume.
        return entries.filter(d => d.kind === 'audioinput' && d.deviceId === original).length === 1
      }
      void inspect().then(complete, () => complete(false))
    })
    return pending
  }

  function changed() {
    if (pending) {
      dirty = true
      return
    }
    void verify().then(ok => { if (active && !ok) lost() })
  }
  function detach() {
    if (!active) return
    active = false
    media.removeEventListener('devicechange', changed)
  }
  media.addEventListener('devicechange', changed)
  return {
    verify,
    finish() { detach(); return verify() },
    dispose() { detach(); abort?.() },
  }
}
