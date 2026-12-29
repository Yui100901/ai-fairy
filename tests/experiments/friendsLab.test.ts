import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { FriendsLab, cooldown, topics, type Endpoint, type Packet } from './friendsLab'

const a = { id: 'codex' } as const
const b = { id: 'antigravity' } as const
const c = { id: 'dsh' } as const
const paper = { type: 'paper', delivered: true } as const
const shared = '一起完成了一次纸团接力。'
const time = new Date(2026, 0, 1, 12).getTime()

function invite(lab: FriendsLab) {
  lab.invite(a.id, b.id)
  lab.interact(a, b, 'first', paper, time)
  return lab.events[0]!.id
}

it('counts each original pair once, preserving cooldown and daily limits through dress, rename and reset', () => {
  const lab = new FriendsLab(async () => 'unused')
  expect(lab.invite(a.id, a.id)).toBe(false)
  expect(lab.interact(a, b, 'uninvited', paper, time)).toBe(false)
  lab.invite(a.id, b.id)
  expect(lab.interact(a, c, 'other', paper, time)).toBe(false)
  expect(lab.interact(a, { ...b, copy: true }, 'clone', paper, time)).toBe(false)
  expect(lab.interact(a, b, 'short', { type: 'together', seconds: 14 }, time)).toBe(false)
  expect(lab.interact(a, b, 'missed', { type: 'paper', delivered: false }, time)).toBe(false)
  expect(lab.interact(a, b, 'screen', { type: 'together', seconds: 15 }, time)).toBe(true)
  expect(lab.interact(a, b, 'cooldown', paper, time + cooldown - 1)).toBe(false)
  lab.restyle(a.id, '小云')
  lab.invite(b.id, a.id)
  expect(lab.score(time).points).toBe(1)
  expect(lab.interact(b, a, 'screen', paper, time + cooldown)).toBe(false)
  expect(lab.interact(b, a, 'cooldown', paper, time + cooldown)).toBe(false)
  for (const i of [1, 2, 3]) expect(lab.interact(b, a, String(i), paper, time + i * cooldown)).toBe(i !== 3)
  expect(lab.events).toHaveLength(3)
  lab.invite(a.id, c.id)
  expect(lab.score(time).points).toBe(0)
  expect(lab.events).toHaveLength(0)
  lab.invite(a.id, b.id)
  lab.reset()
  expect(lab.events).toHaveLength(0)
  expect(lab.score(time)).toMatchObject({ points: 0, today: 3 })
  expect(lab.interact(a, b, 'after-reset', paper, time + 5 * cooldown)).toBe(false)
  expect(lab.interact(a, b, 'tomorrow', paper, time + 86400000)).toBe(true)
})

async function listener(service: Endpoint, calls: [Endpoint, Packet][]) {
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += String(chunk)
    calls.push([service, JSON.parse(text) as Packet])
    res.end('private-reply-' + service)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Expected TCP')
  return { url: 'http://127.0.0.1:' + addr.port, close() { server.close(); server.closeAllConnections() } }
}

