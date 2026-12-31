// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { abilityFor, standard, type Config, type Settings } from './model'
import { DesktopLifeSettings, PetLifeSettings } from './Settings'

vi.mock('../appearance/Fairy', () => ({ Fairy: () => null }))

afterEach(() => { cleanup(); vi.useRealTimers() })

const pets = defaults().pets
function settings(): Settings {
  return {
    storage: true,
    config: {
      revision: 3, mode: 'off', memory: false, reduced: false, experimental: false,
      pauseUntil: 0, pets: {}, abilities: {}, exclusions: [],
    },
    pairs: [{ a: pets[1]!.id, b: pets[0]!.id, score: 5, paused: false, recent: ['mimic', 'paper'] }],
  }
}
function setup() {
  const value = settings()
  const save = vi.fn(async (_config: Config) => {})
  const pair = vi.fn(async (_a: string, _b: string, _action: string) => {})
  const props = { value, pets, save, pair }
  const ui = render(<DesktopLifeSettings {...props} />)
  return {
    save, pair, value, rerender: (next: Partial<Settings>) =>
      ui.rerender(<DesktopLifeSettings {...props} value={{ ...value, ...next }} />),
  }
}
const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const click = (name: string) => fireEvent.click(screen.getByText(name))
const submit = async () => { await act(async () => { click('保存互动设置') }) }
const savePet = async () => { await act(async () => { click('保存互动偏好') }) }

it('shows paired frame skew separately from partials and refreshes without saving a draft', async () => {
  const save = vi.fn(), refreshTimings = vi.fn(async () => {})
  const timings = { paired: 2, unpaired: 1, p50: 16, p95: 23, max: 23,
    last: { planned: 5500, frames: [5540, 5517] as [number, number], skew: 23 } }
  const props = { pets, save, pair: vi.fn(), refreshTimings }
  const view = render(<DesktopLifeSettings {...props} value={{ ...settings(), timings }} />)
  click('跨窗起播偏差 · 2 段')
  expect(screen.getByText(/中位数 16 ms · P95 23 ms/)).toBeTruthy()
  expect(screen.getByText(/5540 和 5517 ms/)).toBeTruthy()
  expect(screen.getByText(/1 段只有单窗回报/)).toBeTruthy()
  pick('社交频率', 'lively')
  click('刷新起播统计')
  expect(refreshTimings).toHaveBeenCalledOnce()
  view.rerender(<DesktopLifeSettings {...props} value={{ ...settings(), timings: { ...timings, last: null, paired: 0 } }} />)
  expect((screen.getByLabelText('社交频率') as HTMLSelectElement).value).toBe('lively')
  expect(screen.getByText(/小屋预演不会产生记录/)).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
})

function setupPet() {
  const value = settings()
  const pet = pets[1]!
  const save = vi.fn(async (_config: Config) => {})
  const onPending = vi.fn(), onBusy = vi.fn(), onSubmit = vi.fn()
  let area: 'user' | 'social' = 'user'
  type Options = { readOnly?: boolean; desktopRhythm?: boolean }
  const view = (config: Config, current = pet, { readOnly, desktopRhythm }: Options = {}) => <form onSubmit={e => { e.preventDefault(); onSubmit() }}>
    <fieldset>
      <PetLifeSettings pet={current} value={{ ...value, config, desktopRhythm }} readOnly={readOnly}
        save={save} onPending={onPending} onBusy={onBusy}>
        {(user, social) => area === 'user' ? user : social}
      </PetLifeSettings>
    </fieldset>
  </form>
  let args: Parameters<typeof view> = [value.config]
  const ui = render(view(...args))
  return { pet, value, save, onPending, onBusy, onSubmit,
    switchTo(page: typeof area) {
      area = page
      ui.rerender(view(...args))
    },
    rerender(...next: Parameters<typeof view>) {
      args = next
      ui.rerender(view(...args))
    },
  }
}

