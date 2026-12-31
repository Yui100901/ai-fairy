import { actionNames, type Action } from '../../appearance/actions'
import type { Pose, VisionFrame } from './client'

const viewNames = { flat: '角色帧', front: '正面', back: '背面', left: '左侧', right: '右侧' }
const prefix = ['data:image/png', ';base64,'].join('')

export function pngUrl(image: string) {
  return prefix + image
}

export function describe({ action, frame, view }: Pose) {
  const label = Object.hasOwn(actionNames, action) ? actionNames[action as Action] : action
  return view === 'flat' ? label + ' · 第 ' + (frame + 1) + ' 帧'
    : viewNames[view] + ' · ' + label + ' · ' + frame + ' 毫秒'
}

export function poseOf({ action, frame, view }: Pose): Pose {
  return { action, frame, view }
}

export function samePose(first: Pose, second: Pose) {
  return first.action === second.action && first.frame === second.frame && first.view === second.view
}

export async function sample(frame: VisionFrame) {
  const original = await frame.capture()
  if (!original.width || !original.height) throw new Error()
  // Preserve the full frame. Both axes are independently normalized so no
  // cropping, transparent border inference or inverse projection is needed.
  const cell = document.createElement('canvas')
  cell.width = cell.height = 256
  const ctx = cell.getContext('2d')
  if (!ctx) throw new Error()
  ctx.drawImage(original, 0, 0, 256, 256)
  const png = cell.toDataURL('image/png').split(',')[1]
  if (!png) throw new Error()
  return { pose: poseOf(frame), png }
}

const errors = {
  restricted: '原件未授权或服务不支持图片输入。',
  stale: '原件、服务或图片确认已变化，请重新预览。',
  invalid: '图片无效，请检查角色是否可见、所选画面是否重复。',
  protocol: '未收到有效标注，已忽略服务返回的内容。',
  busy: '已有一轮标注进行中，请稍后再试。',
  credential: '模型服务凭据不可用，请检查对话设置。',
  timeout: '标注超时，已停止接收本次结果。',
  cancelled: '标注已取消。',
  rateLimited: '服务暂时限制请求，请稍后重试。',
  contextLength: '内容超过模型限制，请减少所选画面。',
  modelUnavailable: '模型不可用，请检查对话设置。',
  network: '无法连接图片服务，请检查网络或本地服务状态。',
} as const

export function failure(error: unknown) {
  return typeof error === 'string' && Object.hasOwn(errors, error)
    ? errors[error as keyof typeof errors] : '标注失败，请检查图片与模型设置。'
}