it('captures only explicitly approved events at two loopback services and drops all stale grants on exit or rebind', async () => {
  const calls: [Endpoint, Packet][] = []
  const A = await listener('A', calls)
  const B = await listener('B', calls)
  try {
    const lab = new FriendsLab(async (endpoint, packet, signal) => {
      const res = await fetch(({ A, B })[endpoint].url, { method: 'POST', body: JSON.stringify(packet), signal, redirect: 'error' })
      return res.text()
    })
    const event = invite(lab)
    lab.interact(b, a, 'never-share', { type: 'together', seconds: 15 }, time + cooldown)
    expect(lab.stage(event, [c.id])).toBe(false)
    expect(await lab.start(topics[0], 1, 3)).toBe(true)
    expect(calls.map(([, p]) => p.events)).toEqual([[], []])
    expect(lab.stage(event, [a.id])).toBe(true)
    expect(await lab.start(topics[1], 1, 3)).toBe(false)
    expect(lab.confirm()).toBe(true)
    expect(calls).toHaveLength(2)
    expect(await lab.start(topics[1], 2, 6)).toBe(true)
    expect(calls.slice(2)).toEqual([1, 2].flatMap(round => [
      ['A', { to: a.id, round, topic: topics[1], events: [shared] }],
      ['B', { to: b.id, round, topic: topics[1], events: [] }],
    ]))
    lab.stage(event, [a.id, b.id])
    lab.confirm()
    await lab.start(topics[1], 1, 3)
    expect(calls.slice(-2).map(([, p]) => p.events)).toEqual([[shared], [shared]])
    lab.stage(event, [a.id])
    lab.rebind(a.id, 'B')
    expect(lab.confirm()).toBe(false)
    await lab.start(topics[1], 1, 4)
    expect(calls.slice(-2).map(([e, p]) => [e, p.events])).toEqual([['B', []], ['B', []]])
    lab.rebind(a.id, 'A')
    expect(lab.viewers(event)).toHaveLength(0)
    lab.stage(event, [b.id])
    lab.remove(b.id)
    expect(lab.confirm()).toBe(false)
    expect(await lab.start(topics[1], 2, 6)).toBe(false)
    expect(calls).toHaveLength(10)
    expect(JSON.stringify(calls)).not.toContain('private-')
    for (const p of Object.values(lab.pets)) {
      for (const privateValue of [p.history, p.memory, p.persona]) expect(JSON.stringify(calls)).not.toContain(privateValue)
    }
    expect(calls.some(([, p]) => p.to === c.id)).toBe(false)
  } finally { A.close(); B.close() }
})

it.each(['stop', 'remove', 'revoke', 'delete', 'rebind', 'reset'] as const)('cancels on %s even if an old transport ignores abort', async reason => {
  let finish!: (reply: string) => void
  const send = vi.fn((_service: Endpoint, _packet: Packet, _signal: AbortSignal) =>
    new Promise<string>(resolve => { finish = resolve }))
  const lab = new FriendsLab(send)
  const event = invite(lab)
  lab.stage(event, [a.id, b.id])
  lab.confirm()
  const run = lab.start(topics[0], 3, 12)
  expect(await lab.start(topics[0], 3, 12)).toBe(false)
  if (reason === 'stop') lab.stop()
  else if (reason === 'remove') lab.remove(b.id)
  else if (reason === 'rebind') lab.rebind(a.id, 'B')
  else if (reason === 'reset') lab.reset()
  else lab.revoke(event, reason === 'delete')
  expect(send.mock.calls[0]![2].aborted).toBe(true)
  finish('late')
  expect(await run).toBe(false)
  expect(send).toHaveBeenCalledOnce()
  expect(lab.spent).toBe(1)
  expect(lab.replies).toEqual([])
  if (reason !== 'stop') expect(lab.viewers(event)).toHaveLength(0)
  if (reason === 'delete' || reason === 'reset') expect(lab.events).toHaveLength(0)
})

it('enforces hard limits, charges before scheduling and does not retry errors', async () => {
  const send = vi.fn(async () => 'next')
  const lab = new FriendsLab(send)
  const event = invite(lab)
  for (const [rounds, fee] of [[4, 6], [1, 13], [0, 2], [NaN, 1], [1, 0]] as const) {
    expect(await lab.start(topics[0], rounds, fee)).toBe(false)
  }
  expect(send).not.toHaveBeenCalled()
  await lab.start(topics[0], 3, 2)
  expect(send).toHaveBeenCalledOnce()
  expect(lab.spent).toBe(1)
  await lab.start(topics[0], 3, 12)
  expect(lab.replies).toHaveLength(6)
  expect(lab.spent).toBe(9)
  send.mockRejectedValueOnce(new Error('unavailable'))
  expect(await lab.start(topics[0], 3, 12)).toBe(false)
  expect(send).toHaveBeenCalledTimes(8)
  for (const erase of [false, true]) {
    lab.stage(event, [a.id])
    lab.revoke(event, erase)
    expect(lab.confirm()).toBe(false)
  }
})
