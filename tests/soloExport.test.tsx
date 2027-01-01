// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { Workbench } from '../src/App'
import { packAdapter } from '../src/appearance/packAdapter'
import { ExportProgram } from '../src/solo/ExportDialog'
import type { IconChoice, Preview, Saved, Selection, SoloApi } from '../src/solo/export'
import { readSolo } from '../src/solo/manifest'
import { FairyStudio } from '../src/studio/Workbench'
import { studioApi } from '../src/studio/api'
import { defaultDialogue, defaultStudio, type Work } from '../src/studio/model'
import { useSpeech } from '../src/voice/speech'
import { defaultTts } from '../src/voice/tts'

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

const sample = readSolo(readFileSync('docs/solo.sample.json', 'utf8'))
const work: Work = { name: '小白', appearance: 'codex', id: 'work.124', packId: null, scale: 1,
  shortcuts: ['head'], dialogue: defaultDialogue() }
const icon = { token: 'selected', png: '', transparent: true }
const report = { sourceRevision: 'a', manifestDigest: 'b', missingOptional: ['systemVoice' as const], payloadBytes: 30 }
const saved: Saved = { path: 'D:\\分享\\桌面小白.exe', bytes: 12000000, signed: false, receipt: report }

function api(system = 'windows', arch = 'x64', suffix = '.exe') {
  return {
    template: vi.fn(async () => ({ system, arch, build: 1, bytes: 100, capabilities: ['play' as const] })),
    terms: vi.fn(async () => null), icon: vi.fn(async () => icon),
    review: vi.fn(async (input: Selection, _choice: IconChoice): Promise<Preview> => ({
      manifest: { ...sample, pet: { ...sample.pet, name: input.nickname }, program: input.program, edition: input.edition },
      modules: input.persona ? { 'persona.json': { style: '公开口吻' } } : {}, report,
      fileName: input.program + suffix, excluded: ['不含账号与私人资料'], icon,
    })),
    save: vi.fn<SoloApi['save']>(async () => saved), cancel: vi.fn(async () => {}), reveal: vi.fn(async () => {}),
  } satisfies SoloApi
}
function studio(solo: SoloApi) {
  return { ...studioApi, solo, listPacks: async () => [], listBooks: async () => [], loadBook: async () => null }
}
function BlankHouse({ solo }: { solo: SoloApi }) {
  const speech = useSpeech(false)
  return <FairyStudio studio={{ ...defaultStudio(), works: [work] }} pets={[]} api={studio(solo)}
    tts={defaultTts()} speech={speech} edit={vi.fn()} summon={vi.fn()} close={vi.fn()} />
}
const click = (text: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name: text })) })
const next = () => click('下一步')
const review = () => act(async () => { await vi.advanceTimersByTimeAsync(250) })
it.each([
  ['macos', 'arm64', '.app', 'WKWebView', '本机临时签名 · 未公证', '完整 .app'],
  ['linux', 'x64', '.AppImage', 'WebKitGTK', '未签名', '完整 AppImage'],
])('uses the %s template throughout review, save and sharing', async (system, arch, suffix, dependency, signature, share) => {
  const solo = api(system, arch, suffix)
  const name = '小白' + suffix
  solo.save.mockResolvedValueOnce({ ...saved, path: '/分享/' + name, signature: system === 'macos' ? 'adHoc' : undefined })
  render(<ExportProgram api={solo} item={work} kind="work" />)
  await click('导出独立程序')
  enter('程序名', name)
  await review()
  expect(screen.getByText(/去掉路径/)).toBeTruthy()
  expect(solo.review).not.toHaveBeenCalled()
  enter('程序名', '小白')
  await review()
  expect(screen.getByText('文件名 · ' + name)).toBeTruthy()
  await next()
  const dialog = modal().textContent!
  expect(dialog).toContain(dependency)
  expect(dialog).not.toMatch(/WebView2|\.exe|Windows/)
  await next()
  fireEvent.click(screen.getByLabelText(/我已核对/))
  await click('选择保存位置')
  expect(modal().textContent).toContain(signature)
  expect(modal().textContent).toContain(share)
  if (system === 'linux') {
    expect(dialog).toContain('Ubuntu 24.04')
    expect(modal().textContent).toContain('--appimage-extract-and-run')
    expect(modal().textContent).toContain('--solo-diagnose')
  }
  expect(modal().textContent).not.toContain('已公证')
})

