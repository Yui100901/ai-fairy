import { invoke, isTauri } from '@tauri-apps/api/core'
import { describe, transfer, validate, type Files, type Plan, type Progress } from './wire'
export { utf8, type Bytes, type Files } from './wire'

async function desktop(files: Files, plan: Plan, names: string[], signal: AbortSignal, progress?: Progress) {
  const id = await invoke<string | null>('begin_interaction_kit', { plan })
  if (!id) return 'cancelled' as const
  let cancellation: Promise<void> | undefined
  const cancel = () => { cancellation ??= invoke<void>('cancel_interaction_kit', { id }).catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await transfer(files, names, id, packet => invoke<void>('write_interaction_chunk', new Uint8Array(packet)), signal, progress)
    signal.throwIfAborted()
    await invoke<void>('finish_interaction_kit', { id })
    return 'saved' as const
  } catch (error) {
    cancel()
    await cancellation
    throw error
  } finally { signal.removeEventListener('abort', cancel) }
}

async function browser(files: Files, plan: Plan, names: string[], signal: AbortSignal, progress?: Progress) {
  const worker = new Worker(new URL('./zip.worker.ts', import.meta.url), { type: 'module' })
  let rejectPending: ((error: unknown) => void) | undefined
  const cancel = () => {
    worker.terminate()
    rejectPending?.(signal.reason)
  }
  const request = <T>(data: Plan | ArrayBuffer | 'finish') => new Promise<T>((resolve, reject) => {
    signal.throwIfAborted()
    rejectPending = reject
    worker.onerror = () => reject(Error('打包失败，请重试。'))
    worker.onmessageerror = () => reject(Error('打包响应无效。'))
    worker.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data.result)
    worker.postMessage(data, data instanceof ArrayBuffer ? [data] : [])
  })
  signal.addEventListener('abort', cancel, { once: true })
  let blob: Blob
  try {
    await request(plan)
    await transfer(files, names, '0'.repeat(32), packet => request<void>(packet), signal, progress)
    blob = await request<Blob>('finish')
  } finally {
    signal.removeEventListener('abort', cancel)
    worker.terminate()
  }
  signal.throwIfAborted()
  return blob
}

export async function download(files: Files, name: string, signal = new AbortController().signal,
  progress?: Progress): Promise<'saved' | 'cancelled' | 'requested'> {
  if (signal.aborted) return 'cancelled'
  const plan = describe(files)
  const names = validate(plan)
  try {
    if (isTauri()) return await desktop(files, plan, names, signal, progress)
    const zip = await browser(files, plan, names, signal, progress)
    signal.throwIfAborted()
    const a = document.createElement('a')
    const url = URL.createObjectURL(zip)
    try {
      a.href = url
      a.download = name
      document.body.append(a)
      a.click()
      return 'requested'
    } finally {
      a.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
    }
  } catch (error) {
    if (signal.aborted) return 'cancelled'
    throw error
  }
}
