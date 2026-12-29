import source from './builtinActions.json' with { type: 'json' }

// A five-pose renderer only needs the fallback for each supported body.
// Names and aliases come from the bundled v1 protocol, including old saves.
const poses = {
  idle: 'idle', happy: 'happy', tired: 'tired', sleep: 'sleep', listening: 'listening',
  thinking: 'idle', talking: 'listening', touched: 'happy', moving: 'idle', dragging: 'happy',
  playing: 'happy', low: 'tired', empty: 'sleep', done: 'happy', restored: 'happy',
} as const

export type Action = keyof typeof poses
export type Pose = typeof poses[Action]
export const actionNames = Object.freeze(Object.fromEntries(
  source.atoms.filter(a => a.id.startsWith('core:')).map(a => [a.id.slice(5), a.name]),
)) as Readonly<Record<Action, string>>

// Local screen direction within the unit disk. Positive y points down.
export interface Gaze { x: number; y: number }

export function actionPose(action: string): Pose {
  const key = action.startsWith('core:') ? action.slice(5) : action
  return Object.hasOwn(poses, key) ? poses[key as Action] : 'idle'
}
