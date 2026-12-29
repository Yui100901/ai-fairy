import { defaultBinding } from '../panels/chat/binding'
import type { GroupEdit, Profile, RosterEdit, Snapshot } from './model'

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

// Like the desktop, preview copies share one identity. Only their sizes and
// activity mode live for the lifetime of this page. No extra surfaces open.
export function previewGroup(snapshot: Snapshot, original: Profile, edit: GroupEdit): Snapshot {
  const pet = snapshot.pets.find(p => p.id === original.id && p.enabled)
  if (!pet || pet.revision !== original.revision) throw new Error('精灵设置已更改。')
  const groups = { ...snapshot.groups }
  const pets = snapshot.pets.slice()
  const group = groups[pet.id] ?? { mode: 'sync', copies: [] }
  if (edit.type === 'compose') {
    if (!Number.isInteger(edit.count) || edit.count < 1 || edit.count > 64) throw new Error('数量无效。')
    const copies = Array.from({ length: edit.count - 1 }, (_, index) => group.copies[index] ?? pet.scale)
    groups[pet.id] = { mode: copies.length ? edit.mode : 'sync', copies }
    pets[pets.indexOf(pet)] = { ...pet, revision: pet.revision + 1 }
  } else {
    const { target, percent } = edit
    if (!Number.isInteger(percent) || percent < 50 || percent > 500 || percent % 5) throw new Error('大小无效。')
    const scale = percent / 100
    if (typeof target === 'number' && target !== 0) {
      if (group.copies[target - 1] === undefined) throw new Error('分身已收回。')
      groups[pet.id] = { ...group, copies: group.copies.map((size, i) => i + 1 === target ? scale : size) }
      pets[pets.indexOf(pet)] = { ...pet, revision: pet.revision + 1 }
    } else {
      for (const [index, item] of pets.entries()) {
        if (!item.enabled || (item !== pet && target !== 'all')) continue
        const current = groups[item.id]
        if (current && target !== 0) groups[item.id] = { ...current, copies: current.copies.map(() => scale) }
        pets[index] = { ...item, scale, revision: item.revision + 1 }
      }
    }
  }
  return { ...snapshot, groups, pets }
}