it('blocks review for an unsupported host and template combination', async () => {
  const solo = api('macos', 'x64', '.app')
  render(<ExportProgram api={solo} item={work} kind="work" />)
  await click('导出独立程序')
  await review()
  expect(screen.getByText(/架构暂不支持/)).toBeTruthy()
  expect(screen.getByRole('button', { name: '下一步' }).hasAttribute('disabled')).toBe(true)
  expect(solo.review).not.toHaveBeenCalled()
})

const modal = () => screen.getByRole('dialog', { name: '导出独立程序' })
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('reloads a failed source portrait on preflight retry but not when editing fields', async () => {
  vi.stubGlobal('isTauri', true)
  const solo = api()
  solo.terms.mockRejectedValueOnce(new Error('无法读取文件'))
  const portrait = vi.spyOn(packAdapter, 'start')
    .mockImplementationOnce(ctx => {
      ctx.fail('无法读取文件')
      return { dispose: vi.fn() }
    })
    .mockImplementation(() => ({ dispose: vi.fn() }))
  try {
    const item = { ...work, packId: 'pack-portrait' }
    render(<ExportProgram api={solo} item={item} kind="work" />)
    await click('导出独立程序')
    expect(screen.getByRole('alert').textContent).toBe('无法读取文件')
    enter('程序名', '旅途中的小白')
    await review()
    expect(portrait).toHaveBeenCalledOnce()
    await click('重新预检')
    await review()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(portrait.mock.calls.map(([ctx]) => ctx.packId)).toEqual([item.packId, item.packId])
    expect(screen.getByText('文件名 · 旅途中的小白.exe')).toBeTruthy()
  } finally {
    portrait.mockRestore()
  }
})

it.each(['template', 'terms'] as const)('keeps a failed %s lookup retryable after edits and reviews the edited values', async lookup => {
  const solo = api()
  const message = lookup === 'template' ? '无法读取运行时模板' : '无法读取模型条款'
  solo[lookup].mockRejectedValueOnce(new Error(message))
  render(<ExportProgram api={solo} item={work} kind="work" />)
  await click('导出独立程序')
  expect(screen.getByRole('alert').textContent).toBe(message)
  enter('程序名', '桌面小白')
  enter('版本', '2.0.1')
  await review()
  expect(screen.queryByRole('alert')?.textContent).toBe(message)
  expect(screen.getByRole('button', { name: '下一步' }).hasAttribute('disabled')).toBe(true)
  expect(screen.getByRole('group', { name: '程序图标' }).hasAttribute('disabled')).toBe(true)
  expect(solo[lookup]).toHaveBeenCalledOnce()
  expect(solo.review).not.toHaveBeenCalled()

  await click('重新预检')
  await review()
  expect(solo.template).toHaveBeenCalledTimes(2)
  expect(solo.terms).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: '重新预检' })).toBeNull()
  expect(solo.review).toHaveBeenCalledOnce()
  expect(solo.review.mock.calls[0]?.[0]).toMatchObject({ program: '桌面小白', edition: '2.0.1' })
  await next()
  expect(screen.getByText('桌面小白.exe')).toBeTruthy()
  expect(solo.save).not.toHaveBeenCalled()
})

it('clears a failed preview on edit without reloading the template or terms', async () => {
  const solo = api()
  solo.review.mockRejectedValueOnce('程序名无效')
  render(<ExportProgram api={solo} item={work} kind="pet" />)
  await click('导出独立程序')
  await review()
  expect(screen.getByRole('alert').textContent).toBe('程序名无效')
  enter('程序名', '新名字')
  expect(screen.queryByRole('alert')).toBeNull()
  await review()
  expect(solo.review).toHaveBeenCalledTimes(2)
  expect(solo.template).toHaveBeenCalledOnce()
  expect(solo.terms).toHaveBeenCalledOnce()
  await next()
  expect(screen.getByText('新名字.exe')).toBeTruthy()
})

