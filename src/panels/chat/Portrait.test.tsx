// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { canvasFrame, setFrame } from '../../appearance/frame'
import { drawActorFrame } from '../../appearance/actorFrame'
import { defaults } from '../../profiles/model'
import type { ChatApi } from './api'
import { defaultBinding } from './binding'
import { ChatPanel } from './ChatPanel'

const preview = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke: preview,
}))
vi.mock('../../appearance/Fairy', () => ({
  Fairy({ target, instanceId, onPaint, packId, onModelFailure, onNotice }: {
    onNotice?(message: string, phase?: 'loading' | 'ready'): void
    target: string; instanceId: string; packId?: string; onPaint?(canvas: HTMLCanvasElement): void; onModelFailure?(s: string): void
  }) {
    if (target !== 'portrait') return null
    return <div><b>私密工作提示</b><canvas ref={canvas => {
      if (!canvas) return
      if (packId === 'sample-glb') onNotice?.('模型准备中', 'loading')
      if (packId === 'warning') onNotice?.('已切换至替代形象')
      if (packId === 'broken') onModelFailure?.('模型失效')
      const frame = canvasFrame(canvas, canvas.getContext('2d')!)
      if (packId === 'video' || packId === 'bad-video') {
        canvas.dataset.owner = 'poster'
        setFrame(canvas, { ...frame, fallback: '静态图', placeholder: true })
        onPaint?.(canvas)
        onNotice?.('首帧检查', 'loading')
        if (packId === 'bad-video') {
          setFrame(canvas, { ...frame, fallback: '静态图', placeholder: false })
          onPaint?.(canvas)
          onNotice?.('已显示静态图')
          return
        }
      }
      canvas.dataset.owner = instanceId
      setFrame(canvas, packId === 'still' ? { ...frame, fallback: '静态图', flat: { stillAction: 'core:idle' } } : frame)
      onPaint?.(canvas)
      if (packId === 'video') onNotice?.('默认静音', 'ready')
    }} /></div>
  },
}))

const draw = vi.fn()
const sample = vi.fn()
const prefix = ['data:image/png', ';base64,'].join('')
beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  sample.mockReturnValue({ data: new Uint8ClampedArray([10, 20, 40, 255]) })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: draw, getImageData: sample,
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(prefix + 'Y2FudmFz')
  preview.mockResolvedValue({ png: 'Y2xlYW4=', token: 'once' })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

function setup(vision = true, solo = false) {
  const snapshot = defaults()
  snapshot.pets = snapshot.pets.map((p, i) => ({ ...p, name: '同名', packId: i ? 'sample-glb' : 'flat',
    chat: { ...defaultBinding(), mode: 'direct', serviceId: 'model', authorized: true } }))
  snapshot.chat = {
    revision: 1, defaultServiceId: null,
    services: [{ serviceId: 'model', revision: 4, targetRevision: 2, enabled: true, name: '视觉服务', protocol: 'openai',
      baseUrl: 'http://localhost/v1', auth: 'none', defaultModel: 'vision-1', vision }],
    targets: Object.fromEntries(snapshot.pets.map(p => [p.id, {
      kind: 'direct', revision: 2, enabled: true, serviceId: 'model', model: 'vision-1',
    }])),
  }
  const send = vi.fn<ChatApi['send']>(async (_, __, delta) => { delta('很好看') })
  const props = {
    pets: snapshot.pets, api: { send, cancel: vi.fn(async () => {}), reset: vi.fn(async () => {}) },
    focus: { petId: snapshot.pets[0]!.id, serial: 1 }, onClose: vi.fn(),
    modelSettings: { snapshot, preview: false, readOnly: false, save: vi.fn(async () => snapshot), solo },
  }
  return { ...render(<ChatPanel {...props} />), props, send }
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const grant = (index: number) => fireEvent.click(screen.getAllByRole('checkbox')[index]!)
const shot = () => act(async () => { click('本机拍照') })

it('previews only the chosen originals, allows removal and sends the normalized image exactly once', async () => {
  const { send, props } = setup()
  click('和伙伴合影')
  expect((screen.getByRole('button', { name: '本机拍照' }) as HTMLButtonElement).disabled).toBe(true)
  grant(0)
  grant(1)
  await shot()
  expect(draw.mock.calls.map(([node, x]) => [node.dataset.owner, x])).toEqual([['codex', 0], ['antigravity', 256]])
  expect(preview).toHaveBeenCalledWith('preview_photo', expect.objectContaining({
    photo: { png: 'Y2FudmFz', scope: { serviceRevision: 4, subjects: props.pets.slice(0, 2).map(p => ({
      petId: p.id, revision: p.revision, permitted: true,
    })) } },
  }))
  expect(send).not.toHaveBeenCalled()
  expect(screen.getByText(/localhost\/v1/)).toBeTruthy()
  expect(screen.getByText(/512 × 256/)).toBeTruthy()
  grant(1)
  expect(screen.queryByRole('img')).toBeNull()
  await shot()
  const photo = screen.getByRole('img') as HTMLImageElement
  expect(photo.src).toBe(prefix + 'Y2xlYW4=')
  expect(send).not.toHaveBeenCalled()
  fireEvent.load(photo)
  await act(async () => { click('确认发送本轮照片') })
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]![0]).toMatchObject({ omitMemory: true, petId: 'codex',
    photo: { token: 'once', png: 'Y2xlYW4=', confirmed: true } })
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.getByRole('log').textContent).not.toMatch(/私密工作提示|once|Y2xlYW4=/)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '继续' } })
  await act(async () => { click('发送') })
  expect(send.mock.calls[1]![0].photo).toBeUndefined()
})

