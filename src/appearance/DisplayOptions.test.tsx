// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Pack } from '../wardrobe/Preview'
import { DisplayOptions } from './DisplayOptions'
import { autoView, type ModelSettings } from './model3d'

afterEach(cleanup)
const pack: Pack = {
  packId: 'model', displayName: '星月', attribution: '', bytes: 100,
  actions: ['idle'], counts: { idle: 1 }, warnings: [], regions: [],
  kinds: ['still'], hasAudio: false, hasPoster: true,
  model: { assetId: 0, type: 'glb', view: autoView, clips: {}, animations: [], expressions: [] },
}

it('offers mode overrides only with independent images and never carries a previous binding', () => {
  const change = vi.fn()
  const old: ModelSettings = { packId: 'old', mode: '2d', lightweight: true, clips: { idle: 1 } }
  const view = render(<DisplayOptions pack={{ ...pack, kinds: [], actions: [] }} settings={old} change={change} />)
  expect(screen.queryByLabelText('显示方式')).toBeNull()
  const saving = screen.getByLabelText('轻量显示') as HTMLInputElement
  expect(saving.checked).toBe(false)
  fireEvent.click(saving)
  expect(change).toHaveBeenCalledExactlyOnceWith({ packId: 'model', lightweight: true })
  view.rerender(<DisplayOptions pack={{ ...pack, model: undefined }} change={change} />)
  expect(screen.queryByLabelText('形象显示设置')).toBeNull()
})

it('follows 2D by default, respects author priority and resets only the requested preference', () => {
  const change = vi.fn()
  const view = render(<DisplayOptions pack={pack} change={change} />)
  expect(screen.getByText('跟随形象包（2D）')).toBeTruthy()
  const select = screen.getByLabelText('显示方式') as HTMLSelectElement
  fireEvent.change(select, { target: { value: '3d' } })
  expect(change).toHaveBeenLastCalledWith({ packId: 'model', mode: '3d' })
  const camera = { packId: 'model', view: autoView, clips: { idle: null } }
  view.rerender(<DisplayOptions pack={{ ...pack, preferred: '3d' }}
    settings={{ ...camera, mode: '2d', lightweight: true }} change={change} />)
  expect(screen.getByText('跟随形象包（3D）')).toBeTruthy()
  expect(select.value).toBe('2d')
  fireEvent.change(select, { target: { value: 'auto' } })
  expect(change).toHaveBeenLastCalledWith({ ...camera, lightweight: true })
  view.rerender(<DisplayOptions pack={pack} settings={{ ...camera, lightweight: true }} change={change} />)
  fireEvent.click(screen.getByLabelText('轻量显示'))
  expect(change).toHaveBeenLastCalledWith(camera)
  view.rerender(<DisplayOptions pack={pack} settings={{ packId: 'model', mode: '2d' }} change={change} />)
  fireEvent.change(select, { target: { value: 'auto' } })
  expect(change).toHaveBeenLastCalledWith(undefined)
})
