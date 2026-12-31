import { describe, expect, it } from 'vitest'
import { validateActionLibrary } from '../../appearance/actionProtocol'
import { type Local, type ProgramId } from '../config'
import { validateLocal, validateModule } from '../validation'
import { checkProgram } from './programs'
import actions from '../../../docs/psychology-social/actions.json'
import local from '../../../docs/psychology-social/local.json'
import comfort from '../../../docs/psychology-social/comfort.json'
import playful from '../../../docs/psychology-social/playful.json'
import watch from '../../../docs/psychology-social/watch.json'
import paper from '../../../docs/psychology-social/paper.json'

describe('portable social recipes',()=>{
  it('accepts each independent module and every slot assignment',()=>{
    for(const recipe of [comfort,playful,watch,paper])expect(validateModule(recipe)).toEqual([])
    expect(validateLocal(local)).toEqual([])
    const library=validateActionLibrary(actions)
    if(!library.ok) throw Error(JSON.stringify(library.diagnostics))
    for(const [id,assignment] of Object.entries((local as Local).programs!)){
      expect(checkProgram(id as ProgramId,assignment,library.value,7)).toBeUndefined()
    }
  })
})
