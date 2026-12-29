// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { demoAction, openDemo } from './demoHelpers'
import { Workbench } from '../src/App'
import type { Desktop } from '../src/desktop'
import { usePaper } from '../src/play/Paper'
import { isPetId } from '../src/preview/model'
import { defaults, shortId, type Profile, type ProfileApi, type Snapshot } from '../src/profiles/model'
import { previewRoster } from '../src/profiles/previewRoster'
import { addressBook, resolveAddress } from '../src/voice/address'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function roster(count: number) {
  let snapshot: Snapshot = { ...defaults(), pets: [] }
  for (let i = 0; i < count; i++) {
    snapshot = previewRoster(snapshot, { type: 'create', name: '月亮', appearance: 'dsh' })
  }
  return snapshot
}

it.each([0, 1, 3, 5, 10])('allocates independent identities offline for %i profiles (data only)', count => {
  const { pets } = roster(count)
  expect(new Set(pets.map(p => p.id)).size).toBe(count)
  for (const pet of pets) {
    expect(isPetId(pet.id)).toBe(true)
    expect(pet).toMatchObject({
      enabled: true, app: 'unbound', runtime: 'unbound', appearance: 'dsh', accountRef: null,
      mode: 'manual', chat: { mode: 'off', authorized: false },
    })
  }
  for (const invalid of ['unbound', 'pet-1', 'pet-' + 'A'.repeat(32), '__proto__', null]) {
    expect(isPetId(invalid)).toBe(false)
  }
})

it('copies presentation only, never private preferences, aliases, grants or a second session', () => {
  const initial = roster(2)
  const owner = initial.pets[0]!
  owner.aliases = ['小月']
  owner.tts = { serviceId: 'network', voice: 'private' }
  owner.accountRef = 'private-account'
  owner.chat = { ...owner.chat!, mode: 'direct', authorized: true, serviceId: 'shared', memoryRevision: 8 }
  owner.behavior = { idleSeconds: 84 }
  owner.position = { x: 16, y: 5, monitor: 'local' }
  initial.groups = { [owner.id]: { mode: 'free', copies: [1.2] } }
  const copy = previewRoster(initial, { type: 'copy', petId: owner.id, name: owner.name })
  const added = copy.pets[2]!
  expect(added.id).not.toBe(owner.id)
  expect(added.behavior).toEqual(owner.behavior)
  expect(added).toMatchObject({ position: null, accountRef: null,
    chat: { mode: 'off', serviceId: null, authorized: false, memoryRevision: 0 } })
  expect(added.aliases).toBeUndefined()
  expect(added.tts).toBeUndefined()
  expect(copy.groups?.[added.id]).toBeUndefined()
  const moved = previewRoster(copy, { type: 'move', petId: owner.id, index: 1 })
  const removed = previewRoster(moved, { type: 'remove', petId: owner.id })
  expect(removed.pets).toEqual([initial.pets[1], added])
  expect(removed.groups?.[owner.id]).toBeUndefined()
  const recreated = previewRoster(removed, { type: 'create', name: owner.name, appearance: owner.appearance })
  expect(recreated.pets[2]!.id).not.toBe(owner.id)
  expect(() => previewRoster(recreated, { type: 'enable', petId: owner.id, enabled: true })).toThrow()
  expect(() => previewRoster(initial, { type: 'move', petId: owner.id, index: -1 })).toThrow()
  expect(initial.pets).toHaveLength(2)
})

it('routes persistent aliases and exact names only to enabled owners, preserving ambiguity', () => {
  const { pets } = roster(3)
  const [first, second, third] = pets
  first!.aliases = ['花花', '队长']
  second!.aliases = ['花花']
  third!.aliases = ['队长']
  third!.enabled = false
  const { names, duplicates } = addressBook(pets, {})
  expect(duplicates).toEqual(['月亮', '花花'])
  expect(resolveAddress('队长，早上好', names).proposed).toBe(first!.id)
  expect(resolveAddress('花花，早上好', names).proposed).toBeUndefined()
  expect(resolveAddress('月亮，早上好', names).proposed).toBeUndefined()
  expect(resolveAddress('今天天气如何', names).bodyFor(second!.id)).toBe('今天天气如何')
})

function desktop(count: number) {
  let snapshot = roster(count)
  const editRoster = vi.fn<NonNullable<ProfileApi['editRoster']>>(async (revision, edit) => {
    if (revision !== snapshot.rosterRevision) throw '名单版本过期'
    snapshot = previewRoster(snapshot, edit)
    return snapshot
  })
  const host = {
    list: async () => [], watch: async () => () => {}, show: vi.fn(async () => {}), drag: async () => {},
    profiles: {
      list: async () => snapshot, visual: async () => snapshot.pets[0]!, recover: async () => snapshot,
      watch: async () => () => {}, update: async () => snapshot, editRoster,
    },
  } satisfies Desktop
  return { host, editRoster, saved: () => snapshot }
}
const click = (text: string) => act(async () => { fireEvent.click(screen.getByText(text)) })

