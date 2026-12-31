import type { ReplyStage } from './ReplyStage'
import { useLayoutEffect, useRef, useState } from 'react'
import type { MemoryUse } from './memory/Review'
import type { ChatApi, ChatRequest, ChatTarget, PhotoConfirm } from './api'

const explanations = {
  missing: '未找到官方程序，请先安装对应的 CLI。',
  unsupported: '当前版本暂不支持文字聊天。',
  signedOut: '登录已失效，请到官方程序重新登录。',
  restricted: '工具隔离尚未通过验证，当前只能陪伴或查额。',
  invalid: '消息或回复格式不正确，请检查后再试。',
  busy: '这只精灵正在处理另一条消息，请稍后再试。',
  stale: '账号或绑定已变化，请先重新核对。',
  timeout: '等待回复超时，请确认后再试。',
  disconnected: '与官方程序的连接已断开，请重新连接。',
  cancelled: '已停止回复',
  quota: '当前账号额度不足，请在额度恢复后再试。',
  network: '网络不可用，请检查连接。',
  credential: '模型服务密钥无效或不可用，请检查凭据。',
  modelUnavailable: '当前模型不可用，请检查模型名称。',
  rateLimited: '模型服务限流，请稍后手动重试。',
  contextLength: '上下文过长，请新建会话或缩短消息。',
  protocol: '服务返回格式错误或回复中断，请检查兼容性。',
  failed: '回复失败，请稍后再试。',
}

function explain(reason: unknown) {
  return typeof reason === 'string' && Object.hasOwn(explanations, reason)
    ? explanations[reason as keyof typeof explanations] : explanations.failed
}

function uniqueId() {
  return crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint8Array(16)).join('-')
}

export function requestFor(target: ChatTarget): ChatRequest {
  return { ...target, requestId: uniqueId() }
}

export interface Turn {
  id: string
  session?: number
  prompt: string
  reply: string
  error?: string
  stopped?: boolean
  portrait?: boolean
  usedFacts?: string[]
}

export function readable(turn: Turn, streaming: boolean) {
  return !streaming && !turn.stopped && !turn.error && !!turn.reply.trim()
}

interface Running {
  request: ChatRequest
  client: ChatApi
  turn: Turn
  tail: string
  timeout: number
  last: number
  frame?: number
  fallback?: number
}

interface Transcript {
  turns: Turn[]
  active?: Turn
}

function clearPaint(task: Running) {
  if (task.frame !== undefined) window.cancelAnimationFrame(task.frame)
  if (task.fallback !== undefined) window.clearTimeout(task.fallback)
  task.frame = task.fallback = undefined
}

export function tooLong(draft: string) {
  return draft.length > 16000 || draft.length > 8000 && Array.from(draft).length > 8000
}

