// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import type { Channel } from '@tauri-apps/api/core'
import { cancelDelivery, sendChat } from './bridge'
import { chat as solo } from '../../solo/services'

afterEach(() => {
  clearMocks()
  vi.useRealTimers()
})

const request = {
  petId: 'codex' as const, generation: 1, requestId: 'batch-test', runtime: 'unbound' as const, accountRef: null,
  sessionId: 'test', direct: { serviceId: 'fake', revision: 1, model: 'test', personaRevision: 0, memoryRevision: 0 },
}
function prepare(batches: number, fault: string | null = null) {
  let channel!: Channel<string[]>
  mockIPC(async (_, args) => {
    channel = (args as { stream: Channel<string[]> }).stream
    return { batches, fault }
  })
  const receive = vi.fn()
  const pending = solo.send(request, '模拟', receive)
  return { pending, channel, receive }
}

it('delivers a delayed final batch before reporting the terminal failure on the solo channel', async () => {
  expect(solo.send).toBe(sendChat)
  const { pending, channel, receive } = prepare(2, 'network')
  channel.onmessage(['首'])
  await Promise.resolve()
  channel.onmessage(['尾', '巴'])
  await expect(pending).rejects.toBe('network')
  channel.onmessage(['迟到'])
  expect(receive.mock.calls).toEqual([['首'], ['尾'], ['巴']])
})

it('drops an old callback and clears the outstanding drain on cancellation', async () => {
  vi.useFakeTimers()
  const first = prepare(1)
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(1)
  cancelDelivery(request.requestId)
  await expect(first.pending).rejects.toBe('cancelled')
  expect(vi.getTimerCount()).toBe(0)
  const second = prepare(1)
  first.channel.onmessage(['旧'])
  second.channel.onmessage(['新'])
  await expect(second.pending).resolves.toBeUndefined()
  expect(first.receive).not.toHaveBeenCalled()
  expect(second.receive).toHaveBeenCalledExactlyOnceWith('新')
})

it('does not report success when the final batch never arrives', async () => {
  vi.useFakeTimers()
  const { pending } = prepare(1)
  const result = expect(pending).rejects.toBe('disconnected')
  await vi.advanceTimersByTimeAsync(2000)
  await result
  expect(vi.getTimerCount()).toBe(0)
})
