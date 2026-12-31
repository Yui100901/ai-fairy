// Regenerate with Node 24. The desktop host and browser consume the same closed schema.
import { writeFileSync } from 'node:fs'
import { traitKeys, emotionKeys, limits, maxIdleStarts, voiceStyles } from '../src/psychology/config.ts'
import { needKeys, eventKinds } from '../src/psychology/protocol.ts'
const obj = (properties, required = []) => ({ type:'object', properties, required, additionalProperties:false })
const ref = name => ({$ref:'#/$defs/'+name})
const range = (minimum, maximum, type='number') => ({type, minimum, maximum})
const int = (min,max) => range(min,max,'integer')
const named = (keys, schema) => Object.fromEntries(keys.map(k=>[k,schema]))
const list = (items,maxItems=32,minItems=0) => ({type:'array',items,maxItems,minItems})
const literal = value => ({const:value})
const choice = (...values) => ({type:'string', enum:values})
const id = {type:'string',minLength:1,maxLength:64,pattern:'^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$'}
const actionId = {type:'string',pattern:'^[a-z][a-z0-9_-]{0,31}:[a-z][a-z0-9_-]{0,31}$'}
const bool={type:'boolean'}, unit=range(0,100), ms=int(0,86400000), halfLifeMs=int(1,86400000)
const on=choice(...eventKinds), priority=int(-1000,1000)
const domain = (key, fields) => fields.map(f=>key+'.'+f)
const emotions=domain('emotion',emotionKeys)
const field=choice(...domain('traits',traitKeys),...emotions,...domain('needs',needKeys),
  'mood.valence','mood.arousal','cue.intensity','memory.cooperation','memory.threat','memory.habit',
  ...domain('relationship',['trust','affection','fear','dependence','rivalry','resentment','familiarity']))
const comparison={gte:range(-100,100),lte:range(-100,100),missing:choice('reject','ignore')}
const conditions = (type='condition') => ({all:list(ref(type),12), any:list(ref(type),12)})
const behavior=Object.fromEntries(Object.entries(limits).map(([k,[lo,hi]])=>[k,
  ['patience','comfort','calmMs'].includes(k)?int(lo,hi):range(lo,hi)]))
