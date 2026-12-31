// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults, type Profile } from '../../profiles/model'
import { defaultDialogue, type StudioEdit } from '../model'
import { SavePartWork, workFromParts } from './PartWork'

afterEach(cleanup)

function owner(): Profile {
  const packId = 'pack-active'
  return {
    ...defaults().pets[0]!, packId, name: '叶子', aliases: ['仅本机'], scale: 1.4,
    dialogue: { libraryId: 'private-book', voice: 'tts', idleSeconds: 15 },
    accountRef: 'private-account', tts: { serviceId: 'private-service' },
    grant: { libraryId: 'private-book', serviceId: 'private-service', revision: 9 },
    modelSettings: { packId, clips: { happy: 1 } },
    partDesigns: {
      [packId]: { packId, hotspots: [], interactions: {
        rules: [{ id: 'play', partId: 'head', gesture: 'tap', line: '你好' }],
      } },
      'pack-other': { packId: 'pack-other', interactions: {} },
    },
  }
}

it('saves an independent snapshot of one installed look with default dialogue and no private fields', () => {
  const pet = owner()
  const work = workFromParts(pet, '  叶子新装  ')!
  expect(work.name).toBe('叶子新装')
  expect(work.id).not.toBe(workFromParts(pet)?.id)
  expect(work.partDesign).toEqual(pet.partDesigns!['pack-active'])
  expect(work.modelSettings).toEqual(pet.modelSettings)
  expect(work.dialogue).toEqual(defaultDialogue())
  expect(JSON.stringify(work)).not.toMatch(/private-|pack-other|仅本机|accountRef|tts|grant|chat|position/)
  pet.partDesigns!['pack-active']!.interactions.rules![0]!.line = '修改以后'
  pet.modelSettings!.clips!.happy = 2
  expect(work.partDesign?.interactions.rules?.[0]?.line).toBe('你好')
  expect(work.modelSettings?.clips?.happy).toBe(1)
})

it('ignores stale look settings and cannot select a disabled owner or a different installation', () => {
  const pet = owner()
  expect(workFromParts({ ...pet, enabled: false })).toBeUndefined()
  expect(workFromParts({ ...pet, packId: null })).toBeUndefined()
  expect(workFromParts({ ...pet, packId: 'pack-other' })?.modelSettings).toBeUndefined()
  pet.partDesigns!['pack-active']!.packId = 'pack-other'
  expect(workFromParts(pet)).toBeUndefined()
  render(<SavePartWork pet={pet} edit={vi.fn()} />)
  expect(screen.queryByRole('button')).toBeNull()
})

it('only saves from an explicit click and lets the user retry after a concurrent edit', async () => {
  const pet = owner()
  const edit = vi.fn(async (_change: StudioEdit) => defaults()).mockRejectedValueOnce('工作台已更改')
  const view = render(<SavePartWork pet={pet} edit={edit} disabled />)
  const save = () => screen.getByRole('button', { name: '另存为作品' })
  expect(save().matches(':disabled')).toBe(true)
  view.rerender(<SavePartWork pet={pet} edit={edit} />)
  const name = screen.getByLabelText('部位作品名称')
  fireEvent.change(name, { target: { value: ' ' } })
  expect(save().matches(':disabled')).toBe(true)
  fireEvent.change(name, { target: { value: '叶子新装' } })
  expect(edit).not.toHaveBeenCalled()
  fireEvent.click(save())
  expect((await screen.findByRole('alert')).textContent).toContain('工作台已更改')
  fireEvent.click(save())
  expect((await screen.findByRole('status')).textContent).toContain('叶子新装')
  expect(edit).toHaveBeenCalledTimes(2)
  expect(edit).toHaveBeenLastCalledWith({ type: 'save', work: expect.objectContaining({
    name: '叶子新装', packId: pet.packId, partDesign: pet.partDesigns!['pack-active'],
  }) })
  view.rerender(<SavePartWork pet={{ ...pet, revision: 5 }} edit={edit} />)
  expect(screen.queryByRole('status')).toBeNull()
})
