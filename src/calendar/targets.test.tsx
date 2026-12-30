// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { defaults, type Profile } from '../profiles/model'
import type { Settings } from '../social/model'
import { CalendarPanel } from './Calendar'
import { decode, fresh, type Plan } from './clock'
import { useDiary } from './runtime'

const key = 'ai-fairy:calendar:v1:target-test'
const [first, second] = defaults().pets as [Profile, Profile, ...Profile[]]
const plan: Plan = { ...fresh(second.id, Date.now()), id: 'plan', kind: 'delay', message: '晚安' }
const target = () => screen.getByRole<HTMLSelectElement>('combobox', { name: '精灵' })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const saved = () => decode(localStorage.getItem(key)).plans[0]!

function Panel({ pets, settings }: { pets: Profile[]; settings?: Settings }) {
  return <CalendarPanel diary={useDiary('target-test')} pets={pets} settings={settings} />
}

function open(pets: Profile[], entry = plan, settings?: Settings) {
  localStorage.setItem(key, JSON.stringify({ plans: [entry] }))
  const view = render(<Panel pets={pets} settings={settings} />)
  fireEvent.click(screen.getByText(/精灵日历/))
  fireEvent.click(button('修改'))
  return (next: Profile[], nextSettings = settings) => view.rerender(<Panel pets={next} settings={nextSettings} />)
}

function blocked(expected: boolean) {
  expect(button('预演安排').disabled).toBe(expected)
  expect(button('保存安排').disabled).toBe(expected)
}

afterEach(() => { cleanup(); localStorage.removeItem(key) })

it('retains an unavailable ID until an explicit replacement is saved, even with a namesake', () => {
  const namesake = { ...first, name: second.name }
  open([namesake])
  expect(target().value).toBe(second.id)
  expect(target().selectedOptions[0]!.disabled).toBe(true)
  expect(target().selectedOptions[0]!.text).toContain('不可用')
  blocked(true)
  fireEvent.change(screen.getByLabelText('台词'), { target: { value: '另一个提醒' } })
  blocked(true)
  fireEvent.click(button('保存安排'))
  expect(saved()).toEqual(plan)
  fireEvent.change(target(), { target: { value: namesake.id } })
  blocked(false)
  fireEvent.click(button('取消'))
  expect(saved()).toEqual(plan)
  fireEvent.click(button('修改'))
  expect(target().value).toBe(second.id)
  fireEvent.change(target(), { target: { value: namesake.id } })
  fireEvent.click(button('保存安排'))
  expect(saved().target).toBe(namesake.id)
})

it('stops preview when the recipient disappears and does not replay on reactivation', async () => {
  const namesake = { ...first, name: second.name }
  const update = open([namesake, second])
  fireEvent.click(button('预演安排'))
  expect(await screen.findByText('晚安')).toBeTruthy()
  update([namesake])
  blocked(true)
  expect(screen.queryByText('晚安')).toBeNull()
  update([second, namesake])
  blocked(false)
  expect(target().value).toBe(second.id)
  expect(screen.queryByText('晚安')).toBeNull()
  fireEvent.click(button('保存安排'))
  expect(saved().target).toBe(second.id)
})

it('does not silently substitute a different anniversary partner while the selected one is unavailable', () => {
  const other = { ...first, id: 'pet-' + 'a'.repeat(32) }
  const settings = { storage: true, config: { memory: true }, pairs: [first, other].map(p => ({
    a: second.id, b: p.id, paused: false, cards: [{ event: 'paper', day: 20241001, reversed: false }],
  })) } as Settings
  const entry: Plan = { ...plan, kind: 'bond', partner: first.id, event: 'paper' }
  const update = open([second, other], entry, settings)
  const card = () => screen.getByRole<HTMLSelectElement>('combobox', { name: '首次合作' })
  blocked(true)
  expect(card().value).toBe(first.id + '/paper')
  expect(card().selectedOptions[0]!.disabled).toBe(true)
  update([second, first, other])
  blocked(false)
  expect(card().value).toBe(first.id + '/paper')
  update([second, other])
  fireEvent.change(card(), { target: { value: other.id + '/paper' } })
  blocked(false)
  fireEvent.click(button('保存安排'))
  expect(saved()).toMatchObject({ target: second.id, partner: other.id, event: 'paper' })
})
