import { useEffect, useReducer, useState } from 'react'
import type { Desktop } from './desktop'
import { Fairy } from './pet/Fairy'
import { display, initialPreview, pets, previewReducer, type Pet } from './preview/model'
import { useWindows } from './preview/useWindows'

interface HostProps { host?: Desktop }

function usePreview() {
  const [state, send] = useReducer(previewReducer, initialPreview)
  useEffect(() => {
    if (!state.reaction || state.sleeping) return
    const id = window.setTimeout(() => send({ type: 'settle' }), 2200)
    return () => window.clearTimeout(id)
  }, [state])
  return { state, send, ...display(state) }
}

function PetCard({ pet, onToggle, visible, busy }: {
  pet: Pet
  onToggle?: () => void
  visible: boolean
  busy: boolean
}) {
  const { state, send, pose, message } = usePreview()
  const low = state.remaining <= 10
  const petHead = () => send({ type: 'pet' })
  return (
    <article aria-label={pet.name} className={'card ' + pet.id}>
      <div className="meadow">
        <div className="identity">
          <h2>{pet.name}</h2>
          <span className="app-name">{pet.app}</span>
        </div>
        <div className="sky" aria-hidden="true"><i /><i /><i /><i /></div>
        <button className="touch" onClick={petHead} aria-label={'摸摸' + pet.name + '的头'}>
          <Fairy petId={pet.id} pose={pose} size={186} />
        </button>
        <div className="bubble" role="status">{message}</div>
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

export function Workbench({ host }: HostProps) {
  const windows = useWindows(host)
  return (
    <main className="workbench">
      <header>
        <div className="brand"><i aria-hidden="true" /> AI Fairy</div>
        <div className="mode"><i /> 离线体验</div>
      </header>
      <div className="intro">
        <h1>精灵小屋</h1>
        <p>点一点小精灵，或试试额度快用完时的提醒。</p>
      </div>
      <section className="room" aria-label="我的精灵">
        {pets.map(pet => (
          <PetCard key={pet.id} pet={pet}
            visible={windows.open.includes(pet.id)} busy={windows.busy}
            onToggle={host ? () => void windows.toggle(pet.id) : undefined} />
        ))}
      </section>
      {windows.error && <p className="error" role="alert">{windows.error}</p>}
      <footer>
        <span>动作和额度仅在小屋内演示，未连接账号。</span>
        <span>{host ? '拖动名牌移动桌宠，关闭主窗口退出。' : '在桌面版中可以召唤独立小窗。'}</span>
      </footer>
    </main>
  )
}

export function FloatingPet({ pet, host }: { pet: Pet } & HostProps) {
  const { send, pose } = usePreview()
  const [failed, setFailed] = useState(false)
  function attempt(task?: Promise<void>) {
    setFailed(false)
    void task?.catch(() => setFailed(true))
  }
  return (
    <main className={'companion ' + pet.id} aria-label={pet.name}>
      <button className="touch" onClick={() => send({ type: 'pet' })} aria-label={'摸摸' + pet.name + '的头'}>
        <Fairy petId={pet.id} pose={pose} size={164} />
      </button>
      <div className="badge">
        <span title="按住名牌拖动" onMouseDown={event => {
          if (event.button === 0) {
            event.preventDefault()
            attempt(host?.drag())
          }
        }}>{failed ? '请回主窗口' : pet.name + ' · ' + pet.app}</span>
        {host && <button aria-label={'收起' + pet.name} onClick={() => attempt(host.show(pet.id, false))}>×</button>}
      </div>
    </main>
  )
}
