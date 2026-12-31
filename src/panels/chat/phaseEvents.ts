import type { HostPhase } from '../../psychology/phases'
import type { ChatActivity } from './ChatPanel'

// The native session verifies the observed turn. A hidden turn is consumed even if
// the viewer changes tabs later, and streamed chunks never create events.
export function chatEdges() {
  let previous: string | undefined
  let phase: ChatActivity = 'clear'
  let voice = false
  return (turn: string | undefined, next: ChatActivity, speaking: boolean, allowed: boolean) => {
    const events: HostPhase[] = []
    if (turn !== previous) {
      previous = turn
      phase = 'clear'
      voice = false
    }
    if (turn && next !== phase) {
      if (next === 'thinking') events.push('chat.thinking')
      else if (next === 'clear') events.push('chat.ended')
      else if (phase === 'thinking') events.push(next === 'done' ? 'chat.replied' : 'chat.failed')
    }
    if (turn && speaking && !voice) events.push('chat.speaking')
    if (turn && !speaking && voice && next !== 'clear') events.push('chat.ended')
    phase = next
    voice = speaking
    return allowed ? events : []
  }
}
