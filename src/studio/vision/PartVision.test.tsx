// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../../profiles/model'
import { defaultBinding, type ChatConfig } from '../../panels/chat/binding'
import { PartVision, type VisionCandidate, type VisionFrame } from './PartVision'
import { pngUrl } from './frames'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), isTauri: () => true, invoke,
}))

const pet = {
  ...defaults().pets[0]!, name: '测试原件', revision: 9, packId: 'private-look',
  chat: { ...defaultBinding(), mode: 'direct' as const, serviceId: 'local', authorized: true },
}
const chat: ChatConfig = {
  revision: 2, defaultServiceId: null,
  targets: { [pet.id]: { kind: 'direct', serviceId: 'local', enabled: true, revision: 2, model: 'vision' } },
  services: [{
    name: '本机替身', protocol: 'openai', serviceId: 'local', revision: 5, targetRevision: 2, auth: 'none',
    baseUrl: 'http://127.0.0.1:4001/v1', defaultModel: 'vision', enabled: true, vision: true,
  }],
}
const capture = vi.fn(() => document.createElement('canvas'))
const frames: VisionFrame[] = [0, 1].map(frame => ({ action: 'idle', frame, view: 'flat', capture }))
const candidate: VisionCandidate = {
  action: 'idle', frame: 1, view: 'flat', base: 'head', partId: 'ear-left', shape: 'ellipse',
  x: 0.4, y: 0.25, width: 0.2, height: 0.2, confidence: 0.55, uncertain: true,
  suggestion: { action: 'touched', line: '轻一点呀', emotion: 'affection' },
}
const onApply = vi.fn()
const props = { pet, chat, frames, revision: 2, onApply, partName: () => '左耳' }
const preview = { token: 'once', images: ['canonical'] }
const answer = { candidates: [candidate], discarded: 1, unsafeSuggestions: 0, problems: ['bounds'] }
const drawImage = vi.fn()
const click = (text: string | RegExp) => fireEvent.click(screen.getByText(text))

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(pngUrl('raw'))
  invoke.mockImplementation(async name => {
    if (name === 'preview_part_vision') return preview
    if (name === 'annotate_parts') return answer
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function selectFrame() {
  click(/第 2 帧/)
  click('本地预览')
  await screen.findByText('确认仅发送本轮')
}

function send() {
  click(/我已核对素材许可/)
  click('确认仅发送本轮')
}

it('keeps offline editing available without a bound, authorized image service', () => {
  const view = render(<PartVision {...props} chat={undefined} />)
  expect(screen.getByText(/仍可离线/)).toBeTruthy()
  view.rerender(<PartVision {...props} chat={{ ...chat, services: [{ ...chat.services[0]!, vision: false }] }} />)
  expect(screen.getByText(/仍可离线/)).toBeTruthy()
  view.rerender(<PartVision {...props} pet={{ ...pet, chat: { ...pet.chat, authorized: false } }} />)
  expect(screen.getByText(/为这只精灵授权/)).toBeTruthy()
  expect(invoke).not.toHaveBeenCalled()
  expect(capture).not.toHaveBeenCalled()
})

it('previews only selected cells and cancels without sending a model request', async () => {
  render(<PartVision {...props} />)
  await selectFrame()
  expect(capture).toHaveBeenCalledTimes(1)
  expect(drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 0, 256, 256)
  expect(invoke).toHaveBeenCalledWith('preview_part_vision', {
    scope: { target: expect.objectContaining({ petId: pet.id, direct: expect.objectContaining({ model: 'vision' }) }),
      revision: 9, serviceRevision: 5 },
    captures: [{ png: 'raw', pose: { action: 'idle', frame: 1, view: 'flat' } }],
  })
  expect(screen.getByAltText('待发送画面 1').getAttribute('src')).toBe(pngUrl('canonical'))
  expect(screen.getByText(/127.0.0.1:4001/)).toBeTruthy()
  expect(screen.getByText(/仅发送以下 1 张图片/)).toBeTruthy()
  expect(screen.getByText('确认仅发送本轮').hasAttribute('disabled')).toBe(true)
  click('取消标注')
  expect(invoke.mock.calls.map(c => c[0])).toEqual(['preview_part_vision', 'cancel_part_vision'])
  expect(invoke).toHaveBeenLastCalledWith('cancel_part_vision', { token: 'once' })
})

it('reviews uncertain drafts, rejects, undoes and validates bounds before adding selected edits', async () => {
  render(<PartVision {...props} />)
  await selectFrame()
  send()
  await screen.findByText(/不确定，请手动核对/)
  expect(screen.getByText(/坐标越界/)).toBeTruthy()
  expect(invoke).toHaveBeenLastCalledWith('annotate_parts', {
    confirm: { token: 'once', images: ['canonical'], confirmed: true, permitted: true },
  })
  expect(onApply).not.toHaveBeenCalled()
  expect(screen.getByText(/加入编辑草稿/).hasAttribute('disabled')).toBe(true)
  click('拒绝')
  click('撤销拒绝')
  click('采纳此项')
  fireEvent.change(screen.getByLabelText('宽 %'), { target: { value: '70' } })
  expect(screen.getByText(/加入编辑草稿/).hasAttribute('disabled')).toBe(true)
  fireEvent.change(screen.getByLabelText('宽 %'), { target: { value: '25' } })
  fireEvent.change(screen.getByLabelText('形状'), { target: { value: 'rect' } })
  click(/一并保留建议/)
  click(/加入编辑草稿/)
  expect(onApply).toHaveBeenCalledWith([{ ...candidate, width: 0.25, shape: 'rect' }])
  expect(screen.queryByText(/加入编辑草稿/)).toBeNull()
})

it.each([true, false])('keeps multi-view results as projections, with optional notes (%s)', async keepNote => {
  const views: VisionFrame[] = [ { action: 'clip-2', frame: 210, view: 'front', capture },
    { action: 'clip-2', frame: 210, view: 'left', capture } ]
  const projected = { ...candidate, view: 'left', action: 'clip-2', frame: 210 }
  invoke.mockResolvedValueOnce({ token: 'views', images: ['front-png', 'left-png'] })
    .mockResolvedValueOnce({ ...answer, candidates: [projected] })
  render(<PartVision {...props} frames={views} />)
  click(/正面/)
  click(/左侧/)
  click('本地预览')
  await screen.findByText('确认仅发送本轮')
  send()
  await screen.findByText(/未返回有效候选/)
  expect(screen.getByAltText('左耳范围对比').getAttribute('src')).toContain('left-png')
  const note = screen.getByLabelText(/仅在投影旁显示建议，不加入规则/)
  expect(screen.queryByLabelText(/一并保留建议/)).toBeNull()
  if (keepNote) fireEvent.click(note)
  click('保留投影供核验')
  click(/带到三维核验/)
  const result = onApply.mock.calls[0]![0][0]
  expect(result).toMatchObject({ view: 'left', action: 'clip-2', frame: 210 })
  if (keepNote) expect(result).toMatchObject({ suggestion: projected.suggestion })
  else expect(result).not.toHaveProperty('suggestion')
  expect(result).not.toHaveProperty('node')
})

it.each(['cancel', 'revision', 'revoke', 'unmount'])('ignores a late reply after %s', async reason => {
  const view = render(<PartVision {...props} />)
  await selectFrame()
  let resolve!: (v: typeof answer) => void
  invoke.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  send()
  if (reason === 'cancel') click('取消标注')
  if (reason === 'revision') view.rerender(<PartVision {...props} revision={3} />)
  if (reason === 'revoke') view.rerender(<PartVision {...props} pet={{ ...pet, chat: { ...pet.chat, authorized: false } }} />)
  if (reason === 'unmount') view.unmount()
  expect(invoke).toHaveBeenLastCalledWith('cancel_part_vision', { token: 'once' })
  await act(async () => { resolve(answer) })
  expect(screen.queryByText(/加入编辑草稿/)).toBeNull()
  expect(onApply).not.toHaveBeenCalled()
})

it('drops a late local preview and never reuses a failed consent', async () => {
  const view = render(<PartVision {...props} />)
  let resolve!: (v: typeof preview) => void
  invoke.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  click(/第 2 帧/)
  click('本地预览')
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
  view.rerender(<PartVision {...props} revision={3} />)
  await act(async () => { resolve(preview) })
  expect(invoke).toHaveBeenLastCalledWith('cancel_part_vision', { token: 'once' })
  await selectFrame()
  invoke.mockRejectedValueOnce('timeout')
  send()
  await screen.findByText(/标注超时/)
  click('本地预览')
  const consent = await screen.findByText('确认仅发送本轮')
  expect(consent.hasAttribute('disabled')).toBe(true)
})