it('saves only the selected pet’s preferences, without submitting the enclosing profile form', async () => {
  const { pet, value, save, onPending, onBusy, onSubmit, rerender, switchTo } = setupPet()
  const other = pets[0]!
  const prefs = { ...standard, respond: false, caress: true }
  const config: Config = {
    ...value.config, memory: true, exclusions: [[10, 20, 30, 40]], abilities: { [other.id]: abilityFor(other) },
    pets: { [other.id]: { ...standard, fixed: true }, [pet.id]: prefs },
  }
  rerender(config, { ...pet, name: other.name })
  expect(screen.queryByLabelText('社交频率')).toBeNull()
  expect(screen.queryByLabelText('精灵偏好')).toBeNull()
  expect(screen.queryByLabelText('在 Windows 桌面估算打字节奏')).toBeNull()
  switchTo('social')
  pick('性格', 'shy')
  click('自主散步与短访')
  switchTo('user')
  click('注视鼠标')
  expect(onPending.mock.calls).toEqual([[undefined], ['social'], ['user']])
  await savePet()
  expect(save).toHaveBeenCalledExactlyOnceWith({
    ...config, pets: { ...config.pets, [pet.id]: { ...prefs, temperament: 'shy', wander: true, gaze: true } },
  })
  expect(onSubmit).not.toHaveBeenCalled()
  expect(onBusy.mock.calls).toEqual([[true], [false]])
  expect(onPending).toHaveBeenLastCalledWith(undefined)
})

it('keeps a failed draft, blocks stale writes and reloads updated preferences on discard', async () => {
  const { pet, value, save, onPending, onSubmit, rerender } = setupPet()
  click('跟着敲键盘')
  save.mockRejectedValueOnce(new Error('local'))
  await savePet()
  expect(screen.getByRole('alert').textContent).toContain('草稿已保留')
  rerender({ ...value.config, revision: 4, pets: { [pet.id]: { ...standard, gaze: true } } })
  expect(screen.getByLabelText<HTMLInputElement>('跟着敲键盘').checked).toBe(true)
  expect(screen.getByRole('alert').textContent).toContain('别处更新')
  click('保存互动偏好')
  expect(save).toHaveBeenCalledOnce()
  click('放弃草稿并载入最新偏好')
  expect(screen.getByLabelText<HTMLInputElement>('注视鼠标').checked).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>('跟着敲键盘').checked).toBe(false)
  expect(onPending).toHaveBeenLastCalledWith(undefined)
  expect(onSubmit).not.toHaveBeenCalled()
})

it('clears dirty state when edits are reversed and never carries drafts to another pet', () => {
  const { value, save, onPending, rerender, switchTo } = setupPet()
  switchTo('social')
  click('固定位置')
  click('固定位置')
  expect(onPending).toHaveBeenLastCalledWith(undefined)
  switchTo('user')
  click('长拖时偶尔挣脱')
  rerender(value.config, pets[0]!)
  expect(screen.getByLabelText<HTMLInputElement>('长拖时偶尔挣脱').checked).toBe(false)
  click('保存互动偏好')
  expect(save).not.toHaveBeenCalled()
  expect(onPending).toHaveBeenLastCalledWith(undefined)
})

it('keeps global controls and partner management separate from per-pet preferences and anchors', async () => {
  const { save, value, rerender } = setup()
  const pet = pets[1]!
  const config = {
    ...value.config, pets: { [pet.id]: { ...standard, gaze: true } },
    abilities: { [pet.id]: { ...abilityFor(pet), flies: true } },
  }
  rerender({ config, desktopRhythm: true })
  for (const name of ['精灵偏好', '性格', '注视鼠标', '编辑形象能力与接点', '在 Windows 桌面估算打字节奏']) {
    expect(screen.queryByText(name)).toBeNull()
  }
  expect(screen.getByLabelText('选择精灵')).toBeTruthy()
  expect(screen.getByLabelText('选择伙伴')).toBeTruthy()
  pick('社交频率', 'daily')
  click('在本机记住共同经历')
  click('低空搭乘实验')
  await submit()
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...config, mode: 'daily', memory: true, experimental: true })
})

