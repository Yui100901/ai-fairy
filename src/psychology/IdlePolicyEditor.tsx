import { maxIdleStarts, type IdlePolicy } from './config'

function time(minutes:number){
  return [Math.floor(minutes/60),minutes%60].map(n=>String(n).padStart(2,'0')).join(':')
}

export function IdlePolicyEditor({value={},change}:{
  value?:IdlePolicy
  change:(next:IdlePolicy|undefined)=>void
}){
  const {window,maxPerDay}=value
  function set(key:keyof IdlePolicy, patch:IdlePolicy){
    const next={...value,...patch}
    if(patch[key]===undefined) delete next[key]
    change(Object.keys(next).length?next:undefined)
  }
  return <details>
    <summary>本只空闲限制 · {window?time(window.startMinute)+'–'+time(window.endMinute):'全天'} · {maxPerDay===undefined?'不限次数':'每天最多 '+maxPerDay+' 次'}</summary>
    <p>按电脑本地时间限制主动空闲表现。所有分身共用次数，停用心理配方后仍生效。手动操作、提醒和工作状态不受影响。</p>
    <div className="mind-row">
      <label><input type="checkbox" checked={!!window}
        onChange={e=>set('window',e.target.checked?{window:{startMinute:540,endMinute:1260}}:{})}/>限制空闲时段</label>
      {window && (['startMinute','endMinute'] as const).map(key=>
        <label key={key}>{key==='startMinute'?'开始时间':'结束时间'}
          <input type="time" step={60} value={time(window[key])} onChange={e=>{
            if(Number.isFinite(e.target.valueAsNumber))
              set('window',{window:{...window,[key]:e.target.valueAsNumber/60000}})
          }}/>
        </label>)}
    </div>
    {window&&<p>包含开始时间，不含结束时间。结束早于开始表示跨午夜，两者相同时全天可用。</p>}
    <div className="mind-row">
      <label><input type="checkbox" checked={maxPerDay!==undefined}
        onChange={e=>set('maxPerDay',e.target.checked?{maxPerDay:10}:{})}/>限制每日主动次数</label>
      {maxPerDay!==undefined&&<label>每天最多
        <input type="number" min={0} max={maxIdleStarts} step={1} value={maxPerDay}
          onChange={e=>set('maxPerDay',{maxPerDay:Number(e.target.value)})}/> 次</label>}
    </div>
    {maxPerDay!==undefined&&<p>可填 0–{maxIdleStarts}。0 关闭主动空闲表现。实际起播才计一次，午夜换日，换装或重启不补发。</p>}
  </details>
}
