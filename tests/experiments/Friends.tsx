import { useEffect, useReducer, useRef, useState } from 'react'
import { FriendsLab, cost, dailyLimit, ids, maxFee, maxRounds, topics,
  type Endpoint, type Original, type Send, type Topic } from './friendsLab'

const simulate: Send = (service, { events, topic }, signal) => new Promise((resolve, reject) => {
  const timer = window.setTimeout(() => {
    signal.removeEventListener('abort', abort)
    resolve(events.length ? events.join(' ') : topic === topics[0] ? (service === 'A' ? '叫它云朵日吧。' : '我选风铃日。') : '我没有获准查看共同经历。')
  }, 900)
  function abort() { window.clearTimeout(timer); reject(new Error('stopped')) }
  signal.addEventListener('abort', abort, { once: true })
})

const alias = { codex: '白白', antigravity: '小星', dsh: '鲸鲸' }
const original = { codex: '小白', antigravity: '星星', dsh: '小鲸' }

export function Friends() {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const [lab] = useState(() => new FriendsLab(simulate, redraw))
  const [first, pickFirst] = useState<Original>('codex')
  const [second, pickSecond] = useState<Original>('antigravity')
  const [now, setNow] = useState(() => new Date(2026, 0, 1, 12).getTime())
  const [note, setNote] = useState('')
  const [visible, select] = useState<'both' | Original>('both')
  const [topic, choose] = useState<Topic>(topics[1])
  const [rounds, setRounds] = useState(2)
  const [fee, setFee] = useState(6)
  const count = useRef(0)
  const last = useRef(0)
  useEffect(() => () => lab.stop(), [lab])
  const options = ids.map(id => <option key={id} value={id}>{lab.pets[id].name}</option>)
  const pair = lab.pair
  const score = lab.score(now)
  const review = lab.review
  function trigger(action: 'paper' | 'together' | 'duplicate' | 'copy') {
    if (!pair) return
    if (action === 'paper' || action === 'together') last.current = ++count.current
    const ok = lab.interact({ id: pair[0], copy: action === 'copy' }, { id: pair[1] }, 'sim-' + last.current,
      action === 'together' ? { type: 'together', seconds: 15 } : { type: 'paper', delivered: true }, now)
    setNote(ok ? '友谊 +1，新增一条本地摘要。' : '未计分。仅限原件，重复、冷却中和超出每日上限的互动不计分。')
  }

  return <section aria-label="双宠友谊">
    <h2>双宠友谊与共同经历</h2>
    <p>仅使用本页的虚拟精灵、时钟和服务，不联网也不计费。刷新后数据清空。</p>
    <fieldset>
      <legend>点名与发言顺序</legend>
      <label>先发言<select disabled={lab.busy} value={first} onChange={e => pickFirst(e.target.value as Original)}>{options}</select></label>
      <label>后发言<select disabled={lab.busy} value={second} onChange={e => pickSecond(e.target.value as Original)}>{options}</select></label>
      <button disabled={lab.busy || first === second} onClick={() => {
        lab.invite(first, second)
        last.current = 0
        select('both')
        setNote('')
      }}>{pair ? '重新邀请并清除授权' : '邀请两位'}</button>
      {first === second && <p>请选择两只不同的精灵。</p>}
      {pair?.map(id => {
        const p = lab.pets[id]
        return <div key={id} className="actions">
          <strong>{p.name} · {p.look}</strong>
          <label>目标服务<select aria-label={p.name + '的目标服务'} value={p.service} onChange={e => lab.rebind(id, e.target.value as Endpoint)}>
            <option value="A">模拟 A · 每次 1 分</option><option value="B">模拟 B · 每次 2 分</option>
          </select></label>
          <button onClick={() => lab.restyle(id, p.name === original[id] ? alias[id] : original[id])}>改名换装</button>
          <button onClick={() => lab.remove(id)}>移除{p.name}</button>
        </div>
      })}
    </fieldset>
    {pair && <>
      <fieldset>
        <legend>本地互动 · 友谊 {score.points}</legend>
        <p>今日 {score.today}/{dailyLimit} 次 · {score.remaining ? '冷却剩余 ' + score.remaining / 1000 + ' 秒' : '可以互动'}。每次间隔 1 分钟。</p>
        <button onClick={() => trigger('together')}>同屏 15 秒</button>
        <button onClick={() => trigger('paper')}>传纸团</button>
        <button disabled={!last.current} onClick={() => trigger('duplicate')}>重放上次事件</button>
        <button onClick={() => trigger('copy')}>分身传纸团</button>
        <button onClick={() => setNow(now + 60_000)}>前进 1 分钟</button>
        <button onClick={() => setNow(now + 86_400_000)}>前进 1 天</button>
        <button onClick={() => { lab.reset(); setNote('') }}>重置友谊并删除摘要</button>
        {note && <p>{note}</p>}
      </fieldset>
      <fieldset>
        <legend>共同经历 · 默认仅本机</legend>
        <p>只会发送你确认的摘要，不包含私人资料和其他成员的回答。撤销、删除或退出会中断对话，已发出的内容无法收回。</p>
        {lab.events.length === 0 ? <p>先模拟一次有效互动。</p> : <>
          <label>可见对象<select disabled={lab.busy} value={visible} onChange={e => { lab.discard(); select(e.target.value as Original | 'both') }}>
            <option value="both">两位成员</option>
            {pair.map(id => <option key={id} value={id}>仅{lab.pets[id].name}</option>)}
          </select></label>
          <ol>{lab.events.map(event => {
            const viewers = lab.viewers(event.id)
            return <li key={event.id}>{event.text} · {viewers.map(v => lab.pets[v.id].name + ' → ' + v.service).join('、') || '仅本机'}
              <button disabled={lab.busy} onClick={() => lab.stage(event.id, visible === 'both' ? [...pair] : [visible])}>核对分享</button>
              {!!viewers.length && <button onClick={() => lab.revoke(event.id)}>撤销分享</button>}
              <button onClick={() => lab.revoke(event.id, true)}>删除摘要</button>
            </li>
          })}</ol>
          {review && <div>
            <p>将「{review.event.text}」提供给 {review.viewers.map(v => lab.pets[v.id].name + ' → 模拟服务 ' + v.service).join('、')}，替换该摘要原有授权。</p>
            <button onClick={() => lab.confirm()}>确认分享范围</button>
            <button onClick={() => lab.discard()}>取消</button>
          </div>}
        </>}
      </fieldset>
      <fieldset>
        <legend>轮流回应</legend>
        <p>每轮按 {pair.map(id => lab.pets[id].name + '（' + lab.pets[id].service + '）').join(' → ')} 发言，各一次。每轮模拟 {pair.reduce((sum, id) => sum + cost[lab.pets[id].service], 0)} 分。</p>
        <label>话题<select disabled={lab.busy} value={topic} onChange={e => choose(e.target.value as Topic)}>
          {topics.map(t => <option key={t}>{t}</option>)}
        </select></label>
        <label>最多轮数<select disabled={lab.busy} value={rounds} onChange={e => setRounds(Number(e.target.value))}>
          {Array.from({ length: maxRounds }, (_, i) => <option key={i}>{i + 1}</option>)}
        </select></label>
        <label>上限（模拟分）<select disabled={lab.busy} value={fee} onChange={e => setFee(Number(e.target.value))}>
          {Array.from({ length: maxFee }, (_, i) => <option key={i}>{i + 1}</option>)}
        </select></label>
        <button disabled={lab.busy || !!review} onClick={() => void lab.start(topic, rounds, fee)}>开始对话</button>
        <button disabled={!lab.busy} onClick={() => lab.stop()}>停止</button>
        <p>本次已用 {lab.spent} 分，下一次请求超出上限即停。</p>
        <ol>{lab.replies.map(reply => <li key={reply.round + reply.id}>第 {reply.round} 轮 · {lab.pets[reply.id].name}（{reply.service}） {reply.text}</li>)}</ol>
      </fieldset>
    </>}
    <p role="status">{lab.status}</p>
  </section>
}
