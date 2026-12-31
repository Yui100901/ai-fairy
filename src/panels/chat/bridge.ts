import { Channel, invoke } from '@tauri-apps/api/core'
import type { ChatApi } from './api'

interface Delivery {
  batches: number
  fault: string | null
}

const pending = new Map<string, () => void>()

export function cancelDelivery(id: string) {
  pending.get(id)?.()
}

// Large Tauri channel payloads are fetched asynchronously. The invoke response
// can race those fetches, so finish only after the exact number of deliveries.
export const sendChat: ChatApi['send'] = ({ previewId, omitMemory, ...request }, text, receive) =>
  new Promise<void>((resolve, reject) => {
    const id = request.requestId
    if (pending.has(id)) return reject('busy')
    let count = 0
    let terminal: Delivery | undefined
    let timeout: number | undefined
    const cancel = () => finish('cancelled')

    function finish(reason: unknown) {
      if (pending.get(id) !== cancel) return
      pending.delete(id)
      window.clearTimeout(timeout)
      if (reason === null) resolve()
      else reject(reason)
    }

    const stream = new Channel<string[]>(frames => {
      if (pending.get(id) !== cancel) return
      if (!Array.isArray(frames) || !frames.length || frames.length > 1024 ||
          frames.some(frame => typeof frame !== 'string')) return finish('protocol')
      for (const frame of frames) {
        if (pending.get(id) !== cancel) return
        receive(frame)
      }
      count++
      if (count === terminal?.batches) finish(terminal.fault)
    })
    pending.set(id, cancel)
    invoke<Delivery>('send_chat', { request, text, stream, previewId, omitMemory }).then(result => {
      if (pending.get(id) !== cancel) return
      if (!Number.isSafeInteger(result?.batches) || result.batches < count ||
          (result.fault !== null && typeof result.fault !== 'string')) return finish('protocol')
      terminal = result
      if (count === result.batches) return finish(result.fault)
      timeout = window.setTimeout(() => finish('disconnected'), 2000)
    }, finish)
  })
