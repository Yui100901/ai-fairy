import { DockSettings } from '../pet/DockSettings'
import { useEffect, useState, type ReactNode } from 'react'
import { CoveredPreviews } from '../appearance/previewVisibility'
import { PetLifeSettings, type LifePage } from '../social/Settings'
import type { useLifeSettings } from '../social/useLife'
import type { Profile } from './model'
import { TabList, TabPanel } from './Tabs'
import './interaction.css'

export const interactionLabels = {
  user: '用户互动', social: '精灵间互动', work: '工作联动', rules: '行为规则',
} as const
export type InteractionPage = keyof typeof interactionLabels
export type InteractionLife = Pick<ReturnType<typeof useLifeSettings>, 'value' | 'save' | 'failed' | 'refresh'>

interface Props {
  prefix: string
  page: InteractionPage
  select: (id: InteractionPage) => void
  visible: boolean
  pet: Profile
  life?: InteractionLife
  onPending: (page?: LifePage) => void
  onBusy: (busy: boolean) => void
  shortcuts: ReactNode
  work?: ReactNode
  rules?: ReactNode
}

export function InteractionSettings({ prefix, page, select, visible, pet, life, onPending, onBusy,
  shortcuts, work, rules }: Props) {
  // Keep the shared draft alive while refreshing the roster. Stale values are read-only.
  const [lastLife, rememberLife] = useState(life?.value)
  useEffect(() => { if (life?.value) rememberLife(life.value) }, [life?.value])
  const preferences = life?.value ?? lastLife
  const available = { user: true, social: !!life, work: !!work && pet.enabled, rules: !!rules }
  const active = available[page] ? page : 'user'
  const tabs = (Object.keys(interactionLabels) as InteractionPage[])
    .filter(id => available[id]).map(id => [id, interactionLabels[id]] as const)
  const multiple = tabs.length > 1

  function panel(id: InteractionPage, content: ReactNode) {
    if (!available[id]) return null
    if (!multiple) return <div className="interaction-only">{content}</div>
    return <TabPanel className="interaction-panel" id={prefix + id} selected={active === id} lazy>
      <fieldset disabled={active !== id}>
        <CoveredPreviews.Provider value={!visible || active !== id}>{content}</CoveredPreviews.Provider>
      </fieldset>
    </TabPanel>
  }
  const status = life && !life.value && (life.failed
    ? <button type="button" className="edit" onClick={() => void life.refresh()}>重试读取桌面互动</button>
    : <p role="status">正在读取互动偏好…</p>)
  function preferencePanels(user?: ReactNode, social?: ReactNode) {
    return <>
      {panel('user', <>{status}{user}{life && visible && page === "user" && <DockSettings id={pet.id} />}{shortcuts}</>)}
      {panel('social', <>{status}{social}</>)}
    </>
  }
  return <div className="interaction-settings">
    {multiple && <TabList className="interaction-tabs" tabs={tabs} label="互动设置分区"
      prefix={prefix} active={active} select={select} />}
    {life && preferences
      ? <PetLifeSettings pet={pet} value={preferences} readOnly={!life.value} save={life.save}
          onPending={onPending} onBusy={onBusy}>{preferencePanels}</PetLifeSettings>
      : preferencePanels()}
    {panel('work', visible && active === 'work' && work)}
    {panel('rules', rules)}
  </div>
}
