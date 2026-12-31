import { useEffect, useState } from 'react'
import type { ChatTarget } from '../api'
import { preview, type Preview } from './api'

export interface MemoryUse {
  previewId?: string
  omitMemory?: boolean
  usedFacts?: string[]
}

export function Review({ target, prompt, cancel, confirm, nextStep }: {
  target: ChatTarget; prompt: string; cancel: () => void; confirm: (use: MemoryUse) => void; nextStep?:boolean
}) {
  const [result, set] = useState<Preview>()
  const [error, fail] = useState(false)
  // The parent resets this component for each session, input or binding.
  useEffect(() => {
    let active = true
    void preview(target, prompt).then(data => { if (active) set(data) })
      .catch(() => { if (active) fail(true) })
    return () => { active = false }
  }, [])
  return <section className="chat-notice memory-review" aria-label="核对本轮记忆">
    <div>
      {error ? <p role="alert">记忆预览不可用，请检查资料和目标后重试。</p>
        : !result ? <span>正在本机核对…</span> : <>
          <b>{!result.enabled ? '长期记忆已关闭' : result.facts.length ? '本轮参考以下已确认的事实' : '本轮没有匹配的事实'}</b>
          {result.facts.map(f => <p key={f.id}>{f.topic} · {f.text}</p>)}
          <p>本轮不用记忆时，也会略过最近问答。人设仍随消息发送。</p>
        </>}
    </div>
    <div className="chat-options">
      <button onClick={cancel}>取消</button>
      <button onClick={() => confirm({ omitMemory: true })}>{nextStep?'不用记忆，核对摘要':'本轮不用记忆并发送'}</button>
      <button disabled={!result} onClick={() => result && confirm({
        previewId: result.previewId, usedFacts: result.facts.map(f => f.text),
      })}>{nextStep?'确认记忆，核对摘要':'确认发送'}</button>
    </div>
  </section>
}
