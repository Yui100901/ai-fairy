import { useState } from 'react'
import { Fairy } from '../appearance/Fairy'
import { actionPose } from '../appearance/actions'
import { actions, scenes, type Scene, type Library, type Studio, type Behavior } from '../studio/model'
import { resolveBehavior, sceneAction } from '../studio/scenes'
import { petLabel, type Profile, type Patch } from './model'
import { categoryLabels, categoryScenes, planCopy, type ActionCategory } from './actionCategories'

const trigger = {
  daily: '出场和空闲时可选择小动作。打盹、散步还需各自的许可。基础呼吸与眨眼不占机会。',
  touch: '轻触、安抚、提起和叫醒分别确认后才有反馈。快捷动作只在点播时执行。',
  partners: '相遇需双方许可并满足距离、冷却和角色要求。接触、离地和移动单独授权。',
  physics: '拖动、松手和碰边由桌面判断。落地表情不改变实际轨迹。',
  jobs: '任务阶段和对话进度决定当前状态。动作不会隐藏确认、失败或改变真实进度。',
  notices: '额度、日历和电脑状态的送达由提醒设置管理。装饰动作不影响签收。',
}

export function CopyCategory({ category, roster, draft, studio, book, change }: {
  category: ActionCategory
  roster: Profile[]
  draft: Profile
  studio?: Studio
  book?: Library
  change(patch: Patch): void
}) {
  const [from, choose] = useState('')
  const [applied, mark] = useState(false)
  const others = roster.filter(p => p.enabled && p.id !== draft.id)
  if (!others.length) return null
  const source = others.find(p => p.id === from)
  const plan = source && planCopy(category, source, draft, studio, book)
  return <details className="action-copy">
    <summary>从其他精灵复制 · {categoryLabels[category]}</summary>
    <p>仅合并本类已指定的基础表现。保留权限、身份、关系和运行记录。形象专属规则需在「管理本只规则」单独核对。</p>
    <label>复制来源<select value={source?.id ?? ''} onChange={e => { choose(e.target.value); mark(false) }}>
      <option value="">选择原件…</option>
      {others.map(p => <option key={p.id} value={p.id}>{petLabel(p, roster)}</option>)}
    </select></label>
    {plan && <>
      <ul>{[...plan.changes, ...plan.skipped].map(row => <li key={row}>{row}</li>)}</ul>
      {plan.changes.length ? <button type="button" onClick={() => {
        change(plan.patch)
        choose('')
        mark(true)
      }}>复制到本只草稿</button> : <p>没有可合并的差异。</p>}
    </>}
    {applied && <p role="status">已合并到草稿，核对后点击底部「保存」。</p>}
  </details>
}

export function CategoryGuide({ category, draft, preset, visible, reveal, change, children }: {
  category: ActionCategory
  draft: Profile
  preset?: Behavior
  visible: boolean
  change?(patch: Patch): void
  reveal(page: 'basic' | 'model' | 'voice'): void
  children?: React.ReactNode
}) {
  const [preview, tryScene] = useState<Scene>()
  const local = draft.behavior
  // Display inherited draft fields only. The sample is a user-selected pose.
  const effective = resolveBehavior(local, preset, draft.dialogue?.idleSeconds)
  const scope = categoryScenes[category]
  const sample = preview && effective.event(preview)
  const action = preview && (sample?.action ?? sceneAction[preview])
  return <section className="pet-fields action-guide" aria-label={categoryLabels[category] + '说明'}>
    <p>{trigger[category]}</p>
    {category === 'daily' && <p>空闲间隔 · {effective.idleSeconds ? effective.idleSeconds + ' 秒' : '关闭'}
      {' · '}{local?.idleSeconds != null ? '本只指定' : preset?.idleSeconds != null ? '角色包' : '应用默认'}
      {' · '}继承值 {preset?.idleSeconds ?? draft.dialogue?.idleSeconds ?? 90} 秒</p>}
    {!!scope.length && <>
      {change && <div className="action-frequencies">{scope.map(scene => {
        const current = local?.events?.[scene]
        const base = preset?.events?.[scene]
        const actual = effective.event(scene)
        const source = (key: 'enabled' | 'cooldown') => current?.[key] != null ? '本只' : base?.[key] != null ? '角色包' : '默认'
        const mode = current?.enabled === false ? 'off' : current?.enabled == null && current?.cooldown == null
          ? 'inherit' : current?.cooldown === 5 ? 'often' : current?.cooldown === 60 ? 'rare' : 'custom'
        return <div key={scene}>
          <label>{scenes[scene]}响应模板<select value={mode} onChange={event => {
            const next = event.target.value
            const rule = { ...current }
            if (next === 'inherit') {
              delete rule.enabled
              delete rule.cooldown
            } else if (next === 'off') rule.enabled = false
            else {
              rule.enabled = true
              rule.cooldown = next === 'often' ? 5 : 60
            }
            const events = { ...local?.events }
            if (Object.keys(rule).length) events[scene] = rule
            else delete events[scene]
            change({ behavior: { ...local, events: Object.keys(events).length ? events : undefined } })
          }}>
            <option value="inherit">继承响应与冷却</option>
            <option value="often">积极 · 5 秒</option>
            <option value="rare">偶尔 · 60 秒</option>
            <option value="off">关闭响应</option>
            {mode === 'custom' && <option value="custom">自定义</option>}
          </select></label>
          <small>继承{base?.enabled === false ? '关' : '开'} / {base?.cooldown ?? 0} 秒 · 当前{actual.enabled ? '开' : '关'}
            （{source('enabled')}）/ {actual.cooldown} 秒（{source('cooldown')}）</small>
        </div>
      })}</div>}
      <div className="action-samples">
        {scope.map(scene => {
          const rule = effective.event(scene)
          const disabled = !rule.enabled || scene === 'idle' && effective.idleSeconds === 0
          return <button type="button" key={scene} aria-pressed={preview === scene} onClick={() =>
            tryScene(preview === scene ? undefined : scene)}>
            {scenes[scene]}预演 · {disabled ? '自动响应已关' : actions[rule.action ?? sceneAction[scene]]}
          </button>
        })}
      </div>
      {visible && action && preview && <div className="action-example">
        <Fairy key={action} target="action-preview" instanceId={draft.id} pose={actionPose(action)}
          appearance={draft.appearance} modelSettings={draft.modelSettings ?? undefined} action={action}
          packId={draft.packId} size={84} />
        <p>静音预演基础姿势 · {actions[action]}（{local?.events?.[preview]?.action ? '本只指定'
          : preset?.events?.[preview]?.action ? '角色包' : '场景默认'}）。实际表现还取决于已发布规则、素材与台词。</p>
      </div>}
    </>}
    {category === 'jobs' && <div className="action-samples">
      <button type="button" onClick={() => reveal('model')}>对话程序与模型</button>
      <button type="button" onClick={() => reveal('voice')}>朗读与音色</button>
    </div>}
    {category === 'notices' && <>
      <p>额度提醒 · {draft.alerts ? '本只已允许' : '本只已关闭'}。周期休息和本机资源的逐只动作尚未接入。</p>
      <button type="button" onClick={() => reveal('basic')}>前往本只额度设置</button>
    </>}
    {children}
  </section>
}
