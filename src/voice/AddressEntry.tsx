import { useLayoutEffect, useState } from 'react'
import { requestFor, tooLong, type useConversation } from '../panels/chat/useConversation'
import { isPetId, type PetId } from '../preview/model'
import { appNames, type Profile } from '../profiles/model'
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

export function useAddressPreferences(roster?: Profile[]) {
  const [settings, set] = useState(readSettings)
  const [temporary, setTemporary] = useState(false)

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

  function clearLegacy(id: PetId) {
    const aliases = { ...settings.aliases }
    delete aliases[id]
    change({ ...settings, aliases })
  }
  return { settings, change, temporary, clearLegacy }
}
export type AddressPreferences = ReturnType<typeof useAddressPreferences>

export function AddressSettings({ preferences }: { preferences: AddressPreferences }) {
  const { settings, change, temporary } = preferences
  return <section className="address-settings">
    <label><input type="checkbox" checked={settings.enabled}
      onChange={e => change({ ...settings, enabled: e.currentTarget.checked })} />全局语音点名</label>
    <p>在对话中按住点名，先说昵称或别名，再说正文。核对后手动发送。别名在卡片「设置 → 对话设置」中管理。</p>
    {temporary && <p role="alert">存储不可用，点名设置仅在本次运行有效。</p>}
  </section>
}

export function useAddressing(
  pets: Profile[], mic: Microphone, open: boolean, connected: boolean,
  settings: Settings, epochs?: Partial<Record<PetId, number>>, enabled?: Partial<Record<PetId, boolean>>,
) {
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
    settings, lease, duplicates: book.duplicates, review,
    choose: (id: PetId) => { if (review) update({ ...review, selected: id }) },
    dismiss: () => update(undefined),
  }
}

type Addressing = ReturnType<typeof useAddressing>

export function AddressEntry({ active, mic, address }: {
  active: Profile; mic: Microphone; address: Addressing
}) {
  const { settings, lease, duplicates, review } = address
  if (!settings.enabled) return null
  return <>
    <div className="address-entry">
      <VoiceButton mic={mic} address label="按住点名" locked={!!review} allowSend={false}
        destination={() => lease(active)} />
    </div>
    {duplicates.length > 0 && <p className="chat-notice" role="status">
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
