import { useState } from 'react'
import './displayOptions.css'

// A retry invalidates only this preview. It never changes the saved display mode.
export function useModelRetry(generation?: string | number) {
  const [reason, onModelFailure] = useState('')
  const [attempt, retry] = useState(0)
  const revision = attempt ? JSON.stringify([generation, attempt]) : generation
  return {
    display: { revision, onModelFailure },
    prompt: reason && <div role="status" className="model-retry">
      <span>{reason}</span>
      <button type="button" onClick={() => retry(n => n + 1)}>重试三维显示</button>
    </div>,
  }
}
