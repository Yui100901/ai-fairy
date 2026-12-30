import type { ReactNode } from 'react'
import type { PetId } from '../preview/model'
import { appNames, petLabel, type Profile } from './model'
import { resolveChat, type ChatConfig } from '../panels/chat/binding'
import { serviceLabel } from '../panels/chat/settings/model'
import { resolveSpeech, speechPreferences, type TtsConfig } from '../voice/tts'
import { serviceLabel as voiceLabel } from '../voice/settings/Parameters'
import { TabList, TabPanel } from './Tabs'

const sections = [
  ['language', '语言模型'], ['speech', '语音模型与朗读'], ['input', '语音输入与点名'],
] as const
export type ConversationSection = typeof sections[number][0]

function targets(pet: Profile, chat: ChatConfig | undefined, tts: TtsConfig) {
  const text = resolveChat(chat, pet)
  const model = text.kind === 'direct' && chat?.services.find(s => s.serviceId === text.serviceId)
  const language = text.kind === 'off' ? '已关闭' : text.error ? '未就绪 · ' + text.error
    : text.kind === 'official' ? '官方程序 · ' + appNames[text.runtime]
    : [text.serviceSource === 'global' ? '继承默认服务' : '本只服务',
      model && serviceLabel(model, chat?.services), text.modelSource === 'pet' && '本只模型', text.model].filter(Boolean).join(' · ')
  const voice = resolveSpeech(tts, pet)
  const prefs = speechPreferences(pet)
  const service = voice.service
  const speech = prefs.disabled ? '已关闭' : voice.error || !service ? '未就绪 · ' + (voice.error ?? '请选择语音服务')
    : [prefs.serviceId ? '本只服务' : '继承默认服务', voiceLabel(service, tts.services),
      service.kind !== 'system' && service.model, Object.values(voice.sources).includes('pet') && '本只参数',
      voice.params.voice || '默认音色', voice.capabilities.speed && voice.params.speed + ' 倍速'].filter(Boolean).join(' · ')
  return { language, speech }
}

export function Conversation({ section, select, pets, id, choose, chat, tts, edit, language, speech, input }: {
  section: ConversationSection; select: (value: ConversationSection) => void
  pets: Profile[]; id?: PetId; choose: (id: PetId) => void
  chat?: ChatConfig; tts: TtsConfig; edit?: (pet: Profile, page: 'model' | 'voice') => void
  language: ReactNode; speech: ReactNode; input: ReactNode
}) {
  const pet = pets.find(p => p.id === id) ?? pets[0]
  const current = pet && targets(pet, chat, tts)
  return <>
    {pet && current && <div className="conversation-target">
      <label>查看已保存的配置<select value={pet.id} aria-label="对话目标精灵" onChange={e => choose(e.target.value)}>
        {pets.map(p => <option key={p.id} value={p.id}>{petLabel(p, pets)}</option>)}
      </select></label>
      <div><span>文字 · <bdi>{current.language}</bdi></span>
        {edit && <button type="button" onClick={() => edit(pet, 'model')}>本只模型设置</button>}</div>
      <div><span>朗读 · <bdi>{current.speech}</bdi></span>
        {edit && <button type="button" onClick={() => edit(pet, 'voice')}>本只朗读设置</button>}</div>
      <p>下方管理全局服务。文字与朗读分别授权和计费，切页会保留编辑中的草稿，保存后才生效。</p>
    </div>}
    <TabList tabs={sections} active={section} select={select} prefix="chat-" className="house-tabs conversation-tabs" label="对话设置分区" />
    {sections.map(([key]) => <TabPanel key={key} selected={section === key} id={'chat-' + key} className="house-panel" lazy>
      {{ language, speech, input }[key]}
    </TabPanel>)}
  </>
}
