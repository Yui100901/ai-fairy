import { expect, it, vi } from 'vitest'
import { download, utf8 } from './archive'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))

it('sends a complete archive only and distinguishes cancellation from an actual save', async () => {
  const output = new Map([['manifest.json', utf8('{"schemaVersion":3}')]])
  invoke.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  expect(await download(output, 'example.zip')).toBe('cancelled')
  expect(await download(output, 'example.zip')).toBe('saved')
  const [command, body] = invoke.mock.calls[0]!
  expect(command).toBe('export_interaction_kit')
  expect(body.slice(0, 4)).toEqual(Uint8Array.of(80, 75, 3, 4))
  expect(body.slice(-22, -18)).toEqual(Uint8Array.of(80, 75, 5, 6))
  invoke.mockRejectedValueOnce('保存失败')
  await expect(download(output, 'example.zip')).rejects.toBe('保存失败')
})
