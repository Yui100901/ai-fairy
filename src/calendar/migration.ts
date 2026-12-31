// The one-time v1 import bridge. Only the current house or a digest-scoped
// recipient key can be read. A pre-existing native diary isn't an import.
export function legacyCalendar(key: string) {
  if (key !== 'house' && !/^[a-f0-9]{64}$/.test(key)) throw Error('无效日历作用域')
  const storage = 'ai-fairy:calendar:v1:' + key
  const raw = localStorage.getItem(storage)
  return {
    raw,
    complete(imported: boolean) {
      if (imported !== true || raw === null) return
      try { if (localStorage.getItem(storage) === raw) localStorage.removeItem(storage) }
      catch { /* The host committed the import. An old copy cannot replace it. */ }
    },
  }
}
