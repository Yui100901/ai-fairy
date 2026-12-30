import { useLayoutEffect, useRef, useState } from 'react'
import { validDemoTime, type DemoTime } from '../appearance/demoTime'
import { getFrame } from '../appearance/frame'
import { isShortcut, type Shortcut } from '../pet/shortcutCatalog'
import type { Visual } from '../profiles/model'
import { openChannel } from '../runtime/channel'

// A demo only carries transient visual cues. Never relay profiles, raw assets,
// audio, simulator tasks, or a command to move or open a window.
export interface DemoFrame {
  action: string
  message: string
  still?: boolean
  paused?: boolean
  sourceId?: string
  toy?: Shortcut
  roll?: number
  beat?: string
  time?: DemoTime
  substitute?: boolean
}
export type Roles = Record<string, DemoFrame | undefined>
type Report = 'alive' | 'ready' | 'busy' | 'paused' | 'changed' | 'paint'
type Signal = {
  round: string
  pet: string
  revision: number
  cue: 'probe' | 'check' | 'show' | 'decorate' | 'clear' | 'keep' | Report
  seq?: number
  frame?: DemoFrame
  fallback?: string
}
type Notices = Record<string, string>
// Choose the same weighted variant in both windows without sharing renderer
// history or accepting an asset identifier from another window.
export const demoRoll = (turn: number) => ((turn + 1) * 0.61803398875) % 1
const channelName = 'ai-fairy:demo:v1'
const problem = { busy: '正在忙，请结束当前互动', paused: '已暂停，请恢复互动', changed: '形象已变，请重新选择' }
const waiting = '正在检查'
const rendering = '等待小窗首帧'
let serial = 0

function beatKey(frame: DemoFrame | undefined) {
  return JSON.stringify(frame?.time && !frame.paused
    ? { ...frame, time: { ...frame.time, sent: 0, offset: 0 } }
    : frame?.time ? { ...frame, time: { ...frame.time, sent: 0 } } : frame ?? null)
}

function connect() {
  try { return openChannel(channelName) } catch { return undefined }
}

