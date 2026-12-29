import { useState } from 'react'
import { selectVoice, voiceKey } from '../speech'

export type Choice = { id: string; label: string }

export function localChoices(voices: SpeechSynthesisVoice[], current: string): Choice[] {
  const selected = current ? selectVoice(voices, current) : undefined
  return voices.map(voice => {
    const key = voiceKey(voice)
    return { id: selected === voice ? current : key,
      label: [voice.name, voice.lang, key === voice.name ? '' : key].filter(Boolean).join(' · ') }
  })
}

export function VoicePicker({ choices, value, change, local, required }: {
  choices: Choice[]
  value: string
  change: (value: string) => void
  local: boolean
  required: boolean
}) {
  const [query, setQuery] = useState('')
  if (!local && !choices.length) return <label>音色 ID
    <input type="text" value={value} onChange={event => change(event.target.value)}
      autoComplete="off" placeholder={required ? '填写模型支持的音色 ID' : '留空使用自动音色'} />
  </label>
  const filter = query.trim().toLowerCase()
  const matches = choices.filter(({ label, id }) => (label + ' ' + id).toLowerCase().includes(filter))
  const current = choices.find(option => option.id === value)
  return <div className="tts-picker">
    <input type="search" aria-label="搜索音色" value={query}
      placeholder={local ? '搜索名称、语言或标识' : '搜索名称或音色 ID'}
      onChange={event => setQuery(event.target.value)} />
    <select aria-label="选择音色" value={value} onChange={event => change(event.target.value)}>
      <option value="">自动音色</option>
      {value && !matches.some(option => option.id === value) &&
        <option value={value}>{current?.label ?? '已不可用 · ' + value}</option>}
      {matches.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
    </select>
    {filter && !matches.length && <p role="status">没有匹配的音色，可换个关键词。</p>}
  </div>
}
