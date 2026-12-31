import { invoke, isTauri } from '@tauri-apps/api/core'
import { type Local, type Trait, type Traits, type PsychologyModule } from './config'
import { validateModule, validateLocal } from './validation'

export interface GrowthView {
  revision: number
  offsets: Partial<Traits>
  lastStep: Partial<Record<Trait, number>>
  habitCount: number
}
export interface Snapshot {
  development?: GrowthView
  revision: number
  enabled: boolean
  module: PsychologyModule | null
  local: Local
  problem?: string
}
export interface Preset { name: string; module: PsychologyModule; history?:PsychologyModule[] }
export interface Shelf { revision:number; presets:Preset[]; problem?:string }

const originals = new Map<string,Snapshot>()
let shelf:Shelf={revision:0,presets:[]}
export const emptySnapshot = ():Snapshot => ({revision:0,enabled:false,module:null,local:{}})
export async function readPsychology(id:string):Promise<Snapshot> {
  return isTauri()? invoke('read_psychology',{id}) : structuredClone(originals.get(id)??emptySnapshot())
}
export async function myPsychology(): Promise<Snapshot> {
  return isTauri()? invoke('my_psychology'):emptySnapshot()
}
export async function savePsychology(id:string, snapshot:Snapshot):Promise<Snapshot> {
  const {revision:expectedRevision,enabled,module,local}=snapshot
  if (snapshot.problem || (enabled && !module)) throw Error(snapshot.problem || '请先选择性格模板')
  const problem = (module && validateModule(module)[0]) || validateLocal(local)[0]
  if (problem) throw Error(problem.path+' · '+problem.message)
  if (isTauri()) return invoke('save_psychology',{id,expectedRevision,enabled,module,local})
  if ((originals.get(id)?.revision??0)!==expectedRevision) throw Error('配置冲突，请重新读取')
  const saved={revision:expectedRevision+1,enabled,module,local}
  originals.set(id,structuredClone(saved))
  return structuredClone(saved)
}
export async function readShelf():Promise<Shelf> {
  return isTauri()?invoke('read_psychology_presets'):structuredClone(shelf)
}
export async function saveShelf({presets,revision:expectedRevision,problem}:Shelf):Promise<Shelf> {
  if (problem) throw Error(problem)
  const ids=new Set<string>(),names=new Set<string>()
  if (presets.length>64 || new TextEncoder().encode(JSON.stringify(presets)).length > 2097152)
    throw Error('预设库最多 64 项、2 MiB')
  for (const {name,module,history=[]} of presets) {
    if(history.length>4||history.some(x=>x.id!==module.id||validateModule(x).length))throw Error('仅保留同一配方的四份有效历史版本')
    if (!name || name.trim()!==name || [...name].length>48 || /\p{Cc}/u.test(name) || names.has(name) || ids.has(module.id))
      throw Error('请使用不重复的编号与 1–48 字符名称')
    const issue=validateModule(module)[0]
    if (issue) throw Error(issue.path+' · '+issue.message)
    ids.add(module.id)
    names.add(name)
  }
  if (isTauri()) return invoke('save_psychology_presets',{expectedRevision,presets})
  if (shelf.revision!==expectedRevision) throw Error('预设库已更新，请重新读取')
  shelf={revision:expectedRevision+1,presets:structuredClone(presets)}
  return structuredClone(shelf)
}

export async function resetDevelopment(id: string, snapshot: Snapshot, scope: Trait | 'habits' | 'offsets'): Promise<GrowthView> {
  if (!snapshot.development || !isTauri()) throw Error('本机成长记录不可用')
  return invoke('reset_psychology_growth', {
    id, expectedRevision: snapshot.revision, growthRevision: snapshot.development.revision, scope,
  })
}
