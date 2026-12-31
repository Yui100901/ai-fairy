import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Profile } from '../../profiles/model'
import { readable, type Turn } from './useConversation'

import { Remember } from './memory/Remember'

interface Props {
  remember?: boolean
  pet: Profile
  turns: Turn[]
  boundaries: Set<string>
  active?: Turn
  disabled: boolean
  retry?: (turn: Turn) => void
  read?: (turn: Turn) => void
}

export function History({ remember, pet, turns, boundaries, active, disabled, retry, read }: Props) {
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const latest = active ?? turns.at(-1)
  const pending = !!active
  const callbacks = useRef({ read, retry })
  useLayoutEffect(() => { callbacks.current = { read, retry } })
  const canRetry = !!retry && !pending
  const canRead = !!read
  useLayoutEffect(() => {
    const element = list.current!
    if (follow.current) element.scrollTop = element.scrollHeight
  }, [latest, pending, boundaries])

  // Keep the completed element tree (including expanded replies and facts)
  // unchanged while only the active reply advances.
  const completed = useMemo(() => turns.map(turn =>
    <Fragment key={turn.id}>
      <p className="chat-question" dir="auto">{turn.portrait && '〔本轮照片〕'}{turn.prompt}</p>
      {remember && !turn.portrait && readable(turn, false) && !pending && <Remember pet={pet} prompt={turn.prompt} />}
      {readable(turn, false) && !!turn.usedFacts?.length && <details className="chat-facts">
        <summary>已采用 {turn.usedFacts.length} 条记忆</summary>
        {turn.usedFacts.map((text, i) => <p key={i}>{text}</p>)}
      </details>}
      {turn.reply && <Reply text={turn.reply}
        read={canRead && readable(turn, false) ? () => callbacks.current.read?.(turn) : undefined} />}
      {(turn.stopped || turn.error) && <p className={turn.stopped ? 'chat-progress' : 'chat-failure'}>
        {turn.stopped ? '已停止回复' : turn.error}
        {!turn.portrait && canRetry && turn === turns.at(-1) && !boundaries.has(turn.id) &&
          <button onClick={() => callbacks.current.retry?.(turn)}>重试</button>}
      </p>}
      {boundaries.has(turn.id) && <p className="chat-divider">新会话</p>}
    </Fragment>
  ), [turns, pet, remember, boundaries, pending, canRetry, canRead])

  return (
    <div ref={list} className="chat-history" role="log" aria-label={pet.name + '的聊天记录'}
      onScroll={({ currentTarget: box }) => {
        follow.current = box.scrollHeight - box.clientHeight - box.scrollTop < 36
      }}>
      {!latest && (
        <div className="chat-empty">
          <strong>{disabled ? '想和' + pet.name + '试聊？' : '和' + pet.name + '打个招呼吧'}</strong>
          <span>{disabled ? '点「离线演示」体验对话。' : '本地对话和草稿只保留到退出应用。'}</span>
        </div>
      )}
      {completed}
      {active && <Fragment key={active.id}>
        <p className="chat-question" dir="auto">{active.portrait && '〔本轮照片〕'}{active.prompt}</p>
        {active.reply && <Reply text={active.reply} />}
        <p className="chat-progress">{active.reply ? '正在回复…' : '正在思考…'}</p>
      </Fragment>}
    </div>
  )
}

function Reply({ text, read }: { text: string; read?: () => void }) {
  const [expanded, setExpanded] = useState(false)
  const [copied, setCopied] = useState<{ length: number; ok: boolean }>()
  const long = text.length > 260 || text.split('\n', 9).length > 8
  const collapsed = long && !expanded

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied({ length: text.length, ok: true })
    } catch {
      setExpanded(true)
      setCopied({ length: text.length, ok: false })
    }
  }
  return (
    <div className="chat-reply">
      <p className={collapsed ? 'chat-collapsed' : undefined} dir="auto">{text}</p>
      <div>
        {long && <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起' : '展开全文'}
        </button>}
        <button onClick={() => void copy()}>复制</button>
        {read && <button onClick={read}>朗读</button>}
        {copied?.length === text.length && <span role="status">
          {copied.ok ? '已复制' : '无法复制，请手动选择文字。'}
        </span>}
      </div>
    </div>
  )
}
