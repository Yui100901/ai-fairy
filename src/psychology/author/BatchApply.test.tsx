// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { defaults } from '../../profiles/model'
import { queryCatalog } from '../../appearance/catalog'
import { readPsychology, savePsychology } from '../repository'
import { builtinPresets } from '../presets'
import { BatchApply } from './BatchApply'

test('previews same-name originals independently and skips a concurrent edit without copying local state', async () => {
  const pets = defaults().pets.slice(0, 2).map((pet,i) => ({...pet, name:'小白', id:'batch-'+i}))
  const first = await readPsychology('batch-0')
  await savePsychology('batch-0', {...first, local:{locked:['courage'], traits:{courage:83, curiosity:12}}})
  const revision = (await queryCatalog()).revision
  render(<BatchApply pets={pets} disabled={false} preset={builtinPresets[0]!} revision={revision}
    confirm={(_, __, accept) => accept()} run={fn=>fn()} refresh={()=>{}}/>)
  const click = (text:string) => fireEvent.click(screen.getByText(text))
  click('选择 小白 · atch-0')
  click('选择 小白 · atch-1')
  click('逐只预览差异')
  await screen.findByText('应用已预览的 2 只')
  expect((await readPsychology('batch-0')).module).toBeNull()
  click('保留各自未锁定的性格微调')
  expect(screen.queryByText('应用已预览的 2 只')).toBeNull()
  click('逐只预览差异')
  await screen.findByText('应用已预览的 2 只')
  const second = await readPsychology('batch-1')
  await savePsychology('batch-1', {...second, local:{traits:{courage:4}}})
  click('应用已预览的 2 只')
  await screen.findByText(/atch-1 · 未保存/)
  const a = await readPsychology('batch-0'), b = await readPsychology('batch-1')
  expect(a.module).toEqual(builtinPresets[0]!.module)
  expect(a.local.traits).toEqual({courage:83})
  expect(a.enabled).toBe(false)
  expect(b.module).toBeNull()
  expect(b.local.traits).toEqual({courage:4})
  cleanup()
})
