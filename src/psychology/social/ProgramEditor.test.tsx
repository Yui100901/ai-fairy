// @vitest-environment jsdom
import {cleanup, fireEvent, render, screen} from '@testing-library/react'
import {afterEach, expect, test, vi} from 'vitest'
import local from '../../../docs/psychology-social/local.json'
import type {Local} from '../config'
import {ProgramEditor} from './ProgramEditor'

vi.mock('../../appearance/catalog',()=>({
  queryCatalog:async()=>({revision:7,items:[]}),
  readLibrary:async()=> (await import('../../../docs/psychology-social/actions.json')).default,
  onCatalogChanged:async()=>()=>{},
}))
afterEach(cleanup)

test('disabling keeps this owner’s mapping, while revoking removes only its assignment',async()=>{
  const programs=(local as Local).programs!
  const change=vi.fn()
  const view=render(<ProgramEditor value={programs} change={change}/>)
  fireEvent.click(screen.getByText(/伙伴节目适配/))
  fireEvent.change(await screen.findByLabelText('预约节目'),{target:{value:'comfort-in-place'}})
  fireEvent.click(screen.getByRole('button',{name:'停用本只绑定'}))
  const disabled={...programs,'comfort-in-place':{...programs['comfort-in-place']!,enabled:false}}
  expect(change).toHaveBeenLastCalledWith(disabled)
  view.rerender(<ProgramEditor value={disabled} change={change}/>)
  expect(screen.queryByRole('button',{name:'停用本只绑定'})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'解除本只绑定'}))
  expect(change).toHaveBeenLastCalledWith({greet:programs.greet,relay:programs.relay})
  expect(programs['comfort-in-place']!.enabled).toBe(true)
})
