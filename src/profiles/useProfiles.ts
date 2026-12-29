import { project, type SaveChat } from '../panels/chat/settings/model'
import type { StudioEdit } from '../studio/model'
import type { Change, TtsConfig } from '../voice/tts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { dshPet, isBuiltin, type Pet } from '../preview/model'
import { defaults, type CreatePet, type GroupEdit, type Patch, type Profile, type ProfileApi, type Recovery, type RosterEdit, type Snapshot, type Visual } from './model'
import { previewGroup, previewRoster } from './previewRoster'

// Resolve only the most recent read. Subscribe before the first read so a
// change while the webview is loading cannot be missed.
function useSnapshot<T>(api: ProfileApi | undefined, load: (api: ProfileApi) => Promise<T>, initial: () => T) {
  const [value, setValue] = useState<T>(initial)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(!!api)
  const serial = useRef(0)
  const accept = useCallback((snapshot: T) => {
    serial.current++
    setValue(snapshot)
    setFailed(false)
    setLoading(false)
  }, [])
  const read = useCallback(async () => {
    if (!api) return
    const turn = ++serial.current
    try {
      const result = await load(api)
      if (turn === serial.current) accept(result)
    } catch {
      if (turn === serial.current) {
        setFailed(true)
        setLoading(false)
      }
    }
  }, [api, load, accept])

  useEffect(() => {
    if (!api) return
    let active = true
    let stop: (() => void) | undefined
    const refresh = () => { if (active) void read() }
    void api.watch(refresh).then(off => {
      if (!active) return off()
      stop = off
      refresh()
    }).catch(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      serial.current++
      stop?.()
      window.removeEventListener('focus', refresh)
    }
  }, [api, read])
  return { value, accept, failed, loading, read }
}

const list = (api: ProfileApi) => api.list()
const visual = (api: ProfileApi) => api.visual()

function browserTemplates() {
  const snapshot = defaults()
  const { id, name } = dshPet
  snapshot.pets.push({ ...snapshot.pets[0]!, id, name, appearance: id, app: id, runtime: id,
    chat: { ...snapshot.pets[0]!.chat! }, enabled: false })
  return snapshot
}

export function useProfiles(api?: ProfileApi) {
  const { value, accept, failed, loading, read } = useSnapshot(api, list, api ? defaults : browserTemplates)
  const [saving, setSaving] = useState(false)
  const writing = useRef(false)

  // Every write returns the entire snapshot. A late reply must not replace
  // another pet's newer settings or a newly composed group.
  async function write(commit: () => Promise<Snapshot>) {
    if (writing.current) throw new Error('正在保存精灵设置')
    writing.current = true
    setSaving(true)
    try {
      const next = await commit()
      accept(next)
      return next
    } catch (error) {
      await read()
      throw error
    } finally {
      writing.current = false
      setSaving(false)
    }
  }

  const updateGroup = api?.updateGroup
  const editRoster = !api || api.editRoster ? (edit: RosterEdit) =>
    write(async () => api ? api.editRoster!(value.rosterRevision, edit) : previewRoster(value, edit)) : undefined
  const create = editRoster && (async (draft: CreatePet) => {
    const result = await editRoster({ type: 'create', ...draft })
    const before = new Set(value.pets.map(p => p.id))
    const added = result.pets.filter(p => !before.has(p.id))
    if (added.length !== 1) throw new Error('名单已变更，请重新核对。')
    return added[0]!
  })
  const saveGroup = !api || updateGroup ? async (pet: Profile, edit: GroupEdit) => {
    await write(async () => updateGroup ? updateGroup(pet.id, pet.revision, edit) : previewGroup(value, pet, edit))
  } : undefined

  async function editStudio(edit: StudioEdit) {
    const commit = api?.editStudio
    if (!commit) throw new Error('请在桌面版中管理精灵作品')
    return write(() => commit(value.studio?.revision ?? 0, edit))
  }

  async function save(original: Profile, patch: Patch) {
    if (!value.pets.some(p => p.id === original.id && p.revision === original.revision)) {
      throw new Error('这只精灵已更改，请重新打开设置。')
    }
    if (api) {
      await write(() => api.update(original.id, original.revision, patch))
    } else {
      // Browser preview keeps edits local to this page and never stores account data.
      const { groupScale, ...fields } = patch
      const next = groupScale ? previewGroup(value, original, { type: 'scale', ...groupScale }) : value
      const rebound = patch.runtime !== undefined && patch.runtime !== original.runtime
      accept({
        ...next,
        pets: next.pets.map(p => p.id !== original.id ? p : {
          ...p, ...fields,
          previousLook: (patch.appearance && patch.appearance !== p.appearance)
            || (patch.packId !== undefined && patch.packId !== p.packId)
            || (patch.modelSettings !== undefined && patch.modelSettings !== p.modelSettings)
            ? { appearance: p.appearance, packId: p.packId, modelSettings: p.modelSettings } : p.previousLook,
          revision: original.revision + 1, generation: p.generation + Number(rebound),
        }),
      })
    }
  }

  const saveChat: SaveChat = (revision, edit) => write(async () => {
    if (api?.saveChat) return api.saveChat(revision, edit)
    if (api || edit.type === 'authorize' || (edit.type === 'save' &&
      (edit.secret || edit.service.auth !== 'none' || edit.service.baseUrl !== 'http://localhost/demo'))) {
      throw new Error('模型服务请在桌面版中管理')
    }
    return project(value, edit)
  })

  async function saveTts(config: TtsConfig, change?: Change) {
    if (!api) {
      if (config.services.some(s => s.kind !== 'system') || change?.secret) {
        throw new Error('网络服务请在桌面版中管理')
      }
      accept({ ...value, tts: { ...config, revision: config.revision + 1 } })
      return
    }
    if (!api.saveTts) throw new Error('请在桌面版中保存语音服务')
    const commit = api.saveTts
    await write(() => commit(config, change))
  }

  async function recover(source: Recovery) {
    if (api) accept(await api.recover(source))
  }

  async function patch(id: string, revision: number, changes: Patch) {
    const pet = value.pets.find(p => p.id === id && p.revision === revision)
    if (!pet) throw new Error('目标精灵已变更，请重新核对。')
    return save(pet, changes)
  }

  return { snapshot: value, failed, loading, reload: read, saving, save, patch, editRoster, create, saveGroup, saveTts, saveChat, editStudio, recover }
}

export function useVisual(pet: Pet, api?: ProfileApi) {
  const { value, failed, read } = useSnapshot<Visual>(api, visual, () => ({
    id: pet.id, app: isBuiltin(pet.id) ? pet.id : 'unbound',
    appearance: pet.appearance ?? (isBuiltin(pet.id) ? pet.id : 'codex'),
    packId: null, name: pet.name, scale: 1, revision: 0,
  }))
  return { value, failed: failed || value.id !== pet.id, retry: read }
}
