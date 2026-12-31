// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { InteractionKit } from './InteractionKit'
import { download } from './archive'
import { inspect } from './paint'

vi.mock('./archive', () => ({
  download: vi.fn(),
  utf8: (s: string) => new TextEncoder().encode(s),
}))
vi.mock('./paint', () => ({
  inspect: vi.fn(async (file: File) => ({ file, width: 14, height: 4 })),
  rasterize: async () => new Uint8Array([1, 2, 3]),
  preview: () => () => {},
  openFrames: (_canvas: unknown, _art: unknown, _report: unknown, ready: (draw: () => object) => void) => {
    ready(() => ({}))
    return () => {}
  },
}))
afterEach(() => { cleanup(); vi.clearAllMocks() })

const png = (key: string) => new File(['synthetic'], key + '.png')
const button = (name: string | RegExp) => screen.getByText(name, { selector: 'button' })
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}
it('requires confirmation, keeps facing variants independent, and supports replacing then undoing', async () => {
  const dirty = vi.fn()
  render(<InteractionKit onDirty={dirty} />)
  change('角色名称', '薄荷')
  fireEvent.change(screen.getByLabelText('批量选择 PNG / WebP'), {
    target: { files: [png('idle'), png('edge-peek-left'), png('land-soft'), png('extra')] },
  })
  expect(inspect).not.toHaveBeenCalled()
  expect(screen.getByText(/跳过 1 张/)).toBeDefined()
  fireEvent.click(screen.getByLabelText(/idle.png →/))
  fireEvent.click(screen.getByLabelText(/edge-peek-left.png →/))
  fireEvent.click(button('确认所选匹配'))
  await screen.findByText(/已绑定 2 张/)
  expect(inspect).toHaveBeenCalledTimes(2)
  expect(button(/侧身露头 · 右/).textContent).toContain('使用替代')
  fireEvent.click(button(/侧身露头 · 左/))
  fireEvent.click(button('允许镜像到右侧'))
  expect(button(/侧身露头 · 右/).textContent).toContain('静图')
  fireEvent.click(button('撤销上一步'))
  expect(button(/侧身露头 · 右/).textContent).toContain('使用替代')
  fireEvent.click(screen.getByLabelText('设置全包头部安全区'))
  change('区域宽度', '0.99')
  expect(screen.getByRole('alert').textContent).toContain('不能越界')
  change('区域宽度', '0.58')
  let complete!: () => void
  const saving = new Promise<'saved'>(resolve => { complete = () => resolve('saved') })
  vi.mocked(download).mockReturnValueOnce(saving)
  fireEvent.click(button('导出 v3 角色包'))
  await waitFor(() => expect(download).toHaveBeenCalledOnce())
  const [files] = vi.mocked(download).mock.calls[0]!
  const look = JSON.parse(new TextDecoder().decode(files.get('appearance.json') as Uint8Array))
  expect(look.regions).toEqual([{ id: 'head', x: .17, y: .15, width: .58, height: .56 }])
  expect(files.has('art/edge-peek-left.png')).toBe(true)
  expect(files.has('art/edge-peek-right.png')).toBe(false)
  expect(files.has('art/land-soft.png')).toBe(false)
  expect(dirty).toHaveBeenLastCalledWith(true)
  await act(async () => { complete(); await saving })
  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false))
})

it('edits a strip without altering another binding that reuses its pixels', async () => {
  render(<InteractionKit />)
  change('角色名称', '薄荷')
  fireEvent.change(screen.getByLabelText('选择待机图片'), { target: { files: [png('portrait')] } })
  await screen.findByText(/portrait.png/)
  fireEvent.click(button(/轻落地/))
  fireEvent.change(screen.getByLabelText('选择轻落地图片'), { target: { files: [png('fall')] } })
  await screen.findByText(/fall.png/)
  fireEvent.click(screen.getByLabelText('按精灵图划分帧段'))
  change('列数', '7')
  change('行数', '2')
  change('末帧', '5')
  change('帧/秒', '20')
  fireEvent.click(screen.getByLabelText('添加接点'))
  fireEvent.click(button(/重落地/))
  change('复用其他动作的图和帧段', 'interaction:land-soft')
  change('末帧', '13')
  change('首帧', '6')
  expect(screen.getByText(/接点编号须/)).toBeDefined()
  change('接点帧', '6')
  fireEvent.click(button('导出 v3 角色包'))
  await waitFor(() => expect(download).toHaveBeenCalledOnce())
  const [files] = vi.mocked(download).mock.calls[0]!
  const bindings = JSON.parse(new TextDecoder().decode(files.get('bindings.json') as Uint8Array))
  expect(bindings['interaction:land-soft'][0]).toMatchObject({ firstFrame: 0, lastFrame: 5, markers: [{ atMs: 0 }] })
  expect(bindings['interaction:land-hard'][0]).toMatchObject({ firstFrame: 6, lastFrame: 13, markers: [{ atMs: 300 }] })
})