it('saves preferences and anchors together for one pet without granting other permissions', async () => {
  const { pet, save, value, onSubmit, rerender, switchTo } = setupPet()
  switchTo('social')
  const other = pets[0]!
  const config: Config = {
    ...value.config, mode: 'daily', experimental: true, exclusions: [[10, 10, 80, 90]],
    pets: { [other.id]: { ...standard, typing: true } },
    abilities: { [other.id]: abilityFor(other), [pet.id]: { ...abilityFor(pet), y: .3 } },
  }
  rerender(config)
  expect(screen.queryByText('会飞')).toBeNull()
  pick('性格', 'brave')
  click('编辑形象能力与接点')
  expect(screen.getByText(/已保存的形象/)).toBeTruthy()
  click('会飞')
  pick('二维横向', '0.7')
  pick('承重等级', '2')
  click('收起形象能力与接点')
  switchTo('user')
  click('鼠标靠近时偶尔躲开')
  click('长拖时偶尔挣脱')
  await savePet()
  expect(save).toHaveBeenCalledExactlyOnceWith({
    ...config,
    abilities: { ...config.abilities, [pet.id]: { ...abilityFor(pet), y: .3, flies: true, x: .7, capacity: 2 } },
    pets: { ...config.pets, [pet.id]: { ...standard, flee: true, escape: true, temperament: 'brave' } },
  })
  expect(onSubmit).not.toHaveBeenCalled()
  expect(config.abilities[pet.id]!.flies).toBe(false)
})

it('validates anchor node bytes even when collapsed and retries without creating default preferences', async () => {
  const { pet, save, value, onPending, onSubmit, rerender, switchTo } = setupPet()
  switchTo('social')
  click('编辑形象能力与接点')
  click('会飞')
  click('会飞')
  expect(onPending).toHaveBeenLastCalledWith(undefined)
  pick('三维节点名', '点'.repeat(33))
  click('收起形象能力与接点')
  expect(screen.getByRole('alert').textContent).toContain('96 个 UTF-8 字节')
  click('保存互动偏好')
  expect(save).not.toHaveBeenCalled()
  click('编辑形象能力与接点')
  const node = '点'.repeat(32)
  pick('三维节点名', node)
  expect(fireEvent.keyDown(screen.getByLabelText('三维节点名'), { key: 'Enter' })).toBe(false)
  save.mockRejectedValueOnce(new Error('local'))
  await savePet()
  expect(screen.getByRole('alert').textContent).toContain('草稿已保留')
  rerender(value.config, pet, { readOnly: true })
  expect(screen.getByLabelText('三维节点名').matches(':disabled')).toBe(true)
  click('保存互动偏好')
  expect(save).toHaveBeenCalledOnce()
  rerender(value.config)
  expect(screen.getByLabelText<HTMLInputElement>('三维节点名').value).toBe(node)
  await savePet()
  expect(save).toHaveBeenLastCalledWith({
    ...value.config, abilities: { [pet.id]: { ...abilityFor(pet), node } },
  })
  expect(onSubmit).not.toHaveBeenCalled()
  expect(onPending).toHaveBeenLastCalledWith(undefined)
})

it('blocks drafts for a changed look or a newer revision and restarts from the saved look', async () => {
  const { pet, value, save, rerender, switchTo } = setupPet()
  switchTo('social')
  const config = { ...value.config, abilities: { [pet.id]: { ...abilityFor(pet), flies: true, capacity: 3 } } }
  rerender(config)
  click('编辑形象能力与接点')
  pick('二维纵向', '0.65')
  const next = { ...pet, packId: 'another-look' }
  rerender(config, next)
  click('保存互动偏好')
  expect(save).not.toHaveBeenCalled()
  click('放弃草稿并载入最新偏好')
  expect(screen.getByText(/原接点失效/)).toBeTruthy()
  expect(screen.getByLabelText<HTMLInputElement>('会飞').checked).toBe(false)
  pick('搭乘重量', '2')
  const latest = { ...config, revision: 4 }
  rerender(latest, next)
  click('保存互动偏好')
  expect(save).not.toHaveBeenCalled()
  click('放弃草稿并载入最新偏好')
  pick('搭乘重量', '1')
  await savePet()
  expect(save).toHaveBeenCalledExactlyOnceWith({
    ...latest, abilities: { [pet.id]: { ...abilityFor(next), mass: 1 } },
  })
})