it('keeps browsing read-only and exports a same-name instance by its own id without invoking services', async () => {
  const offline = render(<Workbench />)
  expect(screen.getAllByText('导出独立程序').every(b => b.hasAttribute('disabled'))).toBe(true)
  expect(screen.getAllByText(/仅桌面版可导出/).length).toBeGreaterThan(0)
  offline.unmount()
  const solo = api()
  const host = { studio: studio(solo), list: async () => [], watch: async () => () => {}, show: vi.fn(), drag: vi.fn() }
  vi.stubGlobal('fetch', vi.fn())
  await act(async () => { render(<Workbench host={host} />) })
  const card = document.querySelector<HTMLElement>('[data-pet-id="codex"]')!
  await act(async () => { fireEvent.click(within(card).getByText('导出独立程序')) })
  await review()
  expect(within(modal()).getByText('codex')).toBeTruthy()
  expect(solo.review.mock.calls[0]?.[0].source).toEqual({ kind: 'pet', id: 'codex' })
  expect(host.show).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  fireEvent(modal(), new Event('cancel', { cancelable: true }))
  expect(solo.cancel).toHaveBeenCalledOnce()
})

it('requires a saved work and explicitly selects its persisted version even with zero pets', async () => {
  const solo = api()
  const blank = render(<ExportProgram api={solo} kind="work" />)
  expect(screen.getByText('导出独立程序').hasAttribute('disabled')).toBe(true)
  blank.unmount()
  await act(async () => { render(<BlankHouse solo={solo} />) })
  enter('作品名称', '修改草稿')
  await click('应用与导出')
  await click('导出独立程序')
  await review()
  expect(solo.review).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText(/仅使用上次保存/))
  await review()
  expect(solo.review.mock.calls[0]?.[0]).toMatchObject({ source: { kind: 'work', id: work.id }, nickname: '小白' })
  enter('版本', '1.2.9999999')
  expect(screen.getByText(/版本请填写三段数字/)).toBeTruthy()
  expect(screen.getByRole('button', { name: '下一步' }).hasAttribute('disabled')).toBe(true)
  enter('版本', '2.0.0')
  enter('程序名', '桌面小白')
  enter('精灵昵称', '团子')
  await click('选择本地 PNG')
  await review()
  expect(solo.review.mock.calls.at(-1)).toEqual([expect.objectContaining({ nickname: '团子', program: '桌面小白' }),
    { kind: 'local', token: icon.token }])
  await next()
  expect(screen.getByLabelText(/AI 桌宠/).hasAttribute('disabled')).toBe(true)
  expect(screen.getByText(/公开口吻/)).toBeTruthy()
  fireEvent.click(screen.getByLabelText('公开人设'))
  expect(screen.getByRole('button', { name: '下一步' }).hasAttribute('disabled')).toBe(true)
  await review()
  expect(screen.queryByText(/公开口吻/)).toBeNull()
  expect(screen.getByText(/不含账号/)).toBeTruthy()
  await next()
  fireEvent.click(screen.getByLabelText(/我已核对/))
  solo.save.mockResolvedValueOnce(null)
  await click('选择保存位置')
  expect(screen.getByText('已取消导出')).toBeTruthy()
  solo.save.mockRejectedValueOnce(new Error('同名文件已存在'))
  await click('选择保存位置')
  expect(screen.getByText('同名文件已存在')).toBeTruthy()
  let finish!: (value: Saved) => void
  solo.save.mockImplementationOnce((_approval, progress) => {
    progress('checking')
    return new Promise(resolve => { finish = resolve })
  })
  await click('选择保存位置')
  await click('选择保存位置')
  expect(screen.getByText('正在复核')).toBeTruthy()
  expect(solo.save).toHaveBeenCalledTimes(3)
  expect(solo.save.mock.calls.at(-1)?.[0]).toEqual({ sourceRevision: 'a', manifestDigest: 'b', accepted: ['systemVoice'] })
  await act(async () => finish(saved))
  expect(screen.getByText(saved.path)).toBeTruthy()
  expect(solo.reveal).not.toHaveBeenCalled()
  await click('打开所在目录')
  expect(solo.reveal).toHaveBeenCalledOnce()
})

