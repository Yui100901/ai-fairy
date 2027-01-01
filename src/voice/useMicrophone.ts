import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { ChatRequest } from '../panels/chat/api'
import type { PetId } from '../preview/model'
import { limitSeconds, type Transcript, type Uncertainty, type VoiceApi } from './api'

const errors = {
  capture: '录音数据不完整，已停止录音，请重试。',
  declined: '本次麦克风使用已拒绝。再次按下可以重新选择。',
  denied: '麦克风权限被拒绝，请检查系统设置。',
  lost: '麦克风不可用或已断开。',
  deviceChanged: '音频设备发生变化，本次录音已取消，请重新录制。',
  empty: '没有听清，请再试一次。',
  notInstalled: '请先在精灵小屋安装离线语音组件。',
  invalid: '音频或语音组件无效，请检查组件。',
  busy: '麦克风正忙，请稍后再试。',
  unsupported: '此环境暂不支持本地录音。',
  cancelled: '录音已取消。',
  stale: '对话目标已变化，录音已取消。',
  timeout: '等待语音服务超时，请重试。',
  failed: '无法完成本地转写，请重试。',
}

export interface Destination {
  label: string
  address?: boolean
  request: ChatRequest
  deliver: (text: string, automatic: boolean, uncertain?: Uncertainty) => boolean
}
type Hold = number | ' ' | 'Enter'
type Phase = 'confirming' | 'ready' | 'requesting' | 'listening' | 'transcribing'
interface Task extends Destination {
  phase: Phase
  hold: Hold
  controller: AbortController
  automatic: boolean
  capped?: boolean
  start: number
  wallStart: number
  timer: number
  resume?: () => void
  finish?: () => Promise<Transcript>
  allowPlayback?: () => void
}

// A sleeping WebView can pause both performance.now() and scheduled callbacks.
function expiredSince(task: Task, limit: number) {
  const elapsed = Date.now() - task.wallStart
  const monotonic = performance.now() - task.start
  return !(elapsed >= 0 && elapsed < limit && monotonic >= 0 && monotonic < limit)
}