it('binds a part once, copies to an explicit pose, and limits changes to the selected playback frame', async () => {
  vi.mocked(download).mockResolvedValueOnce('saved')
  render(<InteractionKit />)
  change('角色名称', '短帧')
  fireEvent.change(screen.getByLabelText('选择待机图片'), { target: { files: [png('stand')] } })
  await screen.findByText(/stand.png/)
  fireEvent.click(screen.getByLabelText(/逐帧标定/))
  fireEvent.click(button('新增热区'))
  change('标准部位', 'ear-left')
  fireEvent.click(screen.getByLabelText('锁定热区'))
  fireEvent.click(button('撤销上一步'))
  expect((screen.getByLabelText('锁定热区') as HTMLInputElement).checked).toBe(false)
  fireEvent.click(button('重做上一步'))
  expect((screen.getByLabelText('锁定热区') as HTMLInputElement).checked).toBe(true)
  fireEvent.click(button(/轻落地/))
  change('复用其他动作的图和帧段', 'core:idle')
  expect(screen.getByLabelText(/逐帧标定局部热区（0）/)).toBeTruthy()
  fireEvent.click(screen.getByLabelText('按精灵图划分帧段'))
  change('列数', '7')
  change('原画顺序与停留（可选）', '2×2 5')
  fireEvent.click(button(/^待机/))
  fireEvent.click(screen.getByLabelText(/逐帧标定/))
  change('复制到其他姿势', 'interaction:land-soft')
  fireEvent.click(button('复制到该姿势的首帧'))
  fireEvent.click(button(/轻落地/))
  fireEvent.click(screen.getByLabelText(/逐帧标定/))
  expect((screen.getByLabelText('锁定热区') as HTMLInputElement).checked).toBe(false)
  expect((screen.getByLabelText('标准部位') as HTMLSelectElement).value).toBe('ear-left')
  change('跳到原画的首次播放', '5')
  expect(screen.getByLabelText('播放帧 2 · 原画 5')).toBeTruthy()
  expect(screen.getByText(/选中项不含当前帧/)).toBeTruthy()
  fireEvent.click(button('前一帧'))
  expect(screen.getByLabelText('播放帧 1 · 原画 2')).toBeTruthy()
  fireEvent.click(button('复制到当前帧'))
  change('优先级', '42')
  fireEvent.click(button('导出 v3 角色包'))
  await waitFor(() => expect(download).toHaveBeenCalledOnce())
  const files = vi.mocked(download).mock.calls[0]![0]
  const look = JSON.parse(new TextDecoder().decode(files.get('appearance.json') as Uint8Array))
  expect(look.hotspots).toMatchObject([
    { id: 'idle-1', action: 'core:idle', priority: 0 },
    { action: 'interaction:land-soft', firstFrame: 0, lastFrame: 0, priority: 0 },
    { action: 'interaction:land-soft', firstFrame: 1, lastFrame: 1, priority: 42 },
  ])
  expect(Object.values(look.interactions.zones)).toEqual(['ear-left', 'ear-left', 'ear-left'])
})

it('keeps the draft dirty after a cancelled save or a collision until a retry succeeds', async () => {
  const dirty = vi.fn()
  vi.mocked(download).mockResolvedValueOnce('cancelled')
    .mockRejectedValueOnce('保存失败，请选择未使用的文件名。').mockResolvedValueOnce('saved')
  render(<InteractionKit onDirty={dirty} />)
  change('角色名称', '薄荷')
  fireEvent.change(screen.getByLabelText('选择待机图片'), { target: { files: [png('portrait')] } })
  await screen.findByText(/portrait.png/)
  const save = button('导出 v3 角色包')
  fireEvent.click(save)
  await screen.findByText(/已取消保存/)
  expect(dirty).toHaveBeenLastCalledWith(true)
  fireEvent.click(save)
  await screen.findByText(/未使用的文件名/)
  expect(dirty).toHaveBeenLastCalledWith(true)
  expect(screen.getByDisplayValue('薄荷')).toBeDefined()
  fireEvent.click(save)
  await screen.findByText(/已保存 ZIP/)
  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false))
})

