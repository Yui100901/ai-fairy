import { actionNames, actionPose, type Pose } from '../appearance/actions'
import registry from './shortcuts.json'

// Keys in existing profiles, class names and the native transport stay stable.
// Labels, the default selection, durations and the automatic pool come from
// the same bundled controller records as the rehearsal directory.
export type Shortcut = 'ball' | 'snack' | 'sleep' | 'head' | 'spin' | 'jump' | 'heart' | 'bubble' | 'star'
type Feedback = { pose: Pose; action: string; message: string; ms?: number; toy?: boolean }

const keys = new Set<string>()
export const shortcutCatalog = registry.map(item => {
  const key = item.id.slice('shortcut:'.length)
  const action = item.action.slice('core:'.length)
  const pose = actionPose(action)
  if (!/^shortcut:[a-z][a-z0-9_-]{0,31}$/.test(item.id) || keys.has(key) || item.slots !== 1 ||
    !item.action.startsWith('core:') || !Object.hasOwn(actionNames, action) || pose !== item.pose ||
    !item.name.trim() || (item.toy && !(item.durationMs && item.durationMs > 0))) {
    throw new Error('无效的内置快捷动作 ' + item.id)
  }
  keys.add(key)
  const feedback: Feedback = { pose, action, message: item.message }
  if (item.durationMs) feedback.ms = item.durationMs
  if (item.toy) feedback.toy = true
  return { id: item.id, key: key as Shortcut, name: item.name, slots: item.slots, default: !!item.default, feedback }
})

export function isShortcut(id: string): id is Shortcut { return keys.has(id) }
export const shortcutIds = shortcutCatalog.map(row => row.key)
export const defaultShortcuts = shortcutCatalog.filter(row => row.default).map(row => row.key)
export const maxShortcuts = 4
export const toys = shortcutCatalog.filter(row => row.feedback.toy).map(row => row.key)
export const shortcutFeedback = Object.fromEntries(shortcutCatalog.map(row => [row.key, row.feedback])) as Record<Shortcut, Feedback>
export const actionName = (id: Shortcut) => shortcutCatalog.find(row => row.key === id)!.name
