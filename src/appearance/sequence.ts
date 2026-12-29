import type { CompositeAction, Step } from './actionProtocol'

// A participant follows one path. Without an authorized event a rehearsal
// takes only default edges. Neither path can run host commands or play audio.
export function presentation(action: CompositeAction, event?: string) {
  const steps: Step[] = []
  let duration = 0
  const visited = new Set<string>()
  let part = action.segments[0]
  while (part && !visited.has(part.id)) {
    visited.add(part.id)
    duration = part.startMs + part.durationMs
    for (const step of part.steps) {
      const length = Math.min(step.durationMs, part.durationMs - step.atMs)
      if (length > 0 && ['body', 'dialogue', 'prop'].includes(step.kind)) {
        steps.push({ ...step, atMs: part.startMs + step.atMs, durationMs: length })
      }
    }
    const target = (event && part.next?.find(edge => edge.when === event)?.id)
      || part.next?.find(edge => !edge.when)?.id
    part = action.segments.find(s => s.id === target)
  }
  return { steps, duration }
}