it('validates work-area coordinates and preserves the draft after a failed save or external edit', async () => {
  const { save, value, rerender } = setup()
  fireEvent.click(screen.getByText(/活动禁区/))
  click('添加禁区')
  pick('禁区 1 宽度', '0')
  await submit()
  expect(save).not.toHaveBeenCalled()
  pick('禁区 1 宽度', '80')
  pick('禁区 1 左边距', '5')
  save.mockRejectedValueOnce(new Error('local'))
  await submit()
  expect(save).toHaveBeenCalledWith({ ...value.config, exclusions: [[5, 0, 80, 120]] })
  expect(screen.getByRole('alert').textContent).toContain('未能应用')
  rerender({ config: { ...value.config, revision: 4 } })
  expect(screen.getByLabelText<HTMLInputElement>('禁区 1 宽度').value).toBe('80')
  await submit()
  expect(save).toHaveBeenCalledOnce()
  click('放弃更改并载入最新设置')
  expect(screen.queryByLabelText('禁区 1 宽度')).toBeNull()
})

it('pauses for 30 minutes in Unix seconds and restores the control when the deadline passes', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  const { save, value, rerender } = setup()
  await act(async () => { click('全部暂停 30 分钟') })
  const paused = { ...value.config, pauseUntil: 1_800_001_800 }
  expect(save).toHaveBeenCalledWith(paused)
  rerender({ config: paused })
  expect(screen.getByText('恢复互动')).toBeTruthy()
  act(() => vi.advanceTimersByTime(1_801_000))
  expect(screen.getByText('全部暂停 30 分钟')).toBeTruthy()
})

it('shows reverse pair history, requires explicit clearing and handles unavailable storage', async () => {
  const { pair, value, rerender } = setup()
  expect(screen.getByText('熟悉 · 5 / 6')).toBeTruthy()
  expect(screen.getByText(/模仿、传纸团/)).toBeTruthy()
  await act(async () => { click('暂停这对') })
  expect(pair).toHaveBeenLastCalledWith(pets[0]!.id, pets[1]!.id, 'pause')
  rerender({ pairs: [{ ...value.pairs[0]!, paused: true }] })
  await act(async () => { click('恢复这对') })
  expect(pair).toHaveBeenLastCalledWith(pets[0]!.id, pets[1]!.id, 'resume')
  click('清除这对记录')
  expect(pair).toHaveBeenCalledTimes(2)
  await act(async () => { click('确认清除') })
  expect(pair).toHaveBeenLastCalledWith(pets[0]!.id, pets[1]!.id, 'clear')
  rerender({ storage: false })
  expect(screen.queryByText('清除这对记录')).toBeNull()
  expect(screen.getByText(/关系列表暂不可用/)).toBeTruthy()
})

it('offers desktop rhythm only with Windows support, independently of local typing and other pets', async () => {
  const { save, pet, value, rerender } = setupPet()
  const name = '在 Windows 桌面估算打字节奏'
  expect(screen.queryByLabelText(name)).toBeNull()
  rerender(value.config, pet, { desktopRhythm: false })
  expect(screen.queryByLabelText(name)).toBeNull()
  rerender(value.config, pet, { desktopRhythm: true })
  expect(screen.getByLabelText<HTMLInputElement>(name).checked).toBe(false)
  expect(screen.getByText(/滚动滚轮、点击鼠标也可能触发/)).toBeTruthy()
  click(name)
  expect(screen.getByLabelText<HTMLInputElement>('跟着敲键盘').checked).toBe(false)
  await savePet()
  const config = save.mock.calls[0]![0]
  expect(config.pets).toEqual({ [pet.id]: { ...standard, desktopRhythm: true } })
  rerender(config, pets[0]!, { desktopRhythm: true })
  expect(screen.getByLabelText<HTMLInputElement>(name).checked).toBe(false)
})

it('shows the first successful handoff with its original roles after changing the selected pet', () => {
  const { value, rerender } = setup()
  const record = value.pairs[0]!
  rerender({ pairs: [{ ...record, cards: [{ day: 20261229, event: 'paper', reversed: true }] }] })
  click('伙伴纪念卡 · 1 张')
  expect(screen.getByText('2026.12.29 · 第一次传纸团')).toBeTruthy()
  const text = pets[1]!.name + ' 接住了 ' + pets[0]!.name + ' 的纸团'
  expect(screen.getByText(text)).toBeTruthy()
  pick('选择精灵', pets[1]!.id)
  expect(screen.getByText(text)).toBeTruthy()
  rerender({ pairs: [] })
  expect(screen.queryByText(text)).toBeNull()
})

