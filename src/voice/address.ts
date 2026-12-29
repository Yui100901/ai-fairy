import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { Uncertainty } from './api'

export type Aliases = Partial<Record<PetId, string>>
interface Name { id: PetId; key: string }
const normalize = (s: string) => s.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()

export function addressBook(pets: Profile[], aliases: Aliases) {
  const names: Name[] = []
  const duplicates = new Set<string>()
  for (const { name, id, enabled, aliases: saved } of pets) {
    if (!enabled) continue
    const labels = [name, ...(saved ?? []), ...(aliases[id] ?? '').split(/[,，、;；\n]/u)]
    for (const key of new Set(labels.map(normalize))) {
      if (!key) continue
      if (names.some(entry => entry.key === key)) duplicates.add(key)
      names.push({ id, key })
    }
  }
  return { names, duplicates: [...duplicates] }
}

export interface Address {
  original: string
  proposed?: PetId
  // Only an explicitly chosen owner can remove its matching salutation.
  bodyFor: (id: PetId) => string
}

function initialMatches(original: string, names: Name[]) {
  const source = original.replace(/^[\s“‘「『"（(]+/u, '')
  const matches: Array<Name & { body: string }> = []
  // Use offsets in the unmodified transcript. Normalizing the whole string
  // could alter a code sample or shift the start of a message.
  for (const boundary of source.matchAll(/[\s,，。.!！?？、:：;；”’」』"）)]+|$/gu)) {
    if (boundary.index > 256) break
    const key = normalize(source.slice(0, boundary.index))
    for (const entry of names) {
      if (entry.key !== key) continue
      // Consume a single separator. Further punctuation may start a path or command.
      const body = boundary.index + boundary[0].length === source.length ? ''
        : source.slice(boundary.index).replace(/^[”’」』"）)]?[,，。.!！?？、:：;；]?\s*/u, '')
      matches.push({ ...entry, body })
    }
  }
  return matches
}

export function resolveAddress(text: string, names: Name[], uncertain?: Uncertainty): Address {
  const original = text.trim()
  const matches = initialMatches(original, names)
  const first = matches[0]
  if (first?.body) {
    const more = initialMatches(first.body, names)
    if (more.length) {
      // With consecutive greetings no single one can safely be removed.
      return { original, bodyFor: () => more.every(entry => !entry.body) ? '' : original }
    }
  }
  const overlap = first && names.some(n => n.id !== first.id && first.key.startsWith(n.key))
  return {
    original,
    proposed: !uncertain && !overlap && matches.length === 1 ? first?.id : undefined,
    bodyFor(id) {
      const own = matches.filter(match => match.id === id)
      return own.length === 1 ? own[0]!.body : original
    },
  }
}
