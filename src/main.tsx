import { QuotaStrip } from './panels/quota/QuotaStrip'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { FloatingPet, Workbench } from './App'
import { desktop } from './desktop'
import { isPetId, petFromSearch, type Pet } from './preview/model'
import './style.css'

const root = createRoot(document.getElementById('root')!)
function render(pet?: Pet) {
  if (pet) document.documentElement.classList.add('floating')
  root.render(<StrictMode>
    {pet ? <FloatingPet pet={pet} host={desktop} /> : <Workbench host={desktop} />}
  </StrictMode>)
}

// Desktop routing uses the native window registry. A stale or invalid URL
// must never fall through to the workbench or select a different instance.
if (!desktop) render(petFromSearch(location.search))
else if (getCurrentWindow().label === 'main') render()
else if (getCurrentWindow().label.startsWith('quota-fairy-view-')) {
  document.documentElement.classList.add('floating')
  const params = new URLSearchParams(location.search)
  const id = params.get('quota')
  const revision = Number(params.get('revision'))
  if (isPetId(id) && params.has('revision') && Number.isSafeInteger(revision) && revision >= 0)
    root.render(<QuotaStrip id={id} revision={revision} />)
}
else {
  document.documentElement.classList.add('floating')
  const requested = new URLSearchParams(location.search).getAll('pet')
  void desktop.profiles!.visual().then(visual => {
    if (!isPetId(visual.id) || requested.length !== 1 || requested[0] !== visual.id) throw new Error()
    render({ id: visual.id, name: visual.name, appearance: visual.appearance, app: visual.app })
  }).catch(() => root.render(<p role="alert">窗口已失效，请回小屋重新召唤。</p>))
}