it.each([['轻抚与挠痒', 'caress'], ['围观时会争宠', 'affection']])(
  'opts into %s independently of gaze and movement on just one card', async (label, field) => {
    const { pet, save, rerender, switchTo } = setupPet()
    if (field === 'affection') switchTo('social')
    expect(screen.getByLabelText<HTMLInputElement>(label).checked).toBe(false)
    click(label)
    await savePet()
    const config = save.mock.calls[0]![0]
    expect(config.pets).toEqual({ [pet.id]: { ...standard, [field]: true } })
    rerender(config, pets[0]!)
    expect(screen.getByLabelText<HTMLInputElement>(label).checked).toBe(false)
  },
)

it.each([[false, false], [true, false], [false, true], [true, true]])(
  'keeps window following (%s) independent of autonomous walking (%s) in legacy preferences',
  async (follow, walk) => {
    const { pet, save, onSubmit } = setupPet()
    click('窗口地形 · Windows')
    click('允许停在窗沿')
    const checked = (name: string) => (screen.getByLabelText(name) as HTMLInputElement).checked
    expect(checked('沿窗自主行走')).toBe(false)
    if (follow) click('跟随窗口移动')
    if (walk) click('沿窗自主行走')
    pick('模拟支撑', 'bottom')
    pick('模拟姿势', 'sit')
    pick('模拟沿窗位置', '24')
    expect(checked('跟随窗口移动')).toBe(follow)
    expect(checked('沿窗自主行走')).toBe(walk)
    await savePet()
    const updated = save.mock.calls[0]![0].pets[pet.id]!
    expect(!!updated.followEdge).toBe(follow)
    expect(!!updated.walkEdge).toBe(walk)
    expect(updated.perch).toBe(true)
    expect(onSubmit).not.toHaveBeenCalled()
  })

it('previews a zero reading locally and stores only the selected pet’s opt-in', async () => {
  const { pet, save, switchTo } = setupPet()
  const pin = screen.getByLabelText('固定额度条参与互动') as HTMLInputElement
  expect(pin.checked).toBe(false)
  click('固定额度条 · 静音预演')
  expect(screen.getByText(/余 0%/)).toBeTruthy()
  click('从下撞击')
  expect(screen.getByText(/反弹一次/)).toBeTruthy()
  click('撤销授权')
  expect(screen.queryByText(/余 0%/)).toBeNull()
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(pin)
  click('打盹时显示睡窝')
  await savePet()
  expect(save.mock.calls[0]?.[0].pets[pet.id]).toMatchObject({ pinQuota: true, sleepNest: true, goodnight: false })
  switchTo('social')
  expect(screen.getByLabelText('和伙伴道晚安')).toBeTruthy()
})

it('persists a quick-throw wall policy per pet independently of gravity presets', async () => {
  const { pet, value, save, rerender } = setupPet()
  expect(screen.queryByLabelText('抛到屏幕侧边时')).toBeNull()
  click('重力与抛掷')
  expect((screen.getByLabelText('抛到屏幕侧边时') as HTMLSelectElement).value).toBe('bounce')
  pick('抛到屏幕侧边时', 'peek')
  pick('抛掷预设', 'spring')
  await savePet()
  const saved = save.mock.calls[0]![0]
  expect(saved.pets[pet.id]).toMatchObject({ gravity: true, sideImpact: 'peek', physics: 'spring' })
  rerender({ ...saved, revision: value.config.revision + 1 }, pets[0])
  click('重力与抛掷')
  expect((screen.getByLabelText('抛到屏幕侧边时') as HTMLSelectElement).value).toBe('bounce')
  pick('抛到屏幕侧边时', 'stop')
  await savePet()
  const current = save.mock.calls[1]![0]
  expect(current.pets[pet.id]).toEqual(saved.pets[pet.id])
  expect(current.pets[pets[0]!.id]?.sideImpact).toBe('stop')
})