it('supports zero active pets, creation, cancellation, failed and successful final deletion', async () => {
  const { host, editRoster, saved } = desktop(0)
  render(<Workbench host={host} />)
  expect(await screen.findByText(/还没有精灵/)).toBeTruthy()
  await click('新建与管理精灵')
  fireEvent.change(screen.getByLabelText('新昵称'), { target: { value: '月亮' } })
  fireEvent.change(screen.getByLabelText('初始形象'), { target: { value: 'dsh' } })
  await click('确认创建')
  const pet = saved().pets[0]!
  expect(pet.appearance).toBe('dsh')
  expect(host.show).not.toHaveBeenCalled()
  await click('召唤到桌面')
  expect(host.show).toHaveBeenCalledExactlyOnceWith(pet.id, true)
  await click('停用')
  expect(screen.queryByRole('article')).toBeNull()
  await click('启用')
  expect(screen.getByRole('article').dataset.petId).toBe(pet.id)
  await click('永久删除')
  expect(screen.getByText(/终止请求、录音和朗读/)).toBeTruthy()
  await click('取消删除')
  expect(editRoster).toHaveBeenCalledTimes(3)
  await click('永久删除')
  editRoster.mockRejectedValueOnce('私库已锁定')
  await click('确认永久删除')
  expect(screen.getByText('私库已锁定')).toBeTruthy()
  expect(screen.getByRole('article').dataset.petId).toBe(pet.id)
  await click('确认永久删除')
  expect(saved().pets).toHaveLength(0)
  expect(screen.queryByRole('article')).toBeNull()
  expect(screen.getByText('创建独立精灵')).toBeTruthy()
})

it('holds the nap, account-free chat and settings against a stable id across a reorder', async () => {
  const { host, saved } = desktop(2)
  render(<Workbench host={host} />)
  const first = saved().pets[0]!
  const label = first.name + ' · ' + shortId(first.id)
  const card = () => within(screen.getByRole('article', { name: label }))
  await screen.findByRole('article', { name: label })
  openDemo()
  expect(screen.getByRole('checkbox', { name: '选择' + label, checked: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('checkbox', { name: '联动桌面' }))
  demoAction('打个盹')
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  await click('新建与管理精灵')
  const item = within(screen.getByRole('listitem', { name: label }))
  await act(async () => { fireEvent.click(item.getByText('下移')) })
  expect(screen.getAllByRole('article')[1]?.dataset.petId).toBe(first.id)
  expect(card().getByText('呼噜呼噜…')).toBeTruthy()
  fireEvent.click(card().getByText('聊天'))
  expect(screen.getByLabelText('写给' + label)).toBeTruthy()
  expect(screen.queryByText('打开原应用')).toBeNull()
  await click('设置聊天模型')
  const dialog = within(screen.getByRole('dialog', { name: '精灵设置' }))
  expect(dialog.getByRole('tab', { name: '模型', selected: true })).toBeTruthy()
  const model = within(dialog.getByRole('tabpanel', { name: '模型' }))
  expect(model.getByText('聊天模型 · 月亮')).toBeTruthy()
  expect(model.getByText('官方运行时 · 未关联').hasAttribute('disabled')).toBe(true)
})

it('pins a chosen pair among five metadata records and never hands a catch to a replacement', () => {
  vi.useFakeTimers()
  const { pets } = roster(5)
  const fourth = pets[3]!.id
  const fifth = pets[4]!.id
  function Pair({ list }: { list: Profile[] }) {
    const paper = usePaper(list, [fourth, fifth], false, false)
    return <>{paper.button}{list.map(p => <span key={p.id} data-owner={p.id}>{paper.cue(p.id)}</span>)}</>
  }
  const { rerender } = render(<Pair list={pets} />)
  fireEvent.change(screen.getByLabelText('扔纸团'), { target: { value: fourth } })
  fireEvent.change(screen.getByLabelText('接纸团'), { target: { value: fifth } })
  fireEvent.click(screen.getByText('传纸团'))
  expect(screen.getByText('接住！').dataset.owner).toBe(fourth)
  act(() => { vi.advanceTimersByTime(320) })
  act(() => { vi.advanceTimersByTime(680) })
  expect(screen.getByText('接到啦！').dataset.owner).toBe(fifth)
  rerender(<Pair list={[...pets].reverse()} />)
  expect(screen.getByText('纸团落地啦')).toBeTruthy()
  act(() => { vi.advanceTimersByTime(900) })
  fireEvent.click(screen.getByText('传纸团'))
  expect(screen.getByText('接住！').dataset.owner).toBe(fourth)
  rerender(<Pair list={pets.slice(0, 4)} />)
  expect(screen.getByText('纸团落地啦')).toBeTruthy()
  act(() => { vi.advanceTimersByTime(900) })
  expect(screen.queryByText('接到啦！')).toBeNull()
  rerender(<Pair list={pets.slice(0, 1)} />)
  expect(screen.getByText('传纸团').hasAttribute('disabled')).toBe(true)
})
