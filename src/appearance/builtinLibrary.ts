import source from './builtinActions.json' with { type: 'json' }
import { interactionAtoms } from './interactions'
import social from '../social/library.json'
import { validateActionLibrary } from './actionProtocol'

// Compiled together so a missing body or a duplicate ID is a build/test error.
// Catalog readers receive a detached snapshot and cannot edit live encounters.
const checked = validateActionLibrary({
  ...source,
  atoms: [...source.atoms, ...interactionAtoms],
  composites: [...source.composites, ...social.composites],
})
if (!checked.ok) throw new Error(checked.diagnostics[0]?.message)
export const builtinLibrary = checked.value
export const relayLines: Readonly<Record<string, string>> = social.relayLines
