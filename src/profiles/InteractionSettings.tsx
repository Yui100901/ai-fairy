import { DockSettings } from '../pet/DockSettings'
import { useEffect, useState, type ReactNode } from 'react'
import { CoveredPreviews } from '../appearance/previewVisibility'
import { PetLifeSettings, type LifePage } from '../social/Settings'
import type { useLifeSettings } from '../social/useLife'
import type { PetStudio } from '../studio/Modules'
import type { Scene } from '../studio/model'
import type { Patch, Profile } from './model'
import { TabList } from './Tabs'
import { PsychologyPanel } from './PsychologyPanel'
import { categoryLabels, categoryScenes, isCategory } from './actionCategories'
import { CategoryGuide } from './ActionCategory'
import './interaction.css'

const legacy = { user: '用户互动', social: '精灵间互动', work: '工作联动', rules: '行为规则' } as const
const psychology = { traits: '性格与心理', debug: '查看心理状态' } as const
export const interactionLabels = { ...legacy, ...categoryLabels, ...psychology }
export type InteractionPage = keyof typeof interactionLabels
export type InteractionLife = Pick<ReturnType<typeof useLifeSettings>, 'value' | 'save' | 'failed' | 'refresh'>

interface Props {
  prefix: string
  page: InteractionPage
  select: (id: InteractionPage) => void
  visible: boolean
  pet: Profile
  draft: Profile
  group: boolean
  roster: Profile[]
  studio?: PetStudio
  change(patch: Patch): void
  reveal(page: 'basic' | 'model' | 'voice'): void
  life?: InteractionLife
  onPending: (page?: LifePage) => void
  onBusy: (busy: boolean) => void
  onPsychologyDirty: (dirty: boolean) => void
  openParts?: () => void
  shortcuts: ReactNode
  work?: ReactNode
  reminderSettings?: ReactNode
  rules?: (scenes?: readonly Scene[]) => ReactNode
}

// Reuse each actual editor across the original deep links and the category view.
// Keep hidden drafts disabled. Never subscribe to a new channel just for navigation.
function Section({ active, visible, children }: { active: boolean; visible: boolean; children: ReactNode }) {
  const [visited, visit] = useState(false)
  useEffect(() => { if (active) visit(true) }, [active])
  if (!active && !visited) return null
  return <fieldset disabled={!active} hidden={!active}>
    <CoveredPreviews.Provider value={!visible || !active}>{children}</CoveredPreviews.Provider>
  </fieldset>
}

