import type { PetId, Provider } from '../../preview/model'

export interface DirectTarget {
  serviceId: string
  revision: number
  model: string
  personaRevision: number
  memoryRevision: number
}

export interface ChatTarget {
  sessionId?: string
  direct?: DirectTarget
  petId: PetId
  runtime: Provider
  generation: number
  accountRef: string | null
}

export interface PhotoConfirm { png: string; token: string; confirmed: true }

export interface ChatRequest extends ChatTarget {
  photo?: PhotoConfirm
  requestId: string
  replyActions?: string[]
  sentiment?: { token:string; confirmed:true }
  previewId?: string
  omitMemory?: boolean
}

export interface ChatApi {
  send(request: ChatRequest, text: string, onDelta: (chunk: string) => void): Promise<void>
  cancel(request: ChatRequest): Promise<void>
  reset(target: ChatTarget): Promise<void>
}

// A separate, per-pet rehearsal. It never sees the real transcript or reaches
// the desktop bridge, even when the bound service becomes available.
export function createDemo(): ChatApi {
  let completed = false
  let running: { id: string; stop: () => void } | undefined
  return {
    send(request, _text, append) {
      const parts = completed
        ? ['我还在这里！', '试着新建会话，', '我们就能从头聊起。']
        : ['你好呀！', '这是一段离线演示。', '你可以切到另一只精灵，', '我会继续说完。']
      return new Promise<void>((resolve, reject) => {
        const timer = window.setInterval(() => {
          append(parts.shift()!)
          if (!parts.length) {
            window.clearInterval(timer)
            running = undefined
            completed = true
            resolve()
          }
        }, 450)
        running = { id: request.requestId, stop() {
          window.clearInterval(timer)
          running = undefined
          reject('cancelled')
        } }
      })
    },
    async cancel(request) {
      if (running?.id === request.requestId) running.stop()
    },
    async reset() {
      running?.stop()
      completed = false
    },
  }
}