// A probe is informational only. A fresh check from every member is required
// for each performance, including replays. Never enroll a late window.
function session(cast: Visual[], open: string[], publish: (notices: Notices) => void) {
  const channel = connect()
  const actors = cast.map(({ id, revision }) => ({ pet: id, revision }))
  let round = ''
  let seq = 0
  let performing = false
  let pending: Roles | undefined
  let status: Notices = {}
  let timeout: number | undefined
  let lease: number | undefined
  const ready = new Set<string>()
  const awaiting = new Set<string>()
  const paints = new Map<string, { seq: number; at: number; timer: number; paused?: boolean }>()
  const last = new Map<string, string>()
  const motions = new Map<string, string>()
  function send(actor: typeof actors[number], cue: Signal['cue'], frame?: DemoFrame) {
    try {
      channel?.postMessage({ ...actor, round, cue, seq, frame } satisfies Signal)
    } catch { return false }
    return !!channel
  }
  function stop(reason?: string, id?: string) {
    if (!round) return
    const release = performing
    performing = false
    window.clearTimeout(timeout)
    window.clearInterval(lease)
    for (const { timer } of paints.values()) window.clearTimeout(timer)
    paints.clear()
    for (const actor of actors) {
      const key = actor.pet
      if (id === key && reason) status[key] = reason
      else if (status[key] === waiting || status[key] === rendering) status[key] = reason && !id ? reason : '未确认播放'
      else if (reason && status[key] === '已就绪') status[key] = '已中止'
      if (release && open.includes(key)) send(actor, 'clear')
    }
    round = ''
    pending = undefined
    publish({ ...status })
  }
  function show(roles: Roles) {
    if (!performing) return
    if (ready.size !== actors.length) {
      if (pending && actors.some(({ pet }) => beatKey(pending?.[pet]) !== beatKey(roles[pet]))) return stop('小窗无响应，请重新检查')
      pending = roles
      return
    }
    const before = seq
    for (const actor of actors) {
      const { pet } = actor
      const frame = roles[pet]
      const key = beatKey(frame)
      if (last.get(pet) === key || (!frame && !last.has(pet))) continue
      last.set(pet, key)
      const motion = beatKey(frame && { ...frame, toy: undefined, message: '' })
      if (frame && motions.get(pet) === motion) {
        if (!send(actor, 'decorate', frame)) return stop('通道不可用', pet)
        continue
      }
      motions.set(pet, motion)
      // Missing a whole beat is a failed performance, not a late success.
      const previous = paints.get(pet)
      if (previous) {
        if (!previous.paused && !frame?.paused) return stop('未收到上一步画面', pet)
        window.clearTimeout(previous.timer)
        paints.delete(pet)
      }
      seq++
      if (frame) {
        status[pet] = rendering
        const timer = window.setTimeout(() => stop('未收到画面，请重试', pet), 1500)
        paints.set(pet, { seq, at: Date.now(), timer, paused: frame.paused })
      }
      if (!send(actor, 'show', frame)) return stop('通道不可用', pet)
      if (!performing) return
    }
    if (seq !== before) publish({ ...status })
  }
  if (channel) channel.onmessage = ({ data }: MessageEvent<Signal>) => {
    if (!round || data?.round !== round || !actors.some(a => a.pet === data.pet && a.revision === data.revision)) return
    const { pet, cue } = data
    if (cue === 'alive') return awaiting.delete(pet)
    if (cue === 'busy' || cue === 'changed' || cue === 'paused') return stop(problem[cue], pet)
    if (cue === 'ready' && !ready.has(pet)) {
      ready.add(pet)
      status[pet] = '已就绪'
      if (ready.size === actors.length) {
        window.clearTimeout(timeout)
        if (performing) {
          lease = window.setInterval(() => {
            for (const { pet } of actors) if (awaiting.has(pet)) return stop('小窗无响应，请重新检查', pet)
            for (const actor of actors) {
              awaiting.add(actor.pet)
              if (!send(actor, 'keep')) return stop('通道不可用', actor.pet)
            }
          }, 2000)
          if (pending) show(pending)
        }
      }
    } else if (cue === 'paint') {
      const item = paints.get(pet)
      if (!item || item.seq !== data.seq) return
      window.clearTimeout(item.timer)
      paints.delete(pet)
      const lag = Math.max(0, Date.now() - item.at)
      status[pet] = (item.paused ? '已暂停' : data.fallback ? '动作回退 · ' + data.fallback : '已播放') + ' · 首帧 ' + lag + ' ms'
    } else return
    publish({ ...status })
  }
  function begin(play: boolean) {
    stop()
    round = Date.now() + '-' + ++serial
    last.clear()
    motions.clear()
    ready.clear()
    awaiting.clear()
    status = Object.fromEntries(actors.map(({ pet }) => [pet,
      !open.includes(pet) ? '未召唤，请到「我的精灵」召唤' : !channel ? '通道不可用' : waiting]))
    publish({ ...status })
    if (!channel || actors.some(a => !open.includes(a.pet))) return stop('仅小屋预演')
    performing = play
    timeout = window.setTimeout(() => stop('小窗无响应，请重新检查'), 900)
    for (const actor of actors) {
      if (!round) return
      if (!send(actor, play ? 'check' : 'probe')) return stop('通道不可用', actor.pet)
    }
  }
  return { show, begin, stop, close() { stop(); channel?.close() } }
}

export function useDesktopSession(cast: Visual[], open: string[], enabled: boolean) {
  const [attempt, retry] = useState(0)
  const [notices, update] = useState<Notices>({})
  const player = useRef<ReturnType<typeof session>>(undefined)
  const key = JSON.stringify(cast.map(p => [p.id, p.revision, open.includes(p.id)]))
  useLayoutEffect(() => {
    if (!enabled) return
    const current = session(cast, open, update)
    player.current = current
    current.begin(false)
    return () => { player.current = undefined; current.close() }
  }, [key, enabled, attempt])
  return { player: enabled ? player : undefined, notices, retry: () => retry(n => n + 1) }
}

