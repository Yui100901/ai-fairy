import { describe, expect, it } from 'vitest'
import { builtinLibrary } from '../../appearance/builtinLibrary'
import { perform, type Cue } from '../../social/scene'
import type { ProgramBinding } from '../config'
import { checkProgram, programContracts, type ProgramTrack } from './programs'

const binding:ProgramBinding={ version:1, catalogRevision:7, libraryRevision:builtinLibrary.revision,
  sourceId:'builtin', actionId:'social:greet', slots:[0,1], handoffs:[], enabled:true, allowFallback:false }
describe('explicit assignments to reserved scenes', () => {
  it('preserves rehearsal and invalidates withdrawn or mismatched permissions',()=>{
    expect(checkProgram('greet',binding,builtinLibrary,7)).toBeUndefined()
    expect(checkProgram('greet',{...binding,enabled:false},builtinLibrary,7)).toContain('试演')
    expect(checkProgram('greet',{...binding,slots:[1,0]},builtinLibrary,7)).toBeUndefined()
    expect(checkProgram('greet',{...binding,slots:[1,1]},builtinLibrary,7)).toContain('角色')
    expect(checkProgram('greet',binding,builtinLibrary,8)).toContain('更新')
    expect(checkProgram('greet',binding,{...builtinLibrary,hidden:['social:greet']},7)).toContain('下架')
    const lib=structuredClone(builtinLibrary)
    const score=lib.composites.find(c=>c.id==='social:greet')!
    score.segments[0]!.steps[0]!.kind='motion'
    expect(checkProgram('greet',binding,lib,7)).toContain('姿态')
  })
  it('requires the concrete receiving step of the correct role before the first leg',()=>{
    const paper:ProgramBinding={...binding,actionId:'social:paper',handoffs:['body-encounter-1-1']}
    expect(checkProgram('paper',paper,builtinLibrary,7)).toBeUndefined()
    expect(checkProgram('paper',{...paper,handoffs:['pass-paper']},builtinLibrary,7)).toContain('交接')
    expect(checkProgram('relay',paper,builtinLibrary,7)).toContain('角色')
    const lib=structuredClone(builtinLibrary)
    const segment=lib.composites.find(c=>c.id===paper.actionId)!.segments[0]!
    segment.steps.find(s=>s.id==='pass-paper')!.id=paper.handoffs[0]!
    expect(checkProgram('paper',paper,lib,7)).toContain('唯一')
  })
  it('only shows a role after native go and stops at the original deadline',()=>{
    const cue:Cue={interaction:1,segment:0,role:0,action:'greet',start:100,duration:programContracts.greet.durationMs}
    const track:ProgramTrack={program:'greet',actionId:'skin:hello',slot:1,segment:0,durationMs:4000,
      steps:[{action:'core:listening',atMs:0,durationMs:2000},{action:'core:playing',atMs:2000,durationMs:2000},
        {text:'你好',atMs:2000,durationMs:2000}]}
    expect(perform({...cue,start:null},140,false,track)).toBeUndefined()
    expect(perform(cue,899,false,track)).toEqual({action:'listening',message:''})
    expect(perform(cue,900,false,track)).toEqual({action:'playing',message:'你好'})
    expect(perform(cue,1700,false,track)).toBeUndefined()
  })
})
