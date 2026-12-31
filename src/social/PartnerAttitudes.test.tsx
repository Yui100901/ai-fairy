// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { defaults } from '../profiles/model'
import { DesktopLifeSettings } from './Settings'
import type { Settings } from './model'

afterEach(cleanup)
test('each partner direction preserves unknowns, suspension and memory permission', () => {
  const pets = defaults().pets.slice(0,2)
  const value: Settings = {
    storage: true,
    config: {revision: 1, mode: 'daily', memory: true, reduced: false, pauseUntil: 0,
      experimental: false, exclusions: [], pets: {}, abilities: {}},
    pairs: [{a: pets[1]!.id, b: pets[0]!.id, score: 6, paused: false, recent: ['paper'],
      aToB: {version: 1, lastEvent: 'paper', updatedAt: 1000, trust: 0},
      bToA: {version: 1, lastEvent: 'paper', updatedAt: 1000, trust: 32}}],
  }
  const view = () => <DesktopLifeSettings pets={pets} value={value} save={async () => {}} pair={async () => {}}/>
  const page = render(view())
  expect(screen.getByText('信任 32')).toBeTruthy()
  expect(screen.getByText('畏惧 未知')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('查看方向'), {target: {value:'reverse'}})
  expect(screen.getByText('信任 0')).toBeTruthy()
  value.pairs[0]!.paused = true
  page.rerender(view())
  expect(screen.queryByText('信任 0')).toBeNull()
  value.config.memory = false
  page.rerender(view())
  expect(screen.queryByLabelText('查看方向')).toBeNull()
})
