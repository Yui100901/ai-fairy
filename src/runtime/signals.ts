import { inbox, opportunity } from './opportunity'

type Name = 'attention.near' | 'attention.drag' | 'attention.typing' | 'work.phase'

// One local source per live owner. No keyboard data, pointer coordinates,
// task identity, bridge code or random draw can enter these events.
export function localSignal(owner: string, name: Name) {
  const events = inbox(owner)
  const source = name === 'work.phase' ? 'work' : 'attention'
  let serial = 0
  const next = () => name + '/' + ++serial

  function instant(at: number, now = at) {
    const event = opportunity(source, name, owner, 0, next(), at)
    return events.receive(event, now, true) ? event : undefined
  }
  function live(now: number) {
    events.expire(now)
    const active = events.live()[0]
    if (active && now < active.at) {
      events.stop()
      return
    }
    return active
  }
  function extend(now: number, until: number) {
    const active = live(now)
    const event = opportunity(source, name, owner, 0, active?.eventId ?? next(), now, until,
      active ? 'renew' : 'start')
    events.receive(event, now, true)
    return live(now)
  }
  function end(now: number) {
    const active = live(now)
    if (active) events.receive(opportunity(source, name, owner, 0, active.eventId, now, now + 1, 'end'), now, true)
    events.stop()
  }
  return { instant, live, extend, end }
}
