// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { afterEach, expect, it, vi } from 'vitest'
import { Rehearsal } from './Rehearsal'

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('shows only the latest sandboxed gesture and never sends live touch facts', async () => {
  const rpc = vi.mocked(invoke)
  let finish!: (value: unknown) => void
  rpc.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(async (_, args) => ({
      jobId: (args as { jobId: string }).jobId, revision: 0,
      gesture: [{ ms: 125, stage: 'upset', note: '连续逗弄试演' }],
    }))
  render(<Rehearsal art={{}} visible />)
  const first = rpc.mock.calls[0]![1] as { jobId: string }
  expect(first).toEqual({jobId: expect.any(String), request: {gesture:'slow'}})
  fireEvent.change(screen.getByLabelText('手势脚本'), {target: {value:'rapid'}})
  expect(await screen.findByText(/连续逗弄试演/)).toBeTruthy()
  await act(async () => {
    finish({jobId:first.jobId, revision:0, gesture:[{ms:800, stage:'weary', note:'旧轮次'}]})
  })
  expect(screen.queryByText(/旧轮次/)).toBeNull()
  expect(rpc.mock.calls.slice(1)).toEqual([
    ['cancel_psychology_simulation', {jobId:first.jobId}],
    ['simulate_psychology', {jobId:expect.any(String), request:{gesture:'rapid'}}],
  ])
})
