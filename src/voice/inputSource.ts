// A WebKitGTK track can migrate to a PulseAudio monitor and still report
// its original ID. Two different sources can even share that ID and group.
// Keep identifiers local to this recording. Never log or persist them.
export function watchInput(track: MediaStreamTrack, changed: () => void) {
  const media = navigator.mediaDevices
  const original = track.getSettings?.().deviceId
  if (!original || !media.enumerateDevices || !media.addEventListener) throw 'unsupported'

  let abort: (() => void) | undefined
  async function inspect() {
    if (track.getSettings().deviceId !== original) return false
    const entries = await media.enumerateDevices()
    return entries.filter(d => d.kind === 'audioinput' && d.deviceId === original).length === 1
  }

  function verify(releasing: boolean) {
    return new Promise<boolean>(resolve => {
      const timeout = 1000
      const deadline = performance.now() + timeout
      let confirmed = false
      let finished = false
      const timer = window.setTimeout(() => complete(confirmed), timeout)
      function complete(ok: boolean) {
        if (finished) return
        finished = true
        window.clearTimeout(timer)
        abort = undefined
        resolve(ok)
      }
      abort = () => complete(false)
      void inspect().then(ok => {
        if (finished) return
        confirmed = ok && performance.now() < deadline
        // A swap between identically named inputs may only surface as a
        // queued devicechange several hundred ms after the track stops.
        // On release, keep listening for the rest of the same deadline.
        if (!confirmed || !releasing) complete(confirmed)
      }, () => complete(false))
    })
  }

  // An output-only change and a coalesced input swap can look identical.
  media.addEventListener('devicechange', changed, { once: true })
  return {
    verify: () => verify(false),
    finish: () => verify(true),
    dispose() {
      media.removeEventListener('devicechange', changed)
      abort?.()
    },
  }
}
