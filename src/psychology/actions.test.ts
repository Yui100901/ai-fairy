import { describe, expect, it, vi } from 'vitest'
import { builtinSnapshot, type CatalogItem } from '../appearance/catalog'
import { builtinLibrary } from '../appearance/builtinLibrary'
import type { Plan } from '../appearance/pack'
import { defaults } from '../profiles/model'
import { checkedMedia, prepareExpressions, socialExpression } from './actions'
import type { PsychologyModule, Variant } from './config'
import { decide, initialState } from './engine'
import { validateModule } from './validation'

const pet = defaults().pets[0]!
const actor = {...pet, packId:'fox'}
const variant: Variant = {sourceId:'builtin',actionId:'core:tired',weight:1,allowFallback:false}
const catalog = builtinSnapshot()
const {revision} = catalog
function recipe(...variants: Variant[]): PsychologyModule {
  return {
    format:'ai-fairy-psychology',version:1,id:'rest',revision:1,
    intents:[{id:'rest',on:'pet.idle',weight:1,expression:'rest'}],
    expressions:[{id:'rest',variants}],
  }
}
const strip: Plan = {
  catalogRevision:revision,requestedAction:'core:tired',resolvedAction:'core:tired',
  regions:[],posterAvailable:false,idleStillId:null,
  candidates:[{assetId:1,kind:'strip',frameCount:3,perStrip:3,fps:10,hasAudio:false,hasPoster:false}],
}

