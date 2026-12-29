import { useLayoutEffect, useState } from 'react'
import { requestFor, tooLong, type useConversation } from '../panels/chat/useConversation'
import { isPetId, type PetId } from '../preview/model'
import { appNames, petLabel, type Profile } from '../profiles/model'
import { addressBook, resolveAddress, type Address, type Aliases } from './address'
import { VoiceButton } from './VoiceControls'
import type { Destination, Microphone } from './useMicrophone'
import './address.css'

const storageKey = 'ai-fairy:voice-address:v2'
interface Settings { enabled: boolean; aliases: Aliases }
interface Review { stamp: string; address: Address; selected?: PetId }

function readSettings(): Settings {
  const aliases: Aliases = {}
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    for (const [id, value] of Object.entries(saved?.aliases ?? {})) {
      if (!isPetId(id)) continue
      if (typeof value === 'string') aliases[id] = value.slice(0, 96)
    }
    return { enabled: saved?.enabled === true, aliases }
  } catch { return { enabled: false, aliases: {} } }
}

export function useAddressing(
  pets: Profile[], mic: Microphone, open: boolean, connected: boolean,
  epochs?: Partial<Record<PetId, number>>, enabled?: Partial<Record<PetId, boolean>>, roster?: Profile[],
) {
  const [settings, set] = useState(() => readSettings())
  const [temporary, setTemporary] = useState(false)
  const [pending, update] = useState<Review>()
  const book = addressBook(pets, settings.aliases)
  // The whole address book is part of the decision. Even a different pet's
  // rename could turn a formerly unique name into an ambiguous one.
  const stamp = JSON.stringify([open, mic.available, connected, settings, pets.map(p => [
    p.id, p.name, p.aliases, p.chat?.generation, p.chat?.personaRevision, p.chat?.memoryRevision, p.chat?.authorized,
    p.chat && p.chat.mode !== 'official' ? null : [p.runtime, p.accountRef, p.generation, epochs?.[p.runtime], enabled?.[p.runtime]],
  ]).sort()])
  const review = pending?.stamp === stamp ? pending : undefined
  const cancelAddress = mic.cancelAddress
  useLayoutEffect(() => {
    update(undefined)
    return cancelAddress
  }, [stamp, cancelAddress])

  function change(next: Settings) {
    set(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setTemporary(false)
    } catch { setTemporary(true) }
  }

  // The complete saved roster includes inactive instances. Prune aliases
  // only after a successful read, never while loading or merely hiding a pet.
  useLayoutEffect(() => {
    if (!roster) return
    const known = new Set(roster.map(p => p.id))
    const aliases = Object.entries(settings.aliases).filter(([id]) => known.has(id))
    if (aliases.length !== Object.keys(settings.aliases).length) {
      change({ ...settings, aliases: Object.fromEntries(aliases) })
    }
  }, [roster, settings])

  function lease(pet: Profile): Destination {
    // The selected tab is only the owner of the native microphone reservation.
    // Never use this request to send a chat message.
    const request = requestFor({
      petId: pet.id, runtime: pet.runtime, generation: pet.generation, accountRef: null, sessionId: 'voice-address',
    })
    return {
      label: '全局点名', request, address: true,
      deliver(text, _automatic, uncertain) {
        const address = resolveAddress(text, book.names, uncertain)
        update({ stamp, address, selected: address.proposed })
        return false
      },
    }
  }

  return {
    settings, change, temporary, lease, duplicates: book.duplicates, review,
    choose: (id: PetId) => { if (review) update({ ...review, selected: id }) },
    dismiss: () => update(undefined),
  }
}

type Addressing = ReturnType<typeof useAddressing>

export function AddressEntry({ pets, active, mic, address }: {
  pets: Profile[]; active: Profile; mic: Microphone; address: Addressing
}) {
  const { settings, change, temporary, lease, duplicates, review } = address
  return <>
    <div className="address-entry">
      <label><input type="checkbox" checked={settings.enabled}
        onChange={e => change({ ...settings, enabled: e.currentTarget.checked })} />全局语音点名</label>
      {settings.enabled && <>
        <details>
          <summary>点名别名</summary>
          <div>
            <p>以下为本机点名补充别名，和精灵设置中的语音别名一起生效。多个别名用逗号分隔。同音时可给两只填写相同的别名，点名后手动确认。</p>
            {pets.map(p => <label key={p.id}>{petLabel(p, pets)} · {appNames[p.runtime]}
              <input value={settings.aliases[p.id] ?? ''} maxLength={96}
                aria-label={petLabel(p, pets) + ' · ' + appNames[p.runtime] + ' 的别名'}
                autoComplete="off" spellCheck={false} placeholder="可选"
                onChange={e => change({ enabled: true,
                  aliases: { ...settings.aliases, [p.id]: e.currentTarget.value } })} />
            </label>)}
          </div>
        </details>
        <VoiceButton mic={mic} label="按住点名" locked={!!review} allowSend={false}
          destination={() => lease(active)} />
      </>}
    </div>
    {temporary && <small className="chat-notice">存储不可用，点名设置仅在本次运行有效。</small>}
    {settings.enabled && duplicates.length > 0 && <p className="chat-notice" role="status">
      重名需选择头像 · {duplicates.join('、')}
    </p>}
    {mic.view?.address && <div className="address-review">
      <strong>先说昵称或别名，停顿后再说正文</strong>
      <p>例如“小白，解释一下 TCP”。松手后先核对草稿，点名不会自动发送。</p>
    </div>}
    {review && !review.selected && <section className="address-review" aria-label="确认点名对象">
      <strong>请先选上方头像，再编辑正文</strong>
      <p>{review.address.original}</p>
      <button onClick={address.dismiss}>取消点名</button>
    </section>}
  </>
}

export function AddressDraft({ pet, review, thread, ready, cancel, sent, label }: {
  label?: string
  pet: Profile; review: Review; thread: ReturnType<typeof useConversation>
  ready: boolean; cancel: () => void; sent: () => void
}) {
  const [body, write] = useState(() => review.address.bodyFor(pet.id))
  const blocked = !ready || thread.pending || thread.resetting || !!thread.warning
  const valid = !blocked && !!body.trim() && !tooLong(body)
  return <section className="address-review" aria-label="点名草稿">
    <strong>发给{pet.name} · {label ?? appNames[pet.runtime]}</strong>
    <p>核对接收者和正文，点击发送后可能计费。可重新选择上方头像。{thread.target.direct?.memoryRevision ? '点名发送不携带记忆和历史。' : ''}</p>
    <textarea rows={4} autoFocus autoComplete="off" spellCheck={false} aria-label="点名正文"
      value={body} onChange={e => write(e.currentTarget.value)} />
    {blocked && <p role="status">当前无法发送，请先完成对话检测或等待上一条回复。</p>}
    {tooLong(body) && <p role="alert">每条消息最多 8000 个字符，请分段发送。</p>}
    <footer>
      <button onClick={cancel}>取消点名</button>
      <button disabled={!valid} onClick={() => {
        if (valid && thread.submitAddress(body)) sent()
      }}>发送给{pet.name}</button>
    </footer>
  </section>
}