export type DemoPlayer = ReturnType<typeof useDesktopSession>['player']
export function useDemoPlayback(player: DemoPlayer, key: string | undefined, roles: Roles) {
  const owner = useRef<ReturnType<typeof session>>(undefined)
  useLayoutEffect(() => {
    if (!player?.current || !key) return
    const current = player.current
    owner.current = current
    current.begin(true)
    return () => { owner.current = undefined; current.stop() }
  }, [player, key])
  useLayoutEffect(() => { owner.current?.show(roles) })
}

type Display = { frame?: DemoFrame; round: number; paint(canvas: HTMLCanvasElement): void }
export function useDesktopCue(visual: Visual, blocked: boolean) {
  const { id, revision } = visual
  const [display, set] = useState<Display>()
  const interrupt = useRef<(reason: Report) => void>(undefined)
  const unavailable = useRef<Report | undefined>(undefined)
  const check = (busy: boolean, paused: boolean) => {
    unavailable.current = paused ? 'paused' : blocked || busy ? 'busy' : undefined
    if (unavailable.current) interrupt.current?.(unavailable.current)
  }
  useLayoutEffect(() => {
    const channel = connect()
    if (!channel) return
    let active = ''
    let seq = -1
    let timer: number | undefined
    function report(data: Signal, cue: Report, fallback?: string) {
      try { channel?.postMessage({ ...data, cue, frame: undefined, fallback } satisfies Signal) } catch { /* Owner times out. */ }
    }
    function clear(reason?: Report) {
      if (!active) return
      const round = active
      active = ''
      window.clearTimeout(timer)
      set(undefined)
      if (reason) report({ round, pet: id, revision, cue: reason }, reason)
    }
    const hidden = () => clear('paused')
    function renew() {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => clear('busy'), 5500)
    }
    interrupt.current = clear
    channel.onmessage = ({ data }: MessageEvent<Signal>) => {
      if (!data || data.pet !== id || !data.round || typeof data.round !== 'string') return
      const { cue, round, frame } = data
      if (cue === 'probe' || cue === 'check') {
        if (data.revision !== revision) return report(data, 'changed')
        if (document.hidden || unavailable.current || active) {
          return report(data, document.hidden ? 'paused' : unavailable.current ?? 'busy')
        }
        if (cue === 'check') {
          active = round
          seq = -1
          renew()
          set({ round: ++serial, paint() {} })
        }
        return report(data, 'ready')
      }
      if (round !== active || data.revision !== revision) return
      if (cue === 'clear') return clear()
      if (cue === 'keep') {
        renew()
        return report(data, 'alive')
      }
      if (cue !== 'show' && cue !== 'decorate') return
      if (typeof data.seq !== 'number' || data.seq < seq || (cue === 'show' && data.seq === seq)) return
      if (document.hidden || unavailable.current) return clear('busy')
      if (frame && (typeof frame.action !== 'string' || frame.action.length > 180 ||
        typeof frame.message !== 'string' || frame.message.length > 300 ||
        (frame.sourceId !== undefined && (typeof frame.sourceId !== 'string' || frame.sourceId.length > 180)) ||
        (frame.time !== undefined && (!frame.time || !validDemoTime(frame.time))) ||
        (frame.toy !== undefined && !isShortcut(frame.toy)) ||
        (frame.roll !== undefined && (!Number.isFinite(frame.roll) || frame.roll < 0 || frame.roll >= 1)))) return clear('busy')
      if (cue === 'decorate') {
        if (frame) set(old => old?.frame ? { ...old, frame: { ...old.frame, message: frame.message, toy: frame.toy } } : old)
        return
      }
      seq = data.seq
      renew()
      let painted = false
      set({ frame, round: ++serial, paint(canvas) {
        if (painted || active !== round || seq !== data.seq || document.hidden || !canvas.isConnected) return
        const actual = getFrame(canvas)
        if (!actual || actual.placeholder) return
        painted = true
        const reduced = frame?.still || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        const fallback = frame?.paused ? '暂停静帧' : reduced ? '减动静帧' : actual.fallback ||
          (frame?.substitute ? '通用姿势' : canvas.title && '替代形象')
        report(data, 'paint', fallback)
      } })
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', hidden)
    return () => {
      interrupt.current = undefined
      clear('changed')
      channel.close()
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', hidden)
    }
  }, [id, revision])
  return { display: blocked ? undefined : display, check }
}
