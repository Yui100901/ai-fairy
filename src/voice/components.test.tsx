// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { VoiceComponents } from './components'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
const catalog = {
  source: 'PyPI', model: 'Test model', modelSource: 'Test source', license: 'Apache-2.0',
  version: '2.0.4', diskBytes: 2_097_152, downloads: [{ bytes: 524288 }, { bytes: 524288 }],
}
const state = (installed: boolean) => ({ installed, valid: installed, catalog })
async function open() {
  const { container } = render(<VoiceComponents />)
  expect(invoke).not.toHaveBeenCalled()
  const panel = container.querySelector('details')!
  panel.open = true
  await act(async () => { fireEvent(panel, new Event('toggle')) })
}
const click = async (name: string) => act(async () => { fireEvent.click(screen.getByText(name)) })
afterEach(() => { cleanup(); invoke.mockReset() })

it('only installs on explicit selection and requires confirmation before removing', async () => {
  invoke.mockResolvedValueOnce(state(false))
  await open()
  expect(invoke.mock.calls).toEqual([['voice_status']])
  expect(screen.getByText('下载 1.0 MiB')).toBeTruthy()
  expect(screen.getByText('安装后 2.0 MiB')).toBeTruthy()
  expect(screen.getByText('Apache-2.0')).toBeTruthy()
  invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce(state(true))
  await click('下载并安装')
  expect(screen.getByText('已通过校验')).toBeTruthy()
  await click('移除语音组件')
  await click('保留')
  expect(invoke).not.toHaveBeenCalledWith('remove_voice')
  await click('移除语音组件')
  invoke.mockResolvedValueOnce(undefined).mockResolvedValueOnce(state(false))
  await click('确认移除')
  expect(screen.getByText('未安装')).toBeTruthy()
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'install_voice')).toHaveLength(1)
})

it('checks corruption locally and never echoes a raw download error or retries automatically', async () => {
  invoke.mockResolvedValueOnce({ ...state(true), valid: false }).mockRejectedValueOnce('sensitive-file-path')
  await open()
  await click('重新下载安装')
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('status').textContent).toContain('检查本机空间')
  expect(document.body.textContent).not.toContain('sensitive-file-path')
})
