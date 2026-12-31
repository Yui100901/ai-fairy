import { createRoot } from 'react-dom/client'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { Companion } from './Companion'
import { action, info } from './host'
import { Cleanup, cleanupReview } from './Cleanup'
import { Settings } from './Settings'
import '../style.css'
import './solo.css'

const root = createRoot(document.getElementById('root')!)
const label = getCurrentWindow().label
let serial = 0

function fail() {
  document.documentElement.classList.remove('floating')
  root.render(<main className="solo-failure">
    <p role="alert">无法读取本只精灵，请重新打开程序。</p>
    <button onClick={() => void action('quit')}>退出</button>
  </main>)
}

async function refresh() {
  const turn = ++serial
  try {
    const state = await info()
    if (turn !== serial) return
    const floating = label === 'solo-view'
    if (!floating && label !== 'solo-settings') throw new Error()
    document.documentElement.classList.toggle('floating', floating)
    root.render(floating ? <Companion state={state} /> : <Settings state={state} />)
  } catch { if (turn === serial) fail() }
}

async function start() {
  if (label === 'solo-settings') {
    const review = await cleanupReview()
    if (review) {
      root.render(<Cleanup review={review} />)
      return
    }
  }
  // Subscribe before reading. A settings change can arrive during window setup.
  const stop = await listen('solo-changed', refresh)
  window.addEventListener('pagehide', () => { serial++; stop(); root.unmount() }, { once: true })
  await refresh()
}
void start().catch(fail)
