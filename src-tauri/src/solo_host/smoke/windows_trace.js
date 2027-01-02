// This page is a single temporary synthetic WebView. Coordinates are compared in the temporary directory only.
(() => {
  const facts = { points: [], down: 0, untrusted: false, landed: false, click: 0 }
  window.qaInputObserved = facts
  for (const name of ['pointerdown', 'pointerup', 'click']) {
    window.addEventListener(name, e => {
      if (e.button !== 0) return
      if (!e.isTrusted) facts.untrusted = true
      if (name === 'pointerdown') facts.down++
      if (name === 'click') facts.click++
      if (facts.points.length < 4) {
        facts.points.push([e.screenX * devicePixelRatio, e.screenY * devicePixelRatio])
      }
    }, { capture: true, passive: true })
  }
  const observer = new MutationObserver(() => {
    if (document.body.textContent.includes('安全着陆！')) {
      facts.landed = true
      observer.disconnect()
    }
  })
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  const recorder = window.fairyDragTrace
  window.qaInputFinish = () => {
    if (window.fairyDragTrace !== recorder) return 'changed'
    try { return recorder.finish() } catch { return 'stopped' }
  }
  recorder.start('RUN_NUMBER').then(() => { window.qaInputReady = devicePixelRatio })
})()
