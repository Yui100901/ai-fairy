import { describe, expect, it } from 'vitest'
import { validateActionLibrary } from '../../appearance/actionProtocol'
import { type Local, type ProgramId, type PsychologyModule } from '../config'
import { initialState, project, receive, type EventKind } from '../engine'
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
  it('lets a single threat origin be soothed after a second scene without affecting unrelated fear',()=>{
    const recipe=comfort as PsychologyModule
    let state=initialState(recipe,'guest')
    const feed=(kind:EventKind,sessionId:string,subject:string,at:number)=>{
      state=receive(state,recipe,{owner:'guest',source:'social',phase:'instant',role:'responder',
        eventId:kind+at,rootId:sessionId,kind,sessionId,subject,at,expires:at+3000},at).state
    }
    feed('social.threat.started','warning-1','a',0)
    feed('social.threat.started','warning-2','d',1)
    const first=state.emotion.fear
    feed('social.comfort.completed','warning-1','c',2)
    expect(state.emotion.fear).toBeCloseTo(first-25,2)
    feed('social.comfort.completed','warning-1','c',3)
    expect(state.emotion.fear).toBeCloseTo(first-25,2)
  })
  it('lets watch jealousy decay while idle',()=>{
    const recipe=watch as PsychologyModule
    const initial=initialState(recipe,'b')
    const {state}=receive(initial,recipe,{owner:'b',source:'social',phase:'instant',eventId:'watch',
      sessionId:'watch-1',kind:'social.watch.started',at:0,expires:3000},0)
    expect(state.emotion.jealousy).toBe(14)
    expect(project(state,recipe,120_000).emotion.jealousy).toBeCloseTo(3.5)
  })
})
