import { defaultBinding } from '../panels/chat/binding'
import type { Profile, RosterEdit, Snapshot } from './model'

function newIdentity() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return 'pet-' + Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
}

// Browser-only projection. The desktop allocates identity in Rust. Copy a
// whitelist of public appearance settings, never clone a private profile.
export function previewRoster(snapshot: Snapshot, edit: RosterEdit): Snapshot {
  const pets = snapshot.pets.slice()
  const groups = { ...snapshot.groups }
  const index = 'petId' in edit ? pets.findIndex(pet => pet.id === edit.petId) : -1
  const original = pets[index]
  if (edit.type !== 'create' && !original) throw new Error('这只精灵已移除。')
  switch (edit.type) {
    case 'create':
    case 'copy': {
      const name = edit.name.trim()
      if (!name || Array.from(name).length > 12 || /\p{Cc}/u.test(name)) throw new Error('昵称须为 1 至 12 个可见字符。')
      if (edit.type === 'create' && (edit.packId || edit.workId)) throw new Error('请在桌面版中选择作品或已安装形象。')
      const look = edit.type === 'create' ? edit : original!
      const pet: Profile = {
        id: newIdentity(), name, appearance: look.appearance, packId: look.packId ?? null,
        previousLook: null, scale: original?.scale ?? 1, enabled: true, mode: 'manual', position: null,
        app: 'unbound', runtime: 'unbound', accountRef: null, generation: 1, revision: 0,
        chat: { ...defaultBinding(), mode: 'off' }, voice: '', alerts: true,
        modelSettings: structuredClone(original?.modelSettings),
        shortcuts: original?.shortcuts?.slice(), behavior: structuredClone(original?.behavior),
        dialogue: original?.dialogue && { ...original.dialogue },
      }
      if (pets.some(item => item.id === pet.id)) throw new Error('无法分配独立标识，请重试。')
      pets.push(pet)
      break
    }
    case 'remove':
      pets.splice(index, 1)
      delete groups[edit.petId]
      break
    case 'move':
      if (!Number.isInteger(edit.index) || edit.index < 0 || edit.index >= pets.length) throw new Error('排序位置无效。')
      pets.splice(index, 1)
      pets.splice(edit.index, 0, original!)
      break
    case 'enable': {
      const p = original!
      if (edit.enabled === p.enabled) return snapshot
      const chat = p.chat ?? defaultBinding()
      pets[index] = {
        ...p, enabled: edit.enabled, generation: p.generation + 1, revision: p.revision + 1,
        chat: { ...chat, authorized: false, generation: chat.generation + 1 },
      }
      delete groups[edit.petId]
      break
    }
  }
  return { ...snapshot, pets, groups, rosterRevision: snapshot.rosterRevision + 1 }
}