// One hook per binding, independent of which transcript is visible. Only the
// active request may change a turn. Retire it before asynchronous cancellation.
export function useConversation(binding: ChatTarget, api?: ChatApi,
  revoked?: (runtime: Exclude<ChatTarget['runtime'], 'unbound'>, reason: 'signedOut' | 'stale') => void,
  stage?: Pick<ReplyStage, 'begin' | 'cancel'>) {
  const [sessionId, setSessionId] = useState(uniqueId)
  const target = { ...binding, sessionId }
  const [draft, setDraft] = useState('')
  const [{ turns, active }, setTranscript] = useState<Transcript>({ turns: [] })
  const latest = active ?? turns.at(-1)
  const [boundaries, setBoundaries] = useState<Set<string>>(new Set())
  const [resetting, setResetting] = useState(false)
  const [warning, setWarning] = useState('')
  const running = useRef<Running | undefined>(undefined)
  const owner = useRef<ChatApi | undefined>(undefined)
  const resettingNow = useRef(false)
  const edits = useRef(0)
  const session = useRef(0)
  const connected = useRef(true)

  function write(text: string) {
    edits.current++
    setDraft(text)
  }

  function paint(task: Running) {
    if (running.current !== task || !task.tail) return
    clearPaint(task)
    const next = { ...task.turn, reply: task.turn.reply + task.tail }
    task.turn = next
    task.tail = ''
    setTranscript(old => ({ turns: old.turns, active: next }))
  }

  function append(task: Running, text: string) {
    task.tail += text
    if (!task.turn.reply) return paint(task)
    if (task.fallback !== undefined) return
    task.frame = window.requestAnimationFrame?.(() => paint(task))
    // Background WebViews can stop painting. Keep one bounded fallback.
    task.fallback = window.setTimeout(() => paint(task), 100)
  }

  function retire(task: Running, change: Partial<Turn> = {}, discard = false) {
    running.current = undefined
    window.clearTimeout(task.timeout)
    clearPaint(task)
    if (!discard) {
      const turn = { ...task.turn, ...change, reply: task.turn.reply + task.tail }
      setTranscript(old => ({ turns: [...old.turns, turn] }))
    }
    task.tail = ''
  }

  function stop() {
    stage?.cancel()
    const task = running.current
    if (!task) return
    retire(task, { stopped: true })
    return task.client.cancel(task.request).catch(() => {})
  }

  const available = !!api
  useLayoutEffect(() => {
    if (available || !running.current) return
    running.current.tail = ''
    void stop()
  }, [available])

  useLayoutEffect(() => () => {
    session.current++
    resettingNow.current = false
    const task = running.current
    if (!task) return
    retire(task, {}, true)
    stage?.cancel()
    void task.client.cancel(task.request).catch(() => {})
  }, [])

  function prepareVoice(draftOnly?: ChatTarget) {
    const request = requestFor(draftOnly ?? target)
    const started = session.current
    const revision = edits.current
    return {
      request,
      deliver(text: string, automatic: boolean) {
        if (session.current !== started) return false
        if (automatic && !draftOnly && api && connected.current && (target.accountRef || target.direct) && !draft &&
            revision === edits.current && !running.current && !resettingNow.current &&
            !warning && !tooLong(text)) {
          void send(undefined, { request, text }, target.direct?.memoryRevision ? { omitMemory: true } : undefined)
          return true
        }
        edits.current++
        setDraft(old => old ? old + '\n' + text : text)
        return false
      },
    }
  }

  // A reviewed address is a distinct, explicitly submitted message. Preserve
  // any pre-existing keyboard draft for this pet.
  function submitAddress(text: string) {
    if (!api || running.current || resettingNow.current || warning || !text.trim() || tooLong(text)) return false
    void send(undefined, { request: requestFor(target), text, preserveDraft: true }, target.direct?.memoryRevision ? { omitMemory: true } : undefined)
    return true
  }

  async function send(retry?: Turn, voice?: { request: ChatRequest; text: string; preserveDraft?: boolean }, memory?: MemoryUse, photo?: PhotoConfirm, sentiment?: string) {
    const text = voice?.text ?? retry?.prompt ?? draft
    if (!api || running.current || resettingNow.current || warning ||
      !text.trim() || tooLong(text)) return
    const request = voice?.request ?? requestFor(target)
    if (sentiment && target.direct && !retry && !voice && !photo) request.sentiment = {token:sentiment, confirmed:true}
    if (memory?.previewId) request.previewId = memory.previewId
    if (memory?.omitMemory) request.omitMemory = true
    const stream = stage?.begin(request)
    const turn: Turn = { id: request.requestId, session: session.current, portrait: !!photo,
      prompt: text, reply: '', usedFacts: memory?.usedFacts }
    const task: Running = { request, client: api, timeout: 0, turn, tail: '', last: performance.now() }
    owner.current = api
    running.current = task
    const revision = edits.current
    if (!voice?.preserveDraft && (!retry || draft === text)) setDraft('')
    setTranscript(old => ({ turns: old.turns, active: turn }))

    function fail(reason: unknown) {
      if (running.current !== task) return
      stage?.cancel()
      if (reason !== 'cancelled') connected.current = false
      if (reason === 'stale' || reason === 'signedOut') {
        session.current++
        retire(task, {}, true)
        setTranscript({ turns: [] })
        setBoundaries(new Set())
        write('')
        setWarning(explanations[reason])
        if (!target.direct && target.runtime !== 'unbound') revoked?.(target.runtime, reason)
        return
      }
      if (edits.current === revision && reason !== 'cancelled') setDraft(old => old || text)
      const error = request.sentiment && reason === 'invalid' ? '摘要预览已变化或失效，请重新核对。重试将跳过摘要。'
        : target.direct && reason === 'restricted' ? '尚未授权，请先确认聊天目标。'
        : target.direct && reason === 'disconnected' ? '模型服务连接已断开。' : explain(reason)
      if (reason === 'restricted') task.tail = ''
      retire(task, reason === 'cancelled' ? { stopped: true } : { error })
    }

    function deadline() {
      if (running.current !== task) return
      const remaining = 90_000 - (performance.now() - task.last)
      if (remaining > 0) {
        task.timeout = window.setTimeout(deadline, Math.ceil(remaining))
        return
      }
      fail('timeout')
      void task.client.cancel(request).catch(() => {})
    }

    task.timeout = window.setTimeout(deadline, 90_000)
    try {
      await api.send(photo ? { ...request, photo } : request, text, delta => {
        if (running.current !== task || !delta) return
        const arrived = performance.now()
        try {
          const sequence = stream?.sequence
          const part = stream ? stream.append(delta) : delta
          if (stream && sequence === stream.sequence) return
          task.last = arrived
          if (part) append(task, part)
        } catch {
          fail('protocol')
          void task.client.cancel(request).catch(() => {})
        }
      })
      if (running.current === task) { connected.current = true; retire(task) }
    } catch (reason) {
      fail(reason)
    }
  }

  async function reset(clear: boolean) {
    if (resettingNow.current) return
    session.current++
    resettingNow.current = true
    setResetting(true)
    if (clear && running.current) running.current.tail = ''
    const cancelled = stop()
    if (clear) {
      setTranscript({ turns: [] })
      setBoundaries(new Set())
    }
    try {
      if (cancelled) await cancelled
      if (!resettingNow.current) return
      // A disabled runtime may still own an earlier in-memory context.
      await (owner.current ?? api)?.reset(target)
      setSessionId(uniqueId())
      owner.current = undefined
      const end = latest
      if (!clear && end) setBoundaries(old => new Set(old).add(end.id))
      setWarning('')
    } catch {
      setWarning('会话未能重置。请再点一次“新建会话”，然后发送消息。')
    } finally {
      resettingNow.current = false
      setResetting(false)
    }
  }

  function sendPhoto(text: string, photo: PhotoConfirm) {
    if (target.direct) void send(undefined, { request: requestFor(target), text }, { omitMemory: true }, photo)
  }

  return { target, draft, write, turns, active, latest, sendPhoto, boundaries, pending: !!active,
    resetting, warning, send, stop, reset, prepareVoice, submitAddress }
}
