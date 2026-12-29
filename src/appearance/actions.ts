export const actionNames = {
  idle: '待机',
  happy: '开心',
  tired: '疲惫',
  sleep: '打盹',
  listening: '聆听',
  thinking: '思考',
  talking: '说话',
  touched: '摸头',
  moving: '移动',
  dragging: '拖动',
  playing: '玩耍',
  low: '低额',
  empty: '额度用尽',
  done: '完成',
  restored: '额度恢复',
}

// Local screen direction within the unit disk. Positive y points down.
export interface Gaze { x: number; y: number }

export type Action = keyof typeof actionNames
export type Pose = Extract<Action, 'idle' | 'happy' | 'sleep' | 'listening' | 'tired'>

export function actionPose(action: string): Pose {
  if (action.startsWith('core:')) action = action.slice(5)
  if (['happy', 'touched', 'done', 'playing', 'dragging', 'restored'].includes(action)) return 'happy'
  if (action === 'listening' || action === 'talking') return 'listening'
  if (action === 'tired' || action === 'low') return 'tired'
  if (action === 'sleep' || action === 'empty') return 'sleep'
  return 'idle'
}