describe('心理表达沿用已发布目录和单宠时间线', () => {
  it('将同一休息配置交给决策和展示，明确替代并去重', async () => {
    const first = {...variant,allowFallback:true}
    const second = {...variant,actionId:'core:sleep' as const,weight:2,allowFallback:true}
    const config = recipe(variant, first, second)
    expect(validateModule(config)).toEqual([])
    const media = vi.fn(async () => ({...strip,resolvedAction:'core:sleep'}))
    const plan = await prepareExpressions(actor,config,'pet.idle',{media})
    const random = vi.fn(() => .6)
    const ticket = decide(initialState(config,actor.id),config,'pet.idle',{random,resolve:plan.resolve,catalogRevision:plan.revision})
    expect(media).toHaveBeenCalledTimes(2)
    expect(random).toHaveBeenCalledOnce()
    expect(ticket.candidates).toHaveLength(1)
    expect(ticket.excluded.map(e => e.reason)).toEqual(['fallback-denied','duplicate'])
    expect(ticket.chosen?.variant).toBe(first)
    expect(plan.get(first)).toMatchObject({chain:['builtin/core:tired','builtin/core:sleep'],revision,
      sequence:{sourceId:'builtin',actionId:'core:sleep',substitute:true,beats:[{action:'core:sleep'}]}})
  })
  it('换装、下架、失效修订、仅演示或同名其他来源不会进入抽签', async () => {
    const demo = {...variant,actionId:'duet:give' as const}
    const moved = {...variant,sourceId:'other'}
    const config = recipe(variant,demo,moved)
    let current = true
    const plan = await prepareExpressions(actor,config,'pet.idle',{catalog,current:()=>current,
      media:async () => ({...strip,catalogRevision:0})})
    expect(plan.get(demo)?.blocked).toBe('entry-unavailable')
    expect(plan.get(moved)?.blocked).toBe('entry-unavailable')
    expect(plan.get(variant)?.blocked).toBe('catalog-revision')
    current = false
    expect(plan.get(variant)?.blocked).toBe('stale')
    const removed = await prepareExpressions(pet,config,'pet.idle',{catalog:{revision:4,items:[]}})
    expect(removed.get(variant)?.blocked).toBe('entry-unavailable')
  })
  it('预检序列帧、缺失接点及多个模型片段', () => {
    expect(checkedMedia(strip,actor,variant.actionId,revision,[])).toBe(variant.actionId)
    expect(() => checkedMedia(strip,actor,variant.actionId,revision,['hand'])).toThrow('missing-marker')
    const invalid = structuredClone(strip)
    invalid.candidates[0]!.cut = {mode:'once',markers:[],firstFrame:3}
    expect(() => checkedMedia(invalid,actor,variant.actionId,revision,[])).toThrow()
    expect(checkedMedia({...strip,candidates:[]},actor,variant.actionId,revision,[])).toBeUndefined()
    for (const type of ['glb','vrm'] as const) {
      const model: Plan = {...strip, preferred:'3d',
        model:{assetId:2,type,view:{yaw:0,zoom:1,x:0,y:0},clips:{},animations:[{name:'',duration:1}],expressions:[]},
        modelBinding:{packId:'fox',revision:'v1',slots:[{action:'core:tired',clips:[{index:0,weight:1,
          cut:{mode:'once',markers:[{id:'hand',atMs:500,node:'wrist'}]}}]}]}}
      expect(checkedMedia(model,actor,variant.actionId,revision,['hand'])).toBe(variant.actionId)
      expect(() => checkedMedia(model,actor,variant.actionId,revision,['leg'])).toThrow('missing-marker')
      model.modelBinding!.slots[0]!.clips[0]!.index = 5
      expect(checkedMedia(model,actor,variant.actionId,revision,[])).toBeUndefined()
    }
  })
  it('自制组合和台词使用同一宿主，依赖主版本与修订分开核验', async () => {
    const tea: Variant = {...variant,sourceId:'studio',actionId:'tea:rest',interrupt:'whenIdle'}
    const config = recipe(tea)
    const item: CatalogItem = {sourceId:'studio',sourceKind:'studio',version:3,actionId:tea.actionId,
      name:'喝茶',entries:['rule'],tags:[],kind:'composite',slots:1,broadcast:false,
      composite:{id:tea.actionId,name:'喝茶',entries:['rule'],slots:1,tags:[],segments:[{
        id:'cup',startMs:0,durationMs:1000,steps:[
          {id:'a',atMs:0,durationMs:1000,kind:'body',slot:0,action:'core:tired'},
          {id:'b',atMs:0,durationMs:1000,kind:'dialogue',slot:0,text:'茶来了。'},
        ],
      }]}}
    const options = {catalog:{revision,items:[item]},read:async()=>({...builtinLibrary,id:'studio',major:2})}
    const result = async (occupied = false) => (await prepareExpressions(pet,config,'pet.idle',{...options,occupied})).get(tea)
    expect((await result())?.blocked).toBe('undeclared-action')
    config.dependencies = [{sourceId:'studio',major:1,actions:[tea.actionId]}]
    expect((await result())?.blocked).toBe('dependency-version')
    config.dependencies[0]!.major = 2
    expect((await result(true))?.blocked).toBe('occupied')
    expect((await result())?.sequence?.beats).toMatchObject([{action:'core:tired',message:'茶来了。'}])
  })
  it('多人节目只确认同一原生预约和交接，不能用单人规则或分身来执行', async () => {
    const paper: Variant = {...variant,actionId:'social:paper',slots:2,roles:['initiator','responder']}
    const config = recipe(paper)
    expect(validateModule(config)).toEqual([])
    expect((await prepareExpressions(pet,config,'pet.idle')).get(paper)?.blocked).toBe('native-only')
    const cue = {interaction:1,segment:0,action:'paper' as const,role:0 as const,start:10,duration:2400}
    const reservation = {cue,participants:[{id:'a',member:0},{id:'b',member:0}],permitted:true,handoff:false}
    expect(socialExpression(paper,reservation).blocked).toBeUndefined()
    expect(socialExpression(paper,{...reservation,permitted:false}).blocked).toBe('reservation')
    const relay: Variant = {...paper,slots:3,roles:['initiator','responder','relay']}
    expect(socialExpression(relay,reservation).blocked).toBe('participants')
    reservation.participants.push({id:'c',member:1})
    expect(socialExpression(relay,reservation).blocked).toBe('participants')
    reservation.participants[2]!.member = 0
    expect(socialExpression(relay,reservation).blocked).toBe('handoff')
    expect(socialExpression(relay,{...reservation,cue:{...cue,segment:1},handoff:true}).blocked).toBeUndefined()
    expect(socialExpression({...relay,sourceId:'studio'},reservation).blocked).toBe('preview-only')
  })
})
