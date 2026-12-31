import { useState } from 'react'
import type { ActionId } from '../appearance/actionProtocol'
import { builtinLibrary } from '../appearance/builtinLibrary'
import { browserProjection } from '../play/projection'
import { legacyKeys, rehearsal } from '../play/score'
import { ScorePreview } from '../play/ScorePreview'
import { defaults } from '../profiles/model'
import type { Frame, Step } from '../psychology/debugger/timeline'

const programs:Partial<Record<Step['kind'],ActionId>>={
  'social.ball.near':'social:paper','social.encounter':'social:greet','social.threat.started':'social:threat',
  'social.retreat.completed':'social:retreat','social.watch.started':'social:watch','social.relay.completed':'social:paper',
}
function projection(frame:Frame) {
  const variant=frame.detail?.decision?.chosen?.target
  const social=programs[frame.item.kind]
  const id=social??(variant?.sourceId==='builtin'?variant.actionId:undefined)
  if(!id||!frame.detail || frame.item.outcome!=='complete') return
  const roles=social?[frame.item.peer,frame.item.who]:[frame.item.who]
  const pets=defaults().pets
  const cast=roles.map((name,i)=>({...pets[i%pets.length]!,id:'trial-'+name,name}))
  const variants=Object.fromEntries([...legacyKeys.keys()].map(k=>[k,1]))
  try {
    const {segments}=browserProjection(builtinLibrary,id,roles.map(()=>({variants,contacts:[]})))
    const score=rehearsal({id,name:'合成预演 · '+id,slots:cast.length,segments,entries:['demo'],tags:[]},cast.map(()=>legacyKeys))
    return {cast,score}
  } catch {return}
}

export default function Stage({frame}:{frame:Frame}) {
  const [preview,open]=useState(false)
  const result=projection(frame)
  if(!result) return <small>本步无可预演的内置片段，保留逻辑结果。</small>
  return <>
    <button type="button" onClick={()=>open(true)}>在合成舞台查看片段</button>
    {preview && <ScorePreview {...result} autoPlay={false}
      still={window.matchMedia?.('(prefers-reduced-motion: reduce)').matches??false} close={()=>open(false)}/>}
  </>
}