it('edits and undoes an idle hotspot, steps a virtual clock, and exports no rehearsal state', async () => {
  vi.mocked(download).mockResolvedValueOnce('saved')
  const { unmount } = render(<InteractionKit />)
  change('角色名称', '小叶')
  fireEvent.change(screen.getByLabelText('选择待机图片'), { target: { files: [png('portrait')] } })
  await screen.findByText(/portrait.png/)
  fireEvent.click(screen.getByLabelText(/逐帧标定/))
  fireEvent.click(button('新增热区'))
  change('热区编号', 'leaf')
  change('优先级', '9')
  fireEvent.click(button('撤销上一步'))
  expect((screen.getByLabelText('优先级') as HTMLInputElement).value).toBe('0')
  change('手势脚本', 'offer')
  fireEvent.click(button('下一步'))
  expect(screen.getByText(/等待接收时段/)).toBeTruthy()
  fireEvent.click(button('导出 v3 角色包'))
  await waitFor(() => expect(download).toHaveBeenCalledOnce())
  const [files] = vi.mocked(download).mock.calls[0]!
  const source = new TextDecoder().decode(files.get('appearance.json') as Uint8Array)
  expect(JSON.parse(source).hotspots[0]).toMatchObject({ action: 'core:idle', id: 'leaf', priority: 0 })
  expect(source).not.toMatch(/portrait|offer|等待/)
  await screen.findByText(/已保存 ZIP/)
  vi.useFakeTimers()
  try {
    fireEvent.click(button('播放手势'))
    act(() => vi.advanceTimersByTime(400))
    expect(screen.getByText(/未设置道具热区/)).toBeTruthy()
    expect(screen.getByText(/800 毫秒 · 待机 · 接收时段/)).toBeTruthy()
    expect(screen.queryByText(/可签收/)).toBeNull()
    fireEvent.click(button('暂停试演'))
    act(() => vi.advanceTimersByTime(6000))
    expect(screen.getByText(/800 毫秒 · 待机 · 接收时段/)).toBeTruthy()
    fireEvent.click(button('播放手势'))
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it.each([['轻落地', 0], ['递包裹', 1]] as const)('places the first %s contact on the compiled timeline', async (name, frame) => {
  render(<InteractionKit />)
  if (name === '递包裹') fireEvent.click(screen.getByLabelText('双宠交接'))
  fireEvent.click(button(new RegExp(name)))
  fireEvent.change(screen.getByLabelText('选择' + name + '图片'), { target: { files: [png('cut')] } })
  await screen.findByText(/cut.png/)
  fireEvent.click(screen.getByLabelText('按精灵图划分帧段'))
  change('列数', '7')
  change('首帧', '5')
  expect(screen.getByText(/接点按原图帧号定位/)).toBeTruthy()
  change('原画顺序与停留（可选）', '5×2 6')
  expect(screen.getByText(/接点按编排后的播放帧号（0–2）定位/)).toBeTruthy()
  fireEvent.click(screen.getByLabelText('添加接点'))
  const marker = screen.getByLabelText('接点帧') as HTMLInputElement
  expect([marker.min, marker.valueAsNumber, marker.max]).toEqual(['0', frame, '2'])
  expect(screen.queryByText(/接点编号须/)).toBeNull()
})

it('shows progress and keeps the edited draft after an active export is cancelled', async () => {
  const dirty = vi.fn()
  render(<InteractionKit onDirty={dirty} />)
  change('角色名称', '合成样例')
  fireEvent.change(screen.getByLabelText('选择待机图片'), { target: { files: [png('idle')] } })
  await waitFor(() => expect(button('导出 v3 角色包').hasAttribute('disabled')).toBe(false))
  vi.mocked(download).mockImplementationOnce(async (_, __, signal, progress) => {
    progress?.(1, 4)
    return new Promise(resolve => signal!.addEventListener('abort', () => resolve('cancelled')))
  })
  fireEvent.click(button('导出 v3 角色包'))
  const bar = await screen.findByRole('progressbar')
  await waitFor(() => expect(bar.getAttribute('value')).toBe('25'))
  fireEvent.click(button('取消导出'))
  await screen.findByText(/已取消保存/)
  expect(dirty).toHaveBeenLastCalledWith(true)
  expect(screen.queryByRole('progressbar')).toBeNull()
})