const defs={
  traits:obj(named(traitKeys,unit)),
  program:obj({version:literal(1),enabled:bool,sourceId:id,actionId,
    catalogRevision:int(0,Number.MAX_SAFE_INTEGER),libraryRevision:int(0,Number.MAX_SAFE_INTEGER),
    slots:list(int(0,2),3,2),handoffs:list(id,2),allowFallback:bool},
    ['version','enabled','sourceId','actionId','catalogRevision','libraryRevision','slots','handoffs','allowFallback']),
  local:obj({
    idlePolicy:obj({
      window:obj({startMinute:int(0,1439),endMinute:int(0,1439)},['startMinute','endMinute']),
      maxPerDay:int(0,maxIdleStarts),
    }),
    programs:obj(named(['greet','paper','relay','comfort-in-place'],ref('program'))),
    traits:ref('traits'), locked:list(choice(...traitKeys),8), tracking:bool,
    growth:choice('off','habits','enabled'),sourceName:{type:'string',minLength:1,maxLength:48},
    overrides:obj(named(Object.keys(limits),ref('override'))),
  }),
  override:obj({mode:choice('relative','fixed','off'),value:range(0,120000)},['mode']),
  response:obj({baseline:unit,halfLifeMs,enter:unit,exit:unit,maxDelta:unit}),
  condition:obj({field,...comparison},['field']),
  curve:obj({field,points:list(list(range(-100,100),2,2),16,2)},['field','points']),
  effect:obj({field:choice(...emotions),delta:range(-100,100),multiply:list(ref('curve'),8)},['field','delta']),
  appraisal:obj({id,on,priority,group:id,...conditions(),effects:list(ref('effect'),10,1)},['id','on','effects']),
  intent:obj({id,on,priority,...conditions(),weight:range(0,1000),score:list(ref('curve'),16),
    expression:id,inertia:unit,repeatPenalty:unit,preference:range(0,4),cooldownMs:ms,fixedWeight:range(0,4000)},
    ['id','on','weight','expression']),
  expression:obj({id,variants:list(ref('variant'),32,1)},['id','variants']),
  variant:obj({sourceId:id,actionId,weight:range(0,1000),allowFallback:bool,slots:int(1,3),
    roles:list(choice('initiator','responder','observer','relay'),3,1),interrupt:choice('yield','whenIdle'),
    intensityMin:unit,intensityMax:unit,lineTag:id,voice:list(ref('voiceRule'),12)},['sourceId','actionId','weight','allowFallback']),
  voiceCondition:obj({field:choice('cue.intensity',...domain('traits',traitKeys),...emotions),
    gte:unit,lte:unit},['field']),
  voiceRule:obj({mode:choice('follow','relative','fixed','off'),...conditions('voiceCondition'),
    lineTag:id,speed:range(0.1,10),pitch:range(0,2),style:choice(...Object.keys(voiceStyles))},['mode']),
  dependency:obj({sourceId:id,major:int(1,65535),actions:list(actionId,256)},['sourceId','major','actions']),
  need:obj({enabled:bool,initial:unit,perMinute:unit,cost:unit,recovery:unit,recoveryPerMinute:unit,
    enter:unit,exit:unit,intents:list(id),cooldownMs:ms,dailyLimit:int(0,1000)}),
  development:obj({id,on,trait:choice(...traitKeys),minSessions:int(1,1000),minDays:int(1,365),
    minPartners:int(1,100),step:range(-1,1),limit:range(0,15),halfLifeMs:int(1,31536000000)},
    ['id','on','trait','minSessions','minDays','minPartners','step','limit','halfLifeMs']),
  observerCondition:obj({field:choice('cue.intensity',...domain('self.traits',traitKeys),'self.relationship.toHelper.trust'),...comparison},['field']),
  social:obj({id,on,roles:obj({actor:literal('previous.initiator'),guest:literal('previous.responder'),helper:literal('eligibleObserver')},['actor','guest','helper']),
    observer:obj({sameScreen:literal(true),distance:literal('near'),limit:literal(1)},['sameScreen','distance','limit']),
    offer:obj({by:literal('helper'),to:literal('guest'),...conditions('observerCondition')},['by','to']),
    accept:obj({by:literal('guest'),...conditions('observerCondition')},['by']),program:id,
    limits:obj({maxHops:literal(1),maxParticipants:literal(3),ttlMs:int(1,180000),cooldownMs:int(0,86400000)},
      ['maxHops','maxParticipants','ttlMs','cooldownMs']),onUnavailable:literal('quiet')},
    ['id','on','roles','observer','offer','accept','program','limits','onUnavailable']),
}
const schema={
  $schema:'https://json-schema.org/draft/2020-12/schema',title:'AI Fairy Psychology v1',
  ...obj({format:literal('ai-fairy-psychology'),version:literal(1),id,revision:int(1,2147483647),
    dependencies:list(ref('dependency')),traits:ref('traits'),response:obj(named(emotionKeys,ref('response'))),
    behavior:obj(behavior),mood:obj({halfLifeMs}),appraisal:list(ref('appraisal'),128),
    intents:list(ref('intent'),128),expressions:list(ref('expression'),128),
    relationship:obj({...named(['trustGiven','trustReceived','affection','retreatFear','cap'],range(0,20)),
      memoryRole:choice('initiator','responder','observer'),repeatFactor:range(0,1),halfLifeMs:int(1,600000),windowMs:int(1,600000)}),
    needs:obj(named(needKeys,ref('need'))),development:list(ref('development')),social:list(ref('social'))},
    ['format','version','id','revision']),
  $defs:defs,
}
writeFileSync(new URL('../docs/psychology.schema.json',import.meta.url),JSON.stringify(schema,null,2)+'\n')
