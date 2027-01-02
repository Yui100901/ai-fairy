import contract from '../../../docs/psychology.schema.json'
import type { CatalogItem } from '../../appearance/catalog'
import { traits, emotions, needs, events } from '../debugger/labels'
import type { PsychologyModule } from '../config'

interface Schema {
  $ref?:string; type?:string; const?:unknown; enum?:string[]; properties?:Record<string,Schema>
  required?:string[]; items?:Schema; minimum?:number; maximum?:number; minItems?:number; maxItems?:number; maxLength?:number
}
const definitions:Record<string,Schema>=contract.$defs
const deref=(s:Schema)=>s.$ref?definitions[s.$ref.slice(8)]!:s
const names:Record<string,string>={
  ...traits,...emotions,...needs,...events,
  id:'编号',revision:'修订',format:'格式',version:'版本',dependencies:'依赖',major:'主版本',actions:'动作清单',
  traits:'性格',behavior:'响应参数',appraisal:'事件评价',intents:'意图',expressions:'表现',response:'情绪恢复',
  mood:'心境',needs:'需求缺口',relationship:'关系',social:'伙伴互动',development:'成长',halfLifeMs:'半衰期（毫秒）',
  baseline:'基线',enter:'进入阈值',exit:'退出阈值',maxDelta:'单次上限',field:'字段',points:'曲线点',delta:'变化量',
  multiply:'乘数曲线',on:'事件',effects:'刺激',score:'评分曲线',priority:'优先级',expression:'表现编号',variants:'变体',
  group:'互斥组',all:'全部符合',any:'任一符合',missing:'缺失处理',gte:'至少',lte:'至多',weight:'权重',
  cooldownMs:'冷却（毫秒）',preference:'偏好倍率',fixedWeight:'固定权重',inertia:'惯性',repeatPenalty:'重复惩罚',
  actionId:'动作编号',sourceId:'动作来源',allowFallback:'允许替代',slots:'角色数',intensityMin:'最低强度',
  intensityMax:'最高强度',roles:'角色顺序',lineTag:'台词标签',interrupt:'抢占方式',enabled:'启用',initial:'初始缺口',
  voice:'语气规则',mode:'语气模式',follow:'跟随原件',relative:'调整（乘数）',fixed:'固定',off:'关闭声音',
  speed:'语速',pitch:'音高',style:'语气',neutral:'中性',bright:'轻快',warm:'温柔',calm:'平静',serious:'认真',
  'cue.intensity':'感受强度',...Object.fromEntries(Object.entries(traits).map(([k,v])=>['traits.'+k,'性格 · '+v])),
  ...Object.fromEntries(Object.entries(emotions).map(([k,v])=>['emotion.'+k,'感受 · '+v])),
  perMinute:'每分钟增长',recovery:'完成恢复',cost:'其他活动消耗',recoveryPerMinute:'每分钟恢复',dailyLimit:'每日上限',
  anger:'生气',comfort:'安抚次数',patience:'耐心次数',cling:'撒娇率',calmMs:'平复毫秒',invite:'邀约倍率',
  idleRate:'空闲倍率',temperature:'温度',chance:'行动率',flee:'躲开率',escape:'挣脱率',program:'节目',
  offer:'发起条件',accept:'接受条件',observer:'旁观者',limits:'限制',trait:'维度',limit:'上限',step:'步长',
  minSessions:'最少场次',minDays:'最少天数',minPartners:'最少伙伴',trustGiven:'发起信任',trustReceived:'回应信任',
  memoryRole:'经历中的本人角色',initiator:'发起者',responder:'回应者',
  'memory.cooperation':'经历 · 合作','memory.threat':'经历 · 受惊','memory.habit':'习惯 · 当前伙伴',
  retreatFear:'退让恐惧',repeatFactor:'重复系数',windowMs:'窗口毫秒',cap:'上限',
}
const label=(s:string)=>Object.hasOwn(names,s)?names[s]!:s
const defaults:Record<string,unknown>={
  on:'pet.idle',actionId:'core:thinking',sourceId:'builtin',major:1,weight:1,field:'emotion.fear',
  speed:1,pitch:1,points:[[0,0],[100,1]],expression:'watch',halfLifeMs:15000,enabled:true,
}
function initial(def:Schema,key:string):unknown {
  const s=deref(def)
  if('const' in s)return s.const
  if(key==='id')return 'rule-'+crypto.randomUUID().slice(0,8)
  if(s.enum)return s.enum.includes(String(defaults[key]))?defaults[key]:s.enum[0]
  if(Object.hasOwn(defaults,key))return defaults[key]
  if(s.items)return Array.from({length:s.minItems??0},()=>initial(s.items!,'item'))
  if(s.properties) {
    const obj=Object.fromEntries((s.required??[]).map(k=>[k,initial(s.properties![k]!,k)]))
    if('gte' in s.properties)obj.gte=0
    return obj
  }
  return s.type==='boolean'?false:s.type==='string'?'':Math.max(0,s.minimum??0)
}
interface Context {recipe:PsychologyModule; items:CatalogItem[]; filter:string}
interface Props extends Context {schema:Schema; path:string; name:string; value:unknown; change:(v:unknown)=>void}
function Field({schema,path,name,value,change,...ctx}:Props) {
  const s=deref(schema),title=label(name)
  const searchable=(key:string)=>(label(key)+' '+key).toLowerCase().includes(ctx.filter)
  if('const' in s)return <span className="psy-meta" hidden={!ctx.filter}>{title} · {String(s.const)}</span>
  if(s.items) {
    const rows=value as unknown[]
    const item=s.items
    function swap(i:number,j:number){
      const next=rows.slice()
      ;[next[j],next[i]]=[rows[i],rows[j]]
      change(next)
    }
    return <div className="psy-list" id={path}>
      <div className="mind-row"><strong>{title} · {rows.length}</strong>
        <button disabled={rows.length===(s.maxItems??Infinity)} onClick={()=>change([...rows,initial(item,'item')])}>新增{title}</button></div>
      {rows.map((row,i)=>{
        const data=row as {id?:string;on?:string}
        const id=path+'['+i+']'
        return <details key={i} open={ctx.filter?true:undefined}><summary>{i+1} · {data.id??(Array.isArray(row)?row.join(' → '):title)} {label(data.on??'')}</summary>
          <div className="mind-row">
            <button disabled={!i} onClick={()=>swap(i,i-1)}>上移</button>
            <button disabled={i+1===rows.length} onClick={()=>swap(i,i+1)}>下移</button>
            <button disabled={rows.length===s.maxItems} onClick={()=>{
              const copy=structuredClone(row)
              if(data.id)(copy as {id:string}).id='copy-'+crypto.randomUUID().slice(0,8)
              change([...rows.slice(0,i+1),copy,...rows.slice(i+1)])
            }}>复制</button>
            <button disabled={rows.length===(s.minItems??0)} onClick={()=>change(rows.filter((_,j)=>j!==i))}>移除</button>
          </div>
          <Field {...ctx} path={id} name={Array.isArray(value)&&path.endsWith('.points')?'坐标':name+' '+(i+1)} schema={item}
            value={row} change={v=>change(rows.map((x,j)=>i===j?v:x))}/>
        </details>
      })}
    </div>
  }
  if(s.properties) {
    const obj=value as Record<string,unknown>
    function patch(k:string,v?:unknown) {
      const next={...obj}
      if(v===undefined)delete next[k]
      else next[k]=v
      change(next)
    }
    const options=ctx.items.filter(a=>!a.reason && a.kind!=='rule' && a.slots===(obj.slots??1) &&
      (a.slots>1||a.entries.includes('rule')))
    return <div className="psy-group" id={path}>
      {schema.$ref==='#/$defs/variant'&&<label>选择目录动作
        <select value="" onChange={e=>{
          const item=options[Number(e.target.value)]
          if(item)change({...obj,sourceId:item.sourceId,actionId:item.actionId})
        }}><option value="" disabled>按角色数筛选</option>{options.map((a,i)=><option key={i} value={i}>{a.name} · {a.sourceId}/{a.actionId}</option>)}</select>
      </label>}
      {Object.entries(s.properties).map(([k,prop])=>{
        const d=deref(prop),complex=!!(d.items||d.properties),optional=!s.required?.includes(k),present=Object.hasOwn(obj,k)
        if(!ctx.filter && 'const' in d)return null
        if(ctx.filter&&!complex&&!searchable(k)&&!String(obj[k]).includes(ctx.filter))return null
        const sub=path+'.'+k
        if(!present)return <button key={k} className="psy-add" onClick={()=>patch(k,initial(prop,k))}>＋ {label(k)}</button>
        const child=<Field {...ctx} value={obj[k]} schema={prop} name={k} path={sub} change={v=>patch(k,v)}/>
        return <div key={k} className={complex?'psy-complex':'psy-leaf'}>
          {d.properties?<details open={ctx.filter?true:undefined}><summary>{label(k)}</summary>{child}</details>:child}
          {optional&&<button title={'恢复继承 · '+label(k)} aria-label={'恢复继承 '+label(k)} onClick={()=>patch(k)}>↶</button>}
        </div>
      })}
    </div>
  }
  const attrs={'aria-label':title,id:path}
  if(s.type==='boolean')return <label><input {...attrs} type="checkbox" checked={!!value} onChange={e=>change(e.target.checked)}/>{title}</label>
  if(s.enum)return <label>{title}<select {...attrs} value={String(value)} onChange={e=>change(e.target.value)}>
    {s.enum.map(k=><option key={k} value={k}>{label(k)}</option>)}</select></label>
  if(s.type==='string')return <label>{title}<input {...attrs} maxLength={s.maxLength} value={String(value)}
    list={name==='expression'?'psy-expression':path.includes('.intents[')&&path.startsWith('$.needs.')?'psy-intent':undefined} onChange={e=>change(e.target.value)}/></label>
  const range = s.maximum != null && s.maximum >= 1_000_000_000
    ? (s.minimum != null ? '≥ ' + s.minimum : '')
    : [s.minimum, s.maximum].filter(v => v != null).join(' ~ ')
  return <label>{title}{range && <> <small>{range}</small></>}
    <input {...attrs} type="number" step={s.type==='integer'?1:'any'} min={s.minimum} max={s.maximum}
      value={Number(value)} onChange={e=>change(Number(e.target.value))}/></label>
}

export function Fields({recipe,items,filter,change}:Context&{change:(value:PsychologyModule)=>void}){
  return <><datalist id="psy-expression">{recipe.expressions?.map(x=><option key={x.id} value={x.id}/>)}</datalist>
    <datalist id="psy-intent">{recipe.intents?.map(x=><option key={x.id} value={x.id}/>)}</datalist>
    <Field path="$" name="配方" schema={contract} recipe={recipe} value={recipe} items={items}
      filter={filter.trim().toLowerCase()} change={v=>change(v as PsychologyModule)}/></>
}
