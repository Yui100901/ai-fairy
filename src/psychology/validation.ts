import contract from '../../docs/psychology.schema.json'
import { limits, type Local, type Problem, type PsychologyModule, type Setting } from './config'

interface Schema {
  $ref?: string; type?: string; required?: readonly string[]
  const?: unknown; enum?: readonly string[]; minimum?: number; maximum?: number
  minLength?: number; maxLength?: number; pattern?: string
  properties?: Record<string, Schema>; maxItems?: number; minItems?: number; items?: Schema
}
const defs: Record<string, Schema> = contract.$defs
const record = (value: unknown): value is Record<string,unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const unsafeKey = (id: string) => ['__proto__','prototype','constructor'].includes(id)
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length

// The shipped schema is the closed structural contract. Never compile user-provided schemas.
function structural(value: unknown, schema: Schema, path: string, errors: Problem[], parentRule?:string) {
  if (errors.length >= 32) return
  const ruleId = record(value) && typeof value.id === 'string' ? value.id : parentRule
  const fail=(message:string,where=path)=>{errors.push({path:where,ruleId,message})}
  if (schema.$ref) {
    const child = defs[schema.$ref.slice('#/$defs/'.length)]
    if (!child) return fail('配置定义缺失')
    structural(value,child,path,errors,ruleId)
    return
  }
  if (schema.const !== undefined) {
    if (value !== schema.const) fail('仅支持 '+String(schema.const))
    return
  }
  switch (schema.type) {
    case 'object':
      if (!record(value)) return fail('应为对象')
      for (const k of schema.required ?? []) if (!Object.hasOwn(value,k)) fail('缺少必填字段',path+'.'+k)
      for (const [k,v] of Object.entries(value)) {
        if (errors.length >= 32) return
        if (!schema.properties || !Object.hasOwn(schema.properties,k)) fail('未知字段，请删除或更新版本',path+'.'+k)
        else structural(v,schema.properties[k]!,path+'.'+k,errors,ruleId)
      }
      break
    case 'array':
      if (!Array.isArray(value) || value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? 0))
        return fail('列表长度需在 '+schema.minItems+'–'+schema.maxItems)
      value.forEach((v,i)=>structural(v,schema.items!,path+'['+i+']',errors,ruleId))
      break
    case 'string':
      if (typeof value !== 'string' || (schema.enum && !schema.enum.includes(value))
        || (schema.pattern && (!new RegExp(schema.pattern).test(value) || unsafeKey(value)))
        || [...value].length < (schema.minLength ?? 0) || [...value].length > (schema.maxLength ?? 256))
        fail('请检查名称、编号或允许的取值')
      break
    case 'boolean':
      if (typeof value !== 'boolean') fail('应为布尔值')
      break
    case 'number': case 'integer':
      if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isSafeInteger(value))
        || value < schema.minimum! || value > schema.maximum!)
        fail('数值需在 '+schema.minimum+'–'+schema.maximum+(schema.type==='integer'?'，仅限整数':''))
      break
    default: fail('不支持的字段类型')
  }
}
function validate(value:unknown, local:boolean) {
  const issues:Problem[]=[]
  try {
    if (bytes(value) > (local ? 65536 : 131072)) return [{path:'$',message:'配置超出容量限制'}]
    structural(value,local ? defs.local! : contract,'$',issues)
  } catch { issues.push({path:'$',message:'请使用可序列化的 JSON，移除循环或过深结构'}) }
  return issues
}

export function validateLocal(value:unknown):Problem[] {
  const errors=validate(value,true)
  if (errors.length) return errors
  const local=value as Local
  if (new Set(local.locked).size !== (local.locked?.length ?? 0)) errors.push({path:'$.locked',message:'重复锁定'})
  for (const [k,v] of Object.entries(local.overrides ?? {})) {
    const [min,max]=limits[k as Setting]
    const bad = v.mode==='off' ? v.value!==undefined : v.value===undefined ||
      (v.mode==='fixed' ? v.value<min || v.value>max ||
        (['comfort','calmMs','patience'].includes(k) && !Number.isInteger(v.value)) : v.value>4)
    if (bad) errors.push({path:'$.overrides.'+k,message:'检查覆盖模式及取值范围'})
  }
  return errors
}

export function validateModule(value:unknown):Problem[] {
  const errors=validate(value,false)
  if (errors.length) return errors
  const m=value as PsychologyModule
  function visit(o:unknown,path:string,parent?:string) {
    if (errors.length >= 32) return
    if (Array.isArray(o)) {
      const ids=new Set<string>()
      o.forEach((v,i)=>{
        const id=record(v) ? (path==='$.dependencies'?v.sourceId:v.id) : null
        if (typeof id==='string') {
          if (ids.has(id)) errors.push({path:path+'['+i+']',ruleId:id,message:'编号重复'})
          ids.add(id)
        }
        visit(v,path+'['+i+']',parent)
      })
    } else if (record(o)) {
      const ruleId=typeof o.id==='string'?o.id:parent
      const fail=(message:string)=>errors.push({path,ruleId,message})
      if (Array.isArray(o.points) && o.points.some((p,i,a)=>i>0 && p[0]<=a[i-1][0])) fail('曲线横坐标须严格递增')
      if ('field' in o && !('points' in o) && !('delta' in o)) {
        if (!(typeof o.gte==='number'||typeof o.lte==='number') ||
          (typeof o.gte==='number' && typeof o.lte==='number' && o.gte>o.lte)) fail('需要有效的比较范围')
        if (path.includes('.offer.') && o.field==='self.relationship.toHelper.trust') fail('旁观者不能读取回应者的关系')
      }
      if (typeof o.exit==='number' && typeof o.enter==='number' && o.exit>o.enter) fail('退出阈值不能高于进入阈值')
      if (typeof o.intensityMin==='number' && typeof o.intensityMax==='number' && o.intensityMin>o.intensityMax) fail('强度范围错误')
      for (const [k,v] of Object.entries(o)) visit(v,path+'.'+k,ruleId)
    }
  }
  visit(value,'$')
  const expressions=new Set(m.expressions?.map(row=>row.id))
  const intents=new Set(m.intents?.map(row=>row.id))
  m.intents?.forEach((x,i)=>{
    if (!expressions.has(x.expression)) errors.push({path:'$.intents['+i+'].expression',ruleId:x.id,message:'未找到表达 '+x.expression})
  })
  for (const [key,need] of Object.entries(m.needs??{})) {
    if (need.intents?.some(x=>!intents.has(x))) errors.push({path:'$.needs.'+key+'.intents',message:'意图引用不存在'})
  }
  return errors.slice(0,32)
}

export function parseRecipe(input:string): PsychologyModule {
  if (new TextEncoder().encode(input).length>131072) throw Error('配置超过 128 KiB')
  const value:unknown=JSON.parse(input)
  const issue=validateModule(value)[0]
  if (issue) throw Error(issue.path+' · '+issue.message)
  return value as PsychologyModule
}