export function useMicrophone(
  api: VoiceApi | undefined, open: boolean, stopPlayback: () => void | (() => void),
  onRecording?: (id?: PetId) => void, selected?: PetId,
) {
  const current = useRef<Task | undefined>(undefined)
  const [view, update] = useState<{ phase: Phase; label: string; start: number; address?: boolean }>()
  const [notice, notify] = useState('')

  const cancel = useCallback((petId?: PetId, reason: unknown = 'cancelled') => {
    const task = current.current
    if (!task || (petId && task.request.petId !== petId)) return
    current.current = undefined
    window.clearTimeout(task.timer)
    task.controller.abort()
    task.allowPlayback?.()
    update(undefined)
    const key = typeof reason === 'string' && Object.hasOwn(errors, reason)
      ? reason as keyof typeof errors : 'failed'
    notify(errors[key])
  }, [])

  useLayoutEffect(() => {
    const task = current.current
    if (task && api?.confirmHold && !task.finish && task.request.petId !== selected) cancel()
  }, [api, selected, cancel])

  const cancelAddress = useCallback(() => {
    if (current.current?.address) cancel()
  }, [cancel])

  const release = useCallback(async (task: Task, expired = false) => {
    if (current.current !== task || task.phase === 'transcribing' || task.phase === 'confirming' || task.phase === 'ready') return
    if (!task.finish || document.hidden) return cancel()
    const expiredAtRelease = expired || expiredSince(task, limitSeconds * 1000)
    task.phase = 'transcribing'
    task.wallStart = Date.now()
    task.start = performance.now()
    update({ phase: task.phase, label: task.label, start: task.start, address: task.address })
    window.clearTimeout(task.timer)
    task.timer = window.setTimeout(() => cancel(undefined, 'timeout'), 60_000)
    try {
      const transcript = await task.finish()
      if (current.current !== task) return
      if (document.hidden) return cancel()
      if (expiredSince(task, 60_000)) return cancel(undefined, 'timeout')
      const text = (typeof transcript === 'string' ? transcript : transcript.text).trim()
      const uncertain = typeof transcript === 'string' ? undefined : transcript.uncertain
      if (!text) return cancel(undefined, 'empty')
      window.clearTimeout(task.timer)
      current.current = undefined
      task.allowPlayback?.()
      update(undefined)
      if (task.address) {
        task.deliver(text, false, uncertain)
        return
      }
      const timeout = expiredAtRelease || task.capped
      const sent = task.deliver(text, task.automatic && !uncertain && !timeout && navigator.onLine !== false)
      notify(sent ? '已发送给' + task.label
        : (timeout ? '已到 60 秒上限或计时中断，' : '') + '已写入' + task.label + '的草稿。')
    } catch (error) {
      if (current.current === task) cancel(undefined, error)
    }
  }, [cancel])

  async function press(hold: Hold, destination: Destination, allowSend: boolean) {
    if (!api || !open || document.hidden) return
    const approved = current.current
    if (approved) {
      if (approved.phase !== 'ready' || !approved.resume) return
      const { requestId: _old, ...previous } = approved.request
      const { requestId: _fresh, ...next } = destination.request
      if (approved.address !== destination.address || JSON.stringify(previous) !== JSON.stringify(next)) return cancel()
      if (expiredSince(approved, 30_000)) return cancel(undefined, 'timeout')
      approved.hold = hold
      approved.automatic &&= allowSend && navigator.onLine !== false
      approved.phase = 'requesting'
      update({ phase: approved.phase, label: approved.label, start: 0, address: approved.address })
      approved.resume()
      approved.resume = undefined
      return
    }
    const task: Task = {
      ...destination, hold, phase: api.confirmHold ? 'confirming' : 'requesting', start: performance.now(), wallStart: Date.now(),
      controller: new AbortController(),
      automatic: allowSend && navigator.onLine !== false,
      timer: window.setTimeout(() => cancel(undefined, 'timeout'), 30_000),
    }
    // Own the slot synchronously, before authorization or any other await.
    current.current = task
    // Block both preview and reply playback through permission, capture and
    // transcription, including global addressing (which has no pet listener).
    task.allowPlayback = stopPlayback() || undefined
    notify('')
    update({ label: task.label, phase: task.phase, start: 0, address: task.address })
    function waitForHold() {
      return new Promise<void>((resolve, reject) => {
        if (current.current !== task || task.phase !== 'confirming' || document.hidden) return reject('cancelled')
        task.phase = 'ready'
        task.wallStart = Date.now()
        task.start = performance.now()
        window.clearTimeout(task.timer)
        task.timer = window.setTimeout(() => cancel(undefined, 'timeout'), 30_000)
        task.controller.signal.addEventListener('abort', () => reject('cancelled'), { once: true })
        task.resume = resolve
        update({ phase: task.phase, label: task.label, start: task.start, address: task.address })
      })
    }
    try {
      const recording = await api.start(task.request, task.controller.signal, reason => {
        if (current.current !== task) return
        if (reason !== 'limit') return cancel(undefined, reason)
        task.capped = true
        void release(task, true)
      }, waitForHold)
      if (current.current !== task) return
      if (document.hidden) return cancel()
      if (expiredSince(task, 30_000)) return cancel(undefined, 'timeout')
      task.phase = 'listening'
      task.start = performance.now()
      task.wallStart = Date.now()
      task.finish = recording.finish
      window.clearTimeout(task.timer)
      task.timer = window.setTimeout(() => void release(task, true), limitSeconds * 1000)
      update({ phase: task.phase, label: task.label, start: task.start, address: task.address })
    } catch (error) {
      if (current.current === task) cancel(undefined, error)
    }
  }

  useLayoutEffect(() => {
    if (view?.phase !== 'listening' || view.address) return
    const id = current.current?.request.petId
    if (!id) return
    onRecording?.(id)
    return () => onRecording?.()
  }, [view?.phase, view?.address, onRecording])

  useLayoutEffect(() => {
    if (!open) {
      notify('')
      return
    }
    const end = (event: PointerEvent) => {
      const task = current.current
      if (!task || task.phase === 'confirming' || task.phase === 'ready' || task.hold !== event.pointerId || task.phase === 'transcribing') return
      if (event.type === 'pointerup') void release(task)
      else cancel()
    }
    const keyUp = (event: KeyboardEvent) => {
      const task = current.current
      if (task?.hold === event.key) void release(task)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !current.current) return
      event.preventDefault()
      cancel()
    }
    const leave = () => cancel()
    // The GTK dialog takes focus. No device may open until another hold.
    const blur = () => { if (current.current?.phase !== 'confirming') leave() }
    const visibility = () => { if (document.hidden) leave() }
    const offline = () => { if (current.current) current.current.automatic = false }
    window.addEventListener('pointerup', end, true)
    window.addEventListener('pointercancel', end, true)
    window.addEventListener('lostpointercapture', end, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('keyup', keyUp, true)
    window.addEventListener('blur', blur)
    window.addEventListener('pagehide', leave)
    window.addEventListener('offline', offline)
    document.addEventListener('freeze', leave)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      leave()
      window.removeEventListener('pointerup', end, true)
      window.removeEventListener('pointercancel', end, true)
      window.removeEventListener('lostpointercapture', end, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('keyup', keyUp, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('offline', offline)
      document.removeEventListener('freeze', leave)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [open, api, cancel, release])

  return { available: !!api, view, press, cancel, cancelAddress, notice }
}

export type Microphone = ReturnType<typeof useMicrophone>
