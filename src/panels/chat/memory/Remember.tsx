import { useState } from 'react'
import type { Profile } from '../../../profiles/model'
import { load, save, type PrivateProfile } from './api'

// Use only the user's own words. Even explicit intent opens an editable form.
export function intent(text: string) {
  return text.match(/^(?:请|帮我|请帮我)?(?:记住|记一下|记下)[：:，,\s]*(.+)$/u)?.[1]?.trim()
}

export function Remember({ pet, prompt }: { pet: Profile; prompt: string }) {
  const [profile, set] = useState<PrivateProfile>()
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  const [topic, title] = useState('')
  const [text, write] = useState('')
  const [temporary, choose] = useState(false)
  const suggested = intent(prompt)
  async function begin() {
    lock(true)
    fail('')
    try {
      const current = await load(pet.id)
      if (current.personaRevision !== pet.chat?.personaRevision || current.memoryRevision !== pet.chat?.memoryRevision) {
        fail('资料已更新，请重新打开本只精灵的设置。')
        return
      }
      set(current)
      choose(current.sessionOnly)
      write(suggested || prompt)
      title('')
    } catch { fail('无法读取私人资料，请在精灵设置中检查本机存储。') }
    finally { lock(false) }
  }
  async function commit(current: PrivateProfile) {
    lock(true)
    fail('')
    try {
      await save({ ...current, sessionOnly: temporary }, {
        type: 'put', enable: !current.enabled, topic, text, source: 'user', tags: [], pinned: false,
      })
      set(undefined)
    } catch (e) { fail(typeof e === 'string' ? e : '未保存，请检查资料版本和系统保管状态。') }
    finally { lock(false) }
  }
  return <div className="remember-fact">
    {!profile ? <button type="button" disabled={busy} onClick={() => void begin()}>
      {suggested ? '确认要记住的内容' : '记住这条'}</button> : <>
      {!profile.enabled && profile.memoryRevision > 0
        ? <p>长期记忆已关闭，请在精灵设置中重新开启。</p>
        : <>
          <p>只存入{pet.name}的本机资料。新会话可预览并发送给已授权的模型，保存后结束当前会话。删除不能撤回已发送的内容。</p>
          <label>主题<input autoComplete="off" value={topic} maxLength={64} onChange={e => title(e.target.value)} /></label>
          <label>确认事实<textarea value={text} rows={3} onChange={e => write(e.target.value)} spellCheck={false} /></label>
          <span>{Array.from(text).length} / 200</span>
          {!profile.revision && <label><input type="checkbox" checked={temporary}
            onChange={e => choose(e.target.checked)} />仅本次使用，退出即清除</label>}
          <button disabled={busy || !topic.trim() || !text.trim() || Array.from(text).length > 200}
            onClick={() => void commit(profile)}>{profile.enabled ? '确认记住' : '开启并记住'}</button>
        </>}
      <button disabled={busy} onClick={() => { set(undefined); fail('') }}>取消</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>
}