it.each([1, 2, 3])('allows keyboard cancellation at step %i without creating a file', async step => {
  const solo = api()
  render(<ExportProgram api={solo} kind="pet" item={work} />)
  await click('导出独立程序')
  await review()
  for (let n = 1; n < step; n++) await next()
  fireEvent(modal(), new Event('cancel', { cancelable: true }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(solo.save).not.toHaveBeenCalled()
  expect(solo.cancel).toHaveBeenCalledOnce()
})

it('uses the selected copy of a duplicate name, cancels a write, and never opens the output', async () => {
  const solo = api()
  render(<>
    <ExportProgram api={solo} kind="pet" item={{ ...work, id: 'codex' }} />
    <ExportProgram api={solo} kind="pet" item={{ ...work, id: 'pet-second' }} />
  </>)
  await act(async () => { fireEvent.click(screen.getAllByText('导出独立程序')[1]!) })
  await review()
  expect(solo.review.mock.calls[0]?.[0].source.id).toBe('pet-second')
  await next()
  await next()
  fireEvent.click(screen.getByLabelText(/我已核对/))
  let aborted!: () => void
  solo.save.mockImplementationOnce((_request, progress) => {
    progress('writing')
    return new Promise((_resolve, reject) => { aborted = () => reject('已取消导出') })
  })
  solo.cancel.mockImplementationOnce(async () => aborted())
  await click('选择保存位置')
  expect(screen.getByText('正在写入')).toBeTruthy()
  await click('取消导出')
  expect(screen.getByText('已取消导出')).toBeTruthy()
  expect(solo.reveal).not.toHaveBeenCalled()
})

it('removes stale preflight results and requires rechecking after a source change', async () => {
  const solo = api()
  let release!: (preview: Preview) => void
  const old = await solo.review({ ...work, source: { kind: 'work', id: 'old' },
    nickname: '旧名', edition: '1.0.0', program: '旧名', persona: true, lines: true, audio: true, behavior: true,
  }, { kind: 'default' })
  solo.review.mockImplementationOnce(async () => new Promise(resolve => { release = resolve }))
  render(<ExportProgram api={solo} kind="work" item={work} />)
  await click('导出独立程序')
  await review()
  enter('程序名', '新名')
  await review()
  await act(async () => release(old))
  await next()
  expect(screen.getByText('新名.exe')).toBeTruthy()
  expect(screen.queryByText('旧名.exe')).toBeNull()
  await next()
  fireEvent.click(screen.getByLabelText(/我已核对/))
  solo.save.mockRejectedValueOnce('来源已更改，请重新预检。')
  await click('选择保存位置')
  await click('重新预检')
  await review()
  expect((screen.getByLabelText('程序名') as HTMLInputElement).value).toBe('新名')
  await next()
  await next()
  expect(screen.getByText('选择保存位置').hasAttribute('disabled')).toBe(true)
})

it('preflights a separate AI choice only on a template providing all of its services', async () => {
  const base = api()
  const solo: SoloApi = { ...base, template: async () => ({ ...await base.template(),
    capabilities: ['play', 'chat', 'memory', 'networkVoice'] }) }
  await act(async () => { render(<BlankHouse solo={solo} />) })
  await click('应用与导出')
  await click('导出独立程序')
  await review()
  await next()
  expect(screen.getByLabelText(/完整独立版/).hasAttribute('disabled')).toBe(true)
  const ai = screen.getByLabelText(/AI 桌宠/) as HTMLInputElement
  expect(ai.disabled).toBe(false)
  expect(ai.checked).toBe(false)
  fireEvent.click(ai)
  await review()
  expect(base.review.mock.calls.at(-1)?.[0].preset).toBe('ai')
  expect(base.save).not.toHaveBeenCalled()
})

it('preflights a full edition only with all receiver-side capabilities and no local grants', async () => {
  const base = api()
  const solo: SoloApi = { ...base, template: async () => ({ ...await base.template(),
    capabilities: ['play', 'chat', 'memory', 'networkVoice', 'follow', 'work', 'quota', 'autoStart'] }) }
  await act(async () => { render(<BlankHouse solo={solo} />) })
  await click('应用与导出')
  await click('导出独立程序')
  await review()
  await next()
  const control = screen.getByLabelText(/完整独立版/) as HTMLInputElement
  expect(control.disabled || control.checked).toBe(false)
  fireEvent.click(control)
  await review()
  const input = base.review.mock.calls.at(-1)?.[0]
  expect(input?.preset).toBe('full')
  expect(JSON.stringify(input)).not.toMatch(/workCode|programPath|accountRef|autostart|grants/i)
  expect(base.save).not.toHaveBeenCalled()
})

it.each(['pet', 'work'] as const)('reviews actual public lines from the %s source through final confirmation', async kind => {
  const solo = api()
  const base = solo.review.getMockImplementation()!
  solo.review.mockImplementation(async (input, choice) => {
    const preview = await base(input, choice)
    const rules = input.lines ? [
      { id: 'ear', partId: 'ear-left', gesture: 'tap', line: '耳尖收到一封信。' },
      { id: 'hold', partId: 'body', gesture: 'hold', lineId: 'hello' },
    ] : []
    preview.modules['appearance.json'] = { interactions: { rules } }
    if (input.lines && kind === 'work') {
      preview.modules['lines.json'] = { name: '晨间', lines: [{ id: 'hello', text: '早上好！', audio: 'clip.wav' }] }
      preview.modules['behavior.json'] = { events: { summon: { lineIds: ['hello'] } } }
      preview.modules['actions.json'] = { sources: { pack: { library: { composites: [
        { name: '点心', segments: [{ steps: [{ kind: 'dialogue', text: '好甜！' }] }] },
      ] } } } }
    }
    return preview
  })
  render(<ExportProgram api={solo} item={work} kind={kind} />)
  await click('导出独立程序')
  await review()
  await next()
  expect(solo.review.mock.calls.at(-1)?.[0].source).toEqual({ kind, id: work.id })
  const published = () => screen.getByRole('region', { name: '公开台词核对' }).textContent
  const first = published()
  expect(first).toContain('公开部位短句 1 句 · 部位台词引用 1 条')
  expect(first).toContain('ear-left · tap · 耳尖收到一封信。')
  expect(first).toContain('随形象素材分发')
  expect(first).toContain('单宠程序暂不支持这些部位手势')
  if (kind === 'work') {
    expect(first).toContain('台词库 1 句 · 1 句带原音')
    expect(first).toContain('body · hold · hello → 早上好！')
    expect(first).toContain('summon · hello → 早上好！')
    expect(first).toContain('点心 · 好甜！')
  } else {
    expect(first).toContain('台词库 0 句')
    expect(first).toContain('hello → 成品台词库没有此编号')
  }
  await next()
  expect(published()).toBe(first)
  fireEvent.click(screen.getByLabelText(/我已核对/))
  await click('上一步')
  fireEvent.click(screen.getByLabelText('台词'))
  expect(screen.queryByRole('region', { name: '公开台词核对' })).toBeNull()
  await review()
  expect(solo.review.mock.calls.at(-1)?.[0]).toMatchObject({ lines: false, audio: true })
  const stripped = published()
  expect(stripped).toContain('台词库 0 句 · 0 句带原音')
  expect(stripped).toContain('公开部位短句 0 句 · 部位台词引用 0 条')
  expect(modal().textContent).not.toMatch(/耳尖收到|hello|早上好|好甜|clip.wav/)
  await next()
  expect(published()).toBe(stripped)
  expect(screen.getByRole('button', { name: '选择保存位置' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByLabelText(/我已核对/))
  await click('选择保存位置')
  expect(solo.save).toHaveBeenCalledOnce()
})
