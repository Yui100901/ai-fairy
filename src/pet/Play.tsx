import type { FairyProps } from './drawFairy'

export type Activity = 'idle' | 'head' | 'ball' | 'snack' | 'sleep' | 'drag' | 'land'
  | 'body' | 'chat' | 'record'

type Feedback = { pose: FairyProps['pose']; action: string; message: string; ms?: number }
export const feedback: Record<Activity, Feedback> = {
  idle: { pose: 'idle', action: 'idle', message: '' },
  head: { pose: 'happy', action: 'touched', message: '再摸一下！', ms: 1800 },
  ball: { pose: 'happy', action: 'playing', message: '看我接球！', ms: 2700 },
  snack: { pose: 'happy', action: 'playing', message: '真好吃！', ms: 2200 },
  sleep: { pose: 'sleep', action: 'sleep', message: '呼噜呼噜…' },
  drag: { pose: 'happy', action: 'dragging', message: '飞起来啦！' },
  land: { pose: 'happy', action: 'happy', message: '安全着陆！', ms: 900 },
  body: { pose: 'idle', action: 'idle', message: '双击身体可聊天', ms: 1800 },
  chat: { pose: 'idle', action: 'idle', message: '已在小屋打开对话', ms: 2200 },
  record: { pose: 'listening', action: 'listening', message: '聆听中…' },
}

export function PlayMenu({ current, play, close }: {
  current: Activity
  play: (action: Activity) => void
  close: () => void
}) {
  const sleeping = current === 'sleep'
  return (
    <div className="fairy-play-backdrop" onClick={event => {
      if (event.target === event.currentTarget) close()
    }}>
      <div className="fairy-play-options" role="group" aria-label="玩一会儿">
        <button type="button" onClick={() => play('ball')}>抛球</button>
        <button type="button" onClick={() => play('snack')}>吃零食</button>
        <button type="button" onClick={() => play(sleeping ? 'idle' : 'sleep')}>
          {sleeping ? '叫醒' : '打个盹'}
        </button>
        <button type="button" onClick={() => play('idle')}>取消动作</button>
      </div>
    </div>
  )
}
