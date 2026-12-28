import { useState } from 'react'
import { Welcome } from './play/Welcome'
import { usePaper } from './play/Paper'
import type { Desktop } from './desktop'
import { Diagnostics } from './diagnostics/Diagnostics'
import { PackFairy } from './wardrobe/PackFairy'
import { useFollow } from './profiles/useFollow'
import { usePreview } from './preview/usePreview'
import { useWindows } from './preview/useWindows'
import { ConfigNotice, Editor } from './profiles/Editor'
import { appNames, type Profile } from './profiles/model'
import { useProfiles } from './profiles/useProfiles'
import './profiles/editor.css'

export { FloatingPet } from './pet/FloatingPet'

function PetCard({ pet, onToggle, onEdit, visible, busy, preview, paper }: {
  preview: ReturnType<typeof usePreview>
  paper: string
  pet: Profile
  onToggle?: () => void
  onEdit?: () => void
  visible: boolean
  busy: boolean
}) {
  const { state, send, pose, message } = preview
  const low = state.remaining <= 10
  const petHead = () => send({ type: 'pet' })
  const muted = !pet.alerts && (state.reaction === 'low' || state.reaction === 'restored')
  const action = state.reaction === 'pet' ? 'touched' : muted ? undefined : state.reaction
  return (
    <article aria-label={pet.name} className={'card ' + pet.appearance}>
      <div className="meadow">
        <div className="identity">
          <h2 title={pet.name}>{pet.name}</h2>
          <span className="app-name">{appNames[pet.app]}</span>
          <button className="edit" onClick={onEdit} disabled={!onEdit} aria-label={'设置' + pet.name}>设置</button>
        </div>
        <div className="sky" aria-hidden="true"><i /><i /><i /><i /></div>
        <button className="touch" onClick={petHead} aria-label={'摸摸' + pet.name + '的头'}>
          <PackFairy packId={pet.packId} petId={pet.appearance} pose={paper ? 'happy' : muted ? 'idle' : pose}
            action={paper ? 'playing' : action} size={186} />
        </button>
        <div className="bubble" role="status">{paper || (!muted && message)}</div>
      </div>
      <div className="controls">
        <div className={'quota' + (low ? ' low' : '')}>
          <span>模拟额度</span>
          <meter min="0" max="100" value={state.remaining} aria-label={pet.name + '模拟剩余额度'} />
          <strong>{state.remaining}%</strong>
        </div>
        <div className="actions">
          <button onClick={petHead}>摸摸头</button>
          <button onClick={() => send({ type: 'nap' })}>{state.sleeping ? '叫醒' : '打个盹'}</button>
          <button onClick={() => send({ type: 'sample', remaining: low ? 85 : 8 })}>
            {low ? '恢复额度' : '模拟低额'}
          </button>
        </div>
        {onToggle && (
          <button className="summon" disabled={busy} onClick={onToggle} aria-pressed={visible}>
            {visible ? '从桌面收起' : '召唤到桌面'}
          </button>
        )}
      </div>
    </article>
  )
}

export function Workbench({ host }: { host?: Desktop }) {
  const windows = useWindows(host)
  const follow = useFollow(host?.follow)
  const profiles = useProfiles(host?.profiles)
  const [editing, setEditing] = useState<Profile>()
  const canEdit = !profiles.failed && !profiles.loading && profiles.snapshot.status === 'ready'
  const [first, second] = profiles.snapshot.pets
  const previews = { codex: usePreview(first?.generation), antigravity: usePreview(second?.generation) }
  const occupied = Object.values(previews).some(({ state }) => state.sleeping || state.reaction)
  const paper = usePaper(profiles.snapshot.pets, windows.open,
    occupied || !!editing || windows.busy || profiles.loading, !!host)
  return (
    <main className="workbench">
      <header>
        <div className="brand"><i aria-hidden="true" /> AI Fairy</div>
        {windows.recall && <button className="recall" onClick={windows.recall}
          disabled={windows.busy || !windows.open.length}>找回桌面精灵</button>}
        <div className="mode"><i /> 本地体验</div>
      </header>
      <div className="intro">
        <h1>精灵小屋</h1>
        <p>摸摸头，或让两只精灵一起玩。</p>
        {paper.button}
      </div>
      <ConfigNotice {...profiles} />
      <section className="room" aria-label="我的精灵">
        {profiles.snapshot.pets.map((pet, index) => (
          <PetCard key={pet.id + '/' + pet.generation} pet={pet}
            preview={previews[pet.id]} paper={paper.cue(index)}
            visible={windows.open.includes(pet.id)} busy={windows.busy}
            onEdit={canEdit ? () => setEditing(pet) : undefined}
            onToggle={host ? () => void windows.toggle(pet.id) : undefined} />
        ))}
        {paper.ball}
      </section>
      {windows.error && <p className="error" role="alert">{windows.error}</p>}
      <footer>
        <span>小屋内的额度为模拟数据。</span>
        <span>{host ? '拖动精灵或名牌可移动，关闭主窗口退出。' : '在桌面版中可以召唤独立小窗。'}</span>
      </footer>
      {host?.follow && (
        <div className="startup">
          <label><input type="checkbox" checked={follow.status?.autostart === true}
            disabled={follow.busy || follow.status?.autostart == null}
            onChange={e => void follow.setAutostart(e.target.checked)} />登录系统时启动 AI精灵</label>
          <span>{follow.status?.autostart == null ? '暂时无法读取登录启动设置'
            : follow.status.fullscreen ? '全屏期间暂时收起' : '在单只精灵的设置中选择出场方式'}</span>
          {follow.error && <p role="alert" className="error">{follow.error}</p>}
        </div>
      )}
      {host?.welcome && canEdit && <Welcome pets={profiles.snapshot.pets}
        follow={follow} save={profiles.save} />}
      <Diagnostics running={follow.status?.running} />
      {editing && <Editor original={editing} persistent={!!host?.profiles}
        onClose={() => setEditing(undefined)} onSave={profiles.save} />}
    </main>
  )
}