it('waits for a model frame during loading and refuses an unapproved fallback', async () => {
  const { props, send, rerender } = setup()
  props.pets[0]!.packId = 'sample-glb'
  rerender(<ChatPanel {...props} />)
  click('看看我')
  grant(0)
  await shot()
  expect(screen.getByRole('img')).toBeTruthy()
  expect(preview).toHaveBeenCalledOnce()
  props.pets[0]!.packId = 'warning'
  rerender(<ChatPanel {...props} />)
  grant(0)
  await shot()
  expect(screen.getByRole('alert').textContent).toContain('已切换至替代形象')
  expect(screen.queryByRole('img')).toBeNull()
  expect(preview).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
})

it('takes a verified video frame once, skips its poster, and keeps a selected static original', async () => {
  const { props, send, rerender } = setup()
  props.pets[0]!.packId = 'video'
  props.pets[1]!.packId = 'still'
  rerender(<ChatPanel {...props} />)
  click('和伙伴合影')
  grant(0)
  grant(1)
  await shot()
  expect(draw.mock.calls.map(([node]) => node.dataset.owner)).toEqual(['codex', 'antigravity'])
  expect(screen.getByRole('img')).toBeTruthy()
  expect(preview).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
})

it('cannot normalize a temporary or rejected video poster as a portrait', async () => {
  const { props, send, rerender } = setup()
  props.pets[0]!.packId = 'bad-video'
  rerender(<ChatPanel {...props} />)
  click('看看我')
  grant(0)
  await shot()
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(screen.queryByRole('img')).toBeNull()
  expect(preview).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('cannot capture an uncommitted source, an invalid model or an empty actor', async () => {
  const canvas = document.createElement('canvas')
  expect(() => drawActorFrame(canvas.getContext('2d')!, canvas, 0, 0, 10, 10)).toThrow('失效')
  setFrame(canvas, canvasFrame(canvas, canvas.getContext('2d')!))
  expect(() => drawActorFrame(canvas.getContext('2d')!, canvas, 0, 0, 4097, 10)).toThrow('无效')
  const { props, send, rerender } = setup()
  click('看看我')
  grant(0)
  sample.mockReturnValueOnce({ data: new Uint8ClampedArray(4) })
  await shot()
  expect(screen.getByRole('alert').textContent).toContain('为空')
  props.pets[0]!.packId = 'broken'
  rerender(<ChatPanel {...props} />)
  grant(0)
  await shot()
  expect(screen.getByRole('alert').textContent).toContain('模型失效')
  expect(preview).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

it('releases covered house previews only while the portrait panel is open', async () => {
  const { props, rerender, unmount } = setup()
  const onPortraitOpen = vi.fn()
  rerender(<ChatPanel {...props} onPortraitOpen={onPortraitOpen} />)
  expect(onPortraitOpen).not.toHaveBeenCalled()
  click('看看我')
  grant(0)
  await shot()
  expect(onPortraitOpen.mock.calls).toEqual([[true]])
  click('取消')
  expect(onPortraitOpen.mock.calls).toEqual([[true], [false]])
  click('和伙伴合影')
  rerender(<ChatPanel {...props} onPortraitOpen={onPortraitOpen} focus={{ petId: props.pets[1]!.id, serial: 2 }} />)
  expect(onPortraitOpen.mock.calls.slice(2)).toEqual([[true], [false]])
  click('看看我')
  unmount()
  expect(onPortraitOpen.mock.calls.slice(4)).toEqual([[true], [false]])
})

it.each(['look', 'service', 'revoke', 'switch', 'cancel'])('retires the old picture on %s', async change => {
  const { props, rerender, send } = setup()
  click('看看我')
  grant(0)
  await shot()
  expect(screen.getByRole('img')).toBeTruthy()
  if (change === 'cancel') click('取消')
  if (change === 'look') props.pets[0]!.revision++
  if (change === 'service') props.modelSettings.snapshot.chat!.services[0]!.revision++
  if (change === 'revoke') props.pets[0]!.chat = { ...props.pets[0]!.chat!, authorized: false }
  if (change === 'switch') props.focus = { petId: props.pets[1]!.id, serial: 2 }
  rerender(<ChatPanel {...props} />)
  expect(screen.queryByRole('img')).toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it('keeps a text-only solo preview local and requires an explicit text send', async () => {
  const { send } = setup(false, true)
  expect(screen.queryByText('和伙伴合影')).toBeNull()
  click('看看我')
  grant(0)
  await shot()
  expect(screen.getByRole('img')).toBeTruthy()
  expect(screen.queryByText('确认发送本轮照片')).toBeNull()
  click('改写为纯文字草稿')
  expect(preview).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  await act(async () => { click('发送') })
  expect(send.mock.calls[0]![0].photo).toBeUndefined()
})

it('drops a late native preview after removal and never retries a refused image as text', async () => {
  const { send } = setup()
  let finish!: (value: { token: string; png: string }) => void
  preview.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  click('看看我')
  grant(0)
  await shot()
  grant(0)
  await act(async () => finish({ token: 'expired', png: 'YQ==' }))
  expect(screen.queryByRole('img')).toBeNull()
  expect(send).not.toHaveBeenCalled()
  grant(0)
  await shot()
  fireEvent.load(screen.getByRole('img'))
  send.mockRejectedValueOnce('protocol')
  await act(async () => { click('确认发送本轮照片') })
  expect(send).toHaveBeenCalledOnce()
  expect(screen.queryByText('重试')).toBeNull()
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.getByRole('log').textContent).toContain('服务返回格式错误')
})
