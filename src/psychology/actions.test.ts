import { describe, expect, it, vi } from 'vitest'
import { builtinSnapshot, type CatalogItem } from '../appearance/catalog'
import type { Plan } from '../appearance/pack'
import { defaults } from '../profiles/model'
import { checkedMedia, prepareExpression, socialExpression } from '../runtime/expression'
import type { PsychologyModule, Variant } from './config'
import type { Plan as Proposal } from './bridge'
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
  function ticket(v:Variant,actual=v.actionId):Proposal{
    return {decisionId:'native',kind:'pet.idle',revision:1,version:1,reason:'selected',catalogRevision:revision,
      chosen:{intentId:'rest',variant:v,target:{sourceId:v.sourceId,actionId:actual}}}
  }
  it('只校验一次已选替代，不为未选候选调用媒体接口',async()=>{
    const first={...variant,allowFallback:true}
    const media=vi.fn(async()=>({...strip,resolvedAction:'core:sleep'}))
    expect(await prepareExpression(actor,ticket(first,'core:sleep'),()=>true,catalog,media))
      .toMatchObject({sourceId:'builtin',actionId:'core:sleep',substitute:true,beats:[{action:'core:sleep'}]})
    expect(media).toHaveBeenCalledOnce()
    await expect(prepareExpression(actor,ticket(first),()=>true,catalog,media)).rejects.toThrow('unexpected-fallback')
  })
  it('换装、下架和失效修订不能继续呈现',async()=>{
    const plan=ticket(variant)
    expect(await prepareExpression(actor,plan,()=>false,catalog)).toBeUndefined()
    expect(await prepareExpression(actor,plan,()=>true,{revision,items:[]})).toBeUndefined()
    expect(await prepareExpression(actor,plan,()=>true,{...catalog,revision:revision+1})).toBeUndefined()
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
    const item: CatalogItem = {sourceId:'studio',sourceKind:'studio',version:3,actionId:tea.actionId,
      name:'喝茶',entries:['rule'],tags:[],kind:'composite',slots:1,broadcast:false,
      composite:{id:tea.actionId,name:'喝茶',entries:['rule'],slots:1,tags:[],segments:[{
        id:'cup',startMs:0,durationMs:1000,steps:[
          {id:'a',atMs:0,durationMs:1000,kind:'body',slot:0,action:'core:tired'},
          {id:'b',atMs:0,durationMs:1000,kind:'dialogue',slot:0,text:'茶来了。'},
        ],
      }]}}
    const sequence=await prepareExpression(pet,ticket(tea),()=>true,{revision,items:[item]})
    expect(sequence?.beats).toMatchObject([{action:'core:tired',message:'茶来了。'}])
  })
  it('多人节目只确认同一原生预约和交接，不能用单人规则或分身来执行', async () => {
    const paper: Variant = {...variant,actionId:'social:paper',slots:2,roles:['initiator','responder']}
    const config = recipe(paper)
    expect(validateModule(config)).toEqual([])
    expect(await prepareExpression(pet,ticket(paper),()=>true,catalog)).toBeUndefined()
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