export function InteractionSettings({ prefix, page, select, visible, pet, life, onPending, onBusy,
  shortcuts, work, reminderSettings, rules, draft, group, roster, studio, change, reveal, onPsychologyDirty, openParts }: Props) {
  const [lastLife, rememberLife] = useState(life?.value)
  useEffect(() => { if (life?.value) rememberLife(life.value) }, [life?.value])
  const preferences = life?.value ?? lastLife
  const available = { user: true, social: !!life, work: !!work && pet.enabled, rules: !!rules }
  const old = Object.hasOwn(legacy, page)
  const active = old && !available[page as keyof typeof legacy] ? 'user' : page
  const category = isCategory(active) ? active : undefined
  const scope = category && categoryScenes[category]
  const psychological = active === 'traits' || active === 'debug'
  const ids: InteractionPage[] = old
    ? (Object.keys(legacy) as (keyof typeof legacy)[]).filter(id => available[id])
    : psychological ? ['traits', 'debug'] : Object.keys(categoryLabels) as InteractionPage[]
  const showTabs = ids.length > 1
  const user = active === 'user' || active === 'touch' || active === 'physics' || active === 'daily'
  const social = active === 'social' || active === 'partners'
  const showRules = active === 'rules' || !!scope?.length
  const showWork = active === 'work' || active === 'jobs'

  function preferencePanels(personal?: ReactNode, partners?: ReactNode) {
    return <>
      <Section active={user} visible={visible}>
        {personal}
        {life && visible && (active === 'user' || active === 'physics') && <DockSettings id={pet.id} />}
        {(active === 'user' || active === 'touch') && shortcuts}
      </Section>
      <Section active={social} visible={visible}>{partners}</Section>
    </>
  }
  return <div className="interaction-settings">
    {showTabs && <TabList className={'interaction-tabs' + (category ? ' action-tabs' : '')}
      tabs={ids.map(id => [id, interactionLabels[id]] as const)} label={old ? '互动设置分区' : psychological ? '心理设置' : '动作场景'}
      prefix={prefix} active={active} select={select} />}
    {showTabs && ids.filter(id => id !== active).map(id => <div key={id} hidden role="tabpanel"
      id={prefix + id} aria-labelledby={'tab-' + prefix + id} />)}
    <div className="interaction-panel" id={prefix + active} role={showTabs ? 'tabpanel' : undefined}
      aria-labelledby={showTabs ? 'tab-' + prefix + active : undefined} tabIndex={showTabs ? 0 : undefined}
      ref={node => { if (node && node.dataset.page !== active) { node.dataset.page = active; node.scrollTop = 0 } }}>
      <div className="action-switch" role="group" aria-label="互动快捷入口">
        {openParts && <button type="button" onClick={openParts}>部位互动</button>}
        {!psychological && <>
          <button type="button" onClick={() => select('traits')}>性格与心理</button>
          <button type="button" onClick={() => select('debug')}>查看心理状态</button>
        </>}
        <button type="button" className="action-mode-switch" onClick={() => select(category ? 'user' : 'daily')}>
          {category ? '原互动分区' : '按六类动作设置'}</button>
      </div>
      {group && <p className="follow-note">正在设置原件。临时分身共用本只偏好，不单独建档。</p>}
      {category && <CategoryGuide key={category} category={category} draft={draft} visible={visible}
        change={rules ? change : undefined} preset={draft.packId ? studio?.presets?.[draft.packId] : undefined} reveal={reveal}>
        {category === 'notices' && <>
          <label>网速<select value={draft.networkStrip ?? 'off'}
            onChange={e => change({ networkStrip: e.target.value as Profile['networkStrip'] })}>
            <option value="off">关闭</option>
            <option value="hover">鼠标靠近显示</option>
            <option value="always">常驻</option>
          </select></label>
          <p>底部保存后仅原件显示。请在「监控授权」允许「整机下载和上传速度」。显示与越线提醒独立。</p>
          <small>↓ 下载 · ↑ 上传。每列 78 像素，B/s 取整，KB/s、MB/s 按 1000 进位，保留一位小数。</small>
        </>}
        {!!scope?.length && rules && <p>场景响应与台词用底部「保存」。动作库规则单独保存，临时打断由桌面统一处理。</p>}
        {!!scope?.length && !rules && <p>当前未提供动作库规则编辑，仅预演基础姿势。</p>}
        {!life && (social || user) && <p>桌面互动需在支持的桌面版设置。</p>}
        {showWork && !available.work && <p>当前未提供工作状态联动。</p>}
      </CategoryGuide>}
      {life && !life.value && (user || social) && (life.failed
        ? <button type="button" className="edit" onClick={() => void life.refresh()}>重试读取桌面互动</button>
        : <p role="status">正在读取互动偏好…</p>)}
      {life && preferences
        ? <PetLifeSettings pet={pet} value={preferences} readOnly={!life.value} save={life.save}
            category={category} roster={roster} onPending={onPending} onBusy={onBusy}>{preferencePanels}</PetLifeSettings>
        : preferencePanels()}
      {visible && showWork && available.work && work}
      {reminderSettings && <Section active={active === 'notices'} visible={visible}>{reminderSettings}</Section>}
      {rules && <Section active={showRules} visible={visible}>{rules(scope)}</Section>}
      {(['traits', 'debug'] as const).map(mode => <Section key={mode} active={active === mode} visible={visible}>
        <PsychologyPanel pet={pet} mode={mode} temperament={preferences?.config.pets[pet.id]?.temperament}
          onEdit={() => select(mode === 'debug' ? 'traits' : 'partners')} visible={visible && active === mode} onBusy={onBusy}
          onDirty={mode === 'traits' ? onPsychologyDirty : ignoreDraft} />
      </Section>)}
    </div>
  </div>
}
const ignoreDraft = () => {}
