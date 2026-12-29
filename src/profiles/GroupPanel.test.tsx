// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { GroupPanel } from './GroupPanel'
import { defaults, petLabel } from './model'

afterEach(cleanup)

it('keeps drafts and failed updates with their card when same-name pets change order', async () => {
  const originals = defaults().pets
  const a = originals[0]!
  const b = { ...originals[1]!, name: a.name }
  const pets = [a, b]
  const save = vi.fn(async () => {})
  const summon = vi.fn(async () => {})
  function cards(reverse = false) {
    return (reverse ? pets.slice().reverse() : pets).map(pet =>
      <GroupPanel key={pet.id} pet={pet} label={petLabel(pet, pets)} visible={false} busy={false}
        save={save} summon={summon} />)
  }
  const view = render(<>{cards()}</>)
  const controls = (pet: typeof a) => within(screen.getByRole('region', { name: petLabel(pet, pets) + '的分身' }))
  const first = controls(a)
  const second = controls(b)
  fireEvent.click(first.getByRole('button', { name: '增加一只' }))
  fireEvent.change(first.getByLabelText('活动模式'), { target: { value: 'free' } })
  view.rerender(<>{cards(true)}</>)
  const value = (card: ReturnType<typeof within>) => (card.getByRole('spinbutton') as HTMLInputElement).value
  expect(value(first)).toBe('3')
  expect(value(second)).toBe('2')
  expect((second.getByLabelText('活动模式') as HTMLSelectElement).value).toBe('sync')
  expect(save).not.toHaveBeenCalled()
  save.mockRejectedValueOnce(new Error('stale'))
  await act(async () => { fireEvent.click(first.getByText('召唤这组')) })
  expect(first.getByRole('alert')).toBeTruthy()
  expect(second.queryByRole('alert')).toBeNull()
  expect(summon).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(first.getByText('召唤这组')) })
  expect(save).toHaveBeenLastCalledWith(a, { type: 'compose', count: 3, mode: 'free' })
  expect(summon).toHaveBeenCalledExactlyOnceWith(a.id)
})

it('bounds stepper changes, disables the full form while busy and keeps cancel local', async () => {
  const pet = defaults().pets[0]!
  const save = vi.fn(async () => {})
  const summon = vi.fn(async () => {})
  const props = { pet, label: pet.name, group: { mode: 'free' as const, copies: [1] }, visible: false, save, summon }
  const ui = render(<GroupPanel {...props} busy />)
  for (const control of ui.container.querySelectorAll('button, input, select')) expect(control.matches(':disabled')).toBe(true)
  ui.rerender(<GroupPanel {...props} busy={false} />)
  const less = screen.getByRole('button', { name: '减少一只' })
  const more = screen.getByRole('button', { name: '增加一只' })
  const count = screen.getByRole('spinbutton') as HTMLInputElement
  fireEvent.click(less)
  expect(count.value).toBe('1')
  expect(less.matches(':disabled')).toBe(true)
  fireEvent.change(count, { target: { value: '63' } })
  fireEvent.click(more)
  expect(count.value).toBe('64')
  expect(more.matches(':disabled')).toBe(true)
  expect(save).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByText('取消复制')) })
  expect(save).toHaveBeenCalledExactlyOnceWith(pet, { type: 'compose', count: 1, mode: 'sync' })
  expect(summon).not.toHaveBeenCalled()
})

it('offers one extra by default and does not summon a desktop window in a preview', async () => {
  const pet = defaults().pets[0]!
  const save = vi.fn(async () => {})
  const summon = vi.fn(async () => {})
  const props = { pet, label: pet.name, preview: true, visible: false, busy: false, save, summon }
  const ui = render(<GroupPanel {...props} />)
  expect(screen.getByText('仅预览 · 1 只')).toBeTruthy()
  expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('2')
  await act(async () => { fireEvent.click(screen.getByText('设置分身')) })
  expect(save).toHaveBeenCalledExactlyOnceWith(pet, { type: 'compose', count: 2, mode: 'sync' })
  expect(summon).not.toHaveBeenCalled()
  ui.rerender(<GroupPanel {...props} group={{ mode: 'sync', copies: [1] }} />)
  expect(screen.getByText('仅预览 · 2 只 · 同步动作')).toBeTruthy()
  expect(screen.getByText('更新这组').matches(':disabled')).toBe(true)
})
