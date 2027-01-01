import { invoke } from '@tauri-apps/api/core'
import { useState } from 'react'
import { ChatPanel } from '../panels/chat/ChatPanel'
import { PrivateEditor } from '../panels/chat/memory/Editor'
import { ChatSettings } from '../panels/chat/settings'
import type { ModelSettings } from '../panels/chat/settings/model'
import { PetModel } from '../panels/chat/settings/PetModel'
import type { Snapshot } from '../profiles/model'
import { ApplyPersona } from '../studio/Modules'
import { TtsSettings } from '../voice/settings'
import { Destination } from '../voice/settings/Audition'
import { useSpeech } from '../voice/speech'
import { resolveSpeech } from '../voice/tts'
import type { Info } from './host'
import { chat, useServices } from './services'

const modelApi: Pick<ModelSettings, 'save' | 'status' | 'test'> = {
  save: (revision, edit) => invoke('save_chat', { revision, edit }),
  status: () => invoke('chat_status'),
  test: (revision, test) => invoke('test_chat', { revision, ...test }),
}

export function ServicesPanel({ state }: { state: Info }) {
  const { available, model, memory, voice, network, failed, pet, pets, snapshot, tts, speechEnabled } = useServices(state)
  const [focus, open] = useState(false)
  const [busy, lock] = useState(false)
  const [message, report] = useState('')
  const [problem, error] = useState('')
  const quiet = state.preferences.muted
  const speech = useSpeech(!quiet && speechEnabled, snapshot?.tts, pets, tts, speechEnabled)
  if (!available) return null
  if (failed) return <p role="alert">本只的服务设置不可用。仍可离线陪伴，请检查存档和程序版本。</p>
  if (!snapshot) return null
  const { content } = state
  const { service } = snapshot.tts ? resolveSpeech(snapshot.tts, pet) : {}
  const settings: ModelSettings = { ...modelApi, snapshot, preview: false, readOnly: busy, solo: true }
  const remote = network && service?.enabled && service.kind !== 'system' && service
  const canRead = remote && content?.libraryId && content.autoLines
  const ask = canRead ? { libraryId: content.libraryId, revision: remote.revision, serviceId: remote.serviceId } : null

  async function run(task: () => Promise<string | void | Snapshot>) {
    if (busy) return
    lock(true)
    error('')
    report('')
    try {
      const result = await task()
      // useServices refreshes the snapshot on solo-services-changed. Only show explicit notices.
      if (typeof result === 'string') report(result)
    } catch (e) {
      error(typeof e === 'string' ? e : '无法更新设置，请重新打开本只设置后再试。')
    } finally { lock(false) }
  }

  return <>
    <section className="solo-services" aria-label="本只服务">
      {model && <>
        <div className="solo-identity">
          <strong>本只对话</strong>
          <button disabled={busy} className="solo-primary" onClick={() => open(true)}>与{pet.name}聊天</button>
        </div>
        <p>先添加模型服务，再为本只选择。发送前可核对目标、传输内容和授权。</p>
        <ChatSettings settings={settings} />
        <details>
          <summary>选择聊天模型</summary>
          <PetModel settings={settings} pet={pet} grouped={!!pet.group} lock={lock} saved={() => {}} />
        </details>
      </>}
      {memory && <>
        {content?.persona && <details>
          <summary>作者的公开人设</summary>
          <ApplyPersona pet={pet} persona={content.persona} run={run} />
        </details>}
        <PrivateEditor petId={pet.id} preview={false} />
      </>}
      {voice && snapshot.tts && <fieldset disabled={busy}>
        <legend>朗读与原音</legend>
        <p>随包原音按台词设置播放，无需开启朗读，静音时停止。缺少原音时不会自动购买合成语音。{quiet && '当前静音。'}</p>
        <label><input type="checkbox" checked={speechEnabled}
          onChange={e => {
            const enabled = e.target.checked
            void run(() => invoke<Snapshot>('solo_voice', { revision: pet.revision, enabled }))
          }} />允许本只朗读</label>
        {speechEnabled && <>
          <TtsSettings solo visible={!focus} config={snapshot.tts} pets={pets} speech={speech} api={tts} readOnly={busy}
            save={async (config, change) => { await invoke('save_tts', { config, change }) }} />
          {remote && ask && <section className="solo-consent">
            <strong>允许自动朗读场景台词</strong>
            <Destination service={remote} />
            <p>触发时会发送该句文字、音色及合成参数，服务可能逐次收费。共 {content?.autoLines} 句允许合成。分身共用一次播放。</p>
            <button onClick={() => void run(() => invoke<Snapshot>('solo_grant',
              { revision: pet.revision, permission: pet.grant ? null : ask }))}>
              {pet.grant ? '撤销场景朗读授权' : '确认授权场景朗读'}
            </button>
          </section>}
          {!network && <p>仅可选择本机音色。缺少可用音色时保留文字或原音。</p>}
        </>}
      </fieldset>}
      {message && <p role="status">{message}</p>}
      {problem && <p role="alert">{problem}</p>}
    </section>
    {model && <ChatPanel pets={pets} replyCatalog={content?.catalog ?? null} modelSettings={settings} api={chat} speech={speech}
      focus={focus ? { petId: pet.id, serial: 1 } : undefined} onClose={() => open(false)}
      configure={() => open(false)} />}
  </>
}
