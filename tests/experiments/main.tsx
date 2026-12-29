// Development-only entry. No desktop bridge, credentials or production store.
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { Fairy } from '../../src/appearance/Fairy'
import { Care } from './Care'
import { Friends } from './Friends'
import { Suggestions } from './Suggestions'
import './lab.css'

const studies = [
  { id: 'suggestions', number: 102, title: '记忆建议', component: Suggestions },
  { id: 'care', number: 103, title: '主动关心', component: Care },
  { id: 'friends', number: 104, title: '多宠互动', component: Friends },
] as const

function selected() {
  return studies.find(item => location.hash === '#' + item.id) ?? studies[0]
}

function Experiments() {
  const [page, setPage] = useState(selected)
  const [run, setRun] = useState(0)
  useEffect(() => {
    const changed = () => setPage(selected())
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [])
  const Study = page.component
  return <main>
    <header>
      <div><strong>AI FAIRY</strong><h1>精灵实验室</h1></div>
      <div className="companions" aria-hidden="true">
        <Fairy target="experiment" appearance="codex" size={82} pose="happy" />
        <Fairy target="experiment" appearance="antigravity" size={72} pose="idle" />
      </div>
    </header>
    <nav aria-label="选择实验">
      {studies.map(({ id, title, number }) => <a key={id} href={'#' + id}
        aria-current={id === page.id ? 'page' : undefined}><small>#{number}</small>{title}</a>)}
    </nav>
    <div className="scope">
      <span>仅使用模拟数据，切换实验会重置当前进度。</span>
      <button type="button" onClick={() => setRun(n => n + 1)}>重新开始</button>
    </div>
    <Study key={page.id + '-' + run} />
    <footer>本机评估原型 · 不访问正式档案、不调用真实模型</footer>
  </main>
}

createRoot(document.getElementById('root')!).render(<Experiments />)
