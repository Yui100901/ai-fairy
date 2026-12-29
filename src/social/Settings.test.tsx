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

function setupPet() {
  const value = settings()
  const pet = pets[1]!
  const save = vi.fn(async (_config: Config) => {})
  const onDirty = vi.fn(), onBusy = vi.fn(), onSubmit = vi.fn()
  const view = (config: Config, current = pet) => <form onSubmit={e => { e.preventDefault(); onSubmit() }}>
    <fieldset>
      <PetLifeSettings pet={current} value={{ ...value, config }} save={save} onDirty={onDirty} onBusy={onBusy} />
    </fieldset>
  </form>
  const ui = render(view(value.config))
  return { pet, value, save, onDirty, onBusy, onSubmit, rerender: (config: Config, current = pet) =>
    ui.rerender(view(config, current)) }
}

it('saves only the selected pet’s preferences, without submitting the enclosing profile form', async () => {
  const { pet, value, save, onDirty, onBusy, onSubmit, rerender } = setupPet()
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
  pick('性格', 'shy')
  click('自主散步与短访')
  click('注视鼠标')
  expect(onDirty.mock.calls).toEqual([[false], [true]])
  await act(async () => { click('保存互动偏好') })
  expect(save).toHaveBeenCalledExactlyOnceWith({
    ...config, pets: { ...config.pets, [pet.id]: { ...prefs, temperament: 'shy', wander: true, gaze: true } },
  })
  expect(onSubmit).not.toHaveBeenCalled()
  expect(onBusy.mock.calls).toEqual([[true], [false]])
  expect(onDirty).toHaveBeenLastCalledWith(false)
})

it('keeps a failed draft, blocks stale writes and reloads updated preferences on discard', async () => {
  const { pet, value, save, onDirty, onSubmit, rerender } = setupPet()
  click('跟着敲键盘')
  save.mockRejectedValueOnce(new Error('local'))
  await act(async () => { click('保存互动偏好') })
  expect(screen.getByRole('alert').textContent).toContain('草稿已保留')
  rerender({ ...value.config, revision: 4, pets: { [pet.id]: { ...standard, gaze: true } } })
  expect(screen.getByLabelText<HTMLInputElement>('跟着敲键盘').checked).toBe(true)
  expect(screen.getByRole('alert').textContent).toContain('别处更新')
  click('保存互动偏好')
  expect(save).toHaveBeenCalledOnce()
  click('放弃草稿并载入最新偏好')
  expect(screen.getByLabelText<HTMLInputElement>('注视鼠标').checked).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>('跟着敲键盘').checked).toBe(false)
  expect(onDirty).toHaveBeenLastCalledWith(false)
  expect(onSubmit).not.toHaveBeenCalled()
})

it('clears dirty state when edits are reversed and never carries drafts to another pet', () => {
  const { value, save, onDirty, rerender } = setupPet()
  click('固定位置')
  click('固定位置')
  expect(onDirty).toHaveBeenLastCalledWith(false)
  click('长拖时偶尔挣脱')
  rerender(value.config, pets[0]!)
  expect(screen.getByLabelText<HTMLInputElement>('长拖时偶尔挣脱').checked).toBe(false)
  click('保存互动偏好')
  expect(save).not.toHaveBeenCalled()
  expect(onDirty).toHaveBeenLastCalledWith(false)
})

it('keeps house settings free of per-pet preference editors', () => {
  setup()
  expect(screen.queryByLabelText('精灵偏好')).toBeNull()
  expect(screen.queryByLabelText('轻抚与挠痒')).toBeNull()
  expect(screen.queryByText('编辑形象能力与接点')).toBeNull()
})

it('saves shape abilities from the single-pet interaction editor', async () => {
  const { pet, value, save } = setupPet()
  click('会飞')
  await act(async () => { click('保存互动偏好') })
  expect(save).toHaveBeenCalledExactlyOnceWith({
    ...value.config,
    pets: { [pet.id]: standard },
    abilities: { [pet.id]: { ...abilityFor(pet), flies: true } },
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

it('does not expose per-pet desktop rhythm in house settings', () => {
  const { rerender } = setup()
  expect(screen.queryByLabelText('在 Windows 桌面估算打字节奏')).toBeNull()
  rerender({ desktopRhythm: true })
  expect(screen.queryByLabelText('在 Windows 桌面估算打字节奏')).toBeNull()
})

it('shows the first successful handoff with its original roles', () => {
  const { value, rerender } = setup()
  const record = value.pairs[0]!
  rerender({ pairs: [{ ...record, cards: [{ day: 20261229, event: 'paper', reversed: true }] }] })
  click('伙伴纪念卡 · 1 张')
  expect(screen.getByText('2026.12.29 · 第一次传纸团')).toBeTruthy()
  const text = pets[1]!.name + ' 接住了 ' + pets[0]!.name + ' 的纸团'
  expect(screen.getByText(text)).toBeTruthy()
  rerender({ pairs: [] })
  expect(screen.queryByText(text)).toBeNull()
})

it('does not expose jealousy controls in house settings', () => {
  setup()
  expect(screen.queryByLabelText('围观时会争宠')).toBeNull()
})
