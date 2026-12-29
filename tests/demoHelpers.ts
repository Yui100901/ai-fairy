import { fireEvent, screen, within } from '@testing-library/react'

const demo = () => within(screen.getByRole('tabpanel', { name: '动作演示' }))

export function openDemo(...additional: string[]) {
  fireEvent.click(screen.getByRole('tab', { name: '动作演示' }))
  for (const name of additional) toggleDemoPet(name)
}

export function toggleDemoPet(name: string) {
  fireEvent.click(demo().getByRole('checkbox', { name: '选择' + name }))
}

export function demoAction(name: string) {
  fireEvent.click(demo().getByRole('button', { name }))
}
