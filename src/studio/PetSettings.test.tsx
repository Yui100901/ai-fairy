// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Editor } from '../profiles/Editor'
import { defaults, type Profile } from '../profiles/model'
import { LocalRules, type PetStudio } from './Modules'
import { defaultStudio, type Library, type StudioApi } from './model'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(cleanup)

function settings(overrides: Partial<Profile>) {
  const snapshot = defaults()
  const original = { ...snapshot.pets[0]!, ...overrides }
  const loadBook = vi.fn<StudioApi['loadBook']>(async () => null)
  const edit = vi.fn<PetStudio['edit']>()
  const onSave = vi.fn(async () => {})
  const onClose = vi.fn()
  const studio = { api: { loadBook }, studio: defaultStudio(), edit }
  render(<Editor original={original} persistent={false} studio={studio} onSave={onSave} onClose={onClose} />)
  return { original, edit, loadBook, onSave, onClose }
}
const go = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it('saves behavior with the pet draft after a separate grant revocation and keeps both changes scoped', async () => {
  const { original, edit, onSave, onClose } = settings({
    revision: 7, grant: { libraryId: 'first', serviceId: 'voice', revision: 2 },
  })
  const updated = { ...original, revision: 8, grant: undefined }
  edit.mockResolvedValue({ ...defaults(), pets: [{ ...defaults().pets[1]!, name: original.name }, updated] })
  go('互动')
  go('行为规则')
  set('行为空闲间隔', '9')
  go('基础设置')
  expect(screen.getByText('保存').matches(':disabled')).toBe(true)
  click('前往行为规则')
  expect(screen.getByRole('tab', { name: '行为规则', selected: true })).toBeTruthy()
  set('行为空闲间隔', '75')
  go('对话设置')
  click('撤销当前授权')
  await screen.findByText('已撤销自动联网授权。')
  expect(edit).toHaveBeenCalledExactlyOnceWith({ type: 'revoke', petId: original.id, revision: 7 })
  expect(onSave).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  go('互动')
  go('行为规则')
  expect(screen.getByDisplayValue('75')).toBeTruthy()
  click('保存')
  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith(updated, { behavior: { idleSeconds: 75 } }))
})

it('allows restoring inheritance despite an unavailable book and keeps the original revision on failed revoke', async () => {
  const { original, loadBook, edit, onSave } = settings({
    packId: 'fox', behavior: { events: { idle: { lineIds: ['lost'] } } },
    grant: { libraryId: 'fox', serviceId: 'voice', revision: 2 },
  })
  loadBook.mockRejectedValueOnce(new Error('offline'))
  edit.mockRejectedValueOnce(new Error('conflict'))
  expect(loadBook).not.toHaveBeenCalled()
  go('对话设置')
  click('撤销当前授权')
  await screen.findByText(/未能撤销授权/)
  expect(screen.getByText('撤销当前授权').matches(':disabled')).toBe(false)
  go('互动')
  go('行为规则')
  await screen.findByText(/无法读取当前台词库/)
  expect(screen.getByText('保存').matches(':disabled')).toBe(false)
  click('全部恢复继承')
  click('还原行为草稿')
  expect(screen.getByText('失效候选 lost')).toBeTruthy()
  click('全部恢复继承')
  expect(onSave).not.toHaveBeenCalled()
  click('保存')
  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith(original, { behavior: {} }))
})

it('loads the book on demand, keeps scene drafts across subtabs and submits them from another page', async () => {
  const { loadBook, onSave, original } = settings({ packId: 'fox' })
  loadBook.mockResolvedValue({ id: 'fox', name: '森林', lines: [
    { scene: 'head', id: 'a', text: '早上好', voice: 'silent', priority: 1, cooldown: 0, weight: 1 },
  ] })
  go('互动')
  expect(loadBook).not.toHaveBeenCalled()
  expect(screen.queryByLabelText('行为空闲间隔')).toBeNull()
  go('行为规则')
  expect(screen.getByRole('spinbutton', { name: '行为空闲间隔' }).closest('details')).toBeNull()
  fireEvent.click(screen.getByText(/^摸头 · /))
  fireEvent.click(await screen.findByLabelText('早上好 · a'))
  set('摸头冷却', '-1')
  go('用户互动')
  expect(screen.getByLabelText('摸头冷却').matches(':disabled')).toBe(true)
  click('前往行为规则')
  expect(screen.getByRole('spinbutton', { name: '摸头冷却' })).toBeTruthy()
  set('摸头冷却', '12')
  go('用户互动')
  go('行为规则')
  expect((screen.getByLabelText('早上好 · a') as HTMLInputElement).checked).toBe(true)
  expect(screen.getByDisplayValue('12')).toBeTruthy()
  expect(loadBook).toHaveBeenCalledExactlyOnceWith('fox')
  expect(onSave).not.toHaveBeenCalled()
  go('基础设置')
  click('保存')
  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith(original, {
    behavior: { events: { head: { cooldown: 12, lineIds: ['a'] } } },
  }))
})

it('ignores late dialogue candidates from a previous appearance and never submits via a rule button', async () => {
  const pet = { ...defaults().pets[0]!, packId: 'fox' }
  let done!: (value: Library) => void
  const loadBook = vi.fn<StudioApi['loadBook']>()
    .mockReturnValueOnce(new Promise(resolve => { done = resolve }))
    .mockResolvedValueOnce({ id: 'owl', name: '夜色', lines: [] })
  const form = (packId: string) => <form>
    <LocalRules original={pet} pet={{ ...pet, packId }} api={{ loadBook }} studio={defaultStudio()}
      onError={vi.fn()} change={vi.fn()} />
  </form>
  const view = render(form('fox'))
  view.rerender(form('owl'))
  await act(async () => done({ id: 'fox', name: '旧库', lines: [
    { scene: 'idle', id: 'a', text: '旧台词', voice: 'silent', priority: 1, cooldown: 0, weight: 1 },
  ] }))
  expect(loadBook.mock.calls).toEqual([['fox'], ['owl']])
  expect(screen.queryByText(/旧台词/)).toBeNull()
  expect(view.container.querySelector('button:not([type=button])')).toBeNull()
})
