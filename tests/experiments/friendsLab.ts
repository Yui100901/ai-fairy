// Local feasibility experiment only. No desktop IPC, persisted profile or key.
export const ids = ['codex', 'antigravity', 'dsh'] as const
export type Original = typeof ids[number]
export type Endpoint = 'A' | 'B'
export const topics = ['给今天起一个名字', '说一件一起做过的事'] as const
export type Topic = typeof topics[number]
export const cost = { A: 1, B: 2 }
export const maxRounds = 3
export const maxFee = 12
export const dailyLimit = 3
export const cooldown = 60_000

function pet(id: Original, name: string, service: Endpoint) {
  // Markers live on the originals only, so fixtures can detect accidental
  // serialization of a profile, including the invited originals' own data.
  return { id, name, service, version: 1, look: '春装',
    history: 'private-history-' + id, persona: 'private-persona-' + id, memory: 'private-memory-' + id }
}
type Pair = readonly [Original, Original]
export interface Member { id: Original; copy?: boolean }
export type Interaction = { type: 'together'; seconds: number } | { type: 'paper'; delivered: boolean }
interface Score { points: number; last?: number; day: string; today: number; seen: Set<string> }
export interface Summary { id: number; text: string }
interface Viewer { id: Original; service: Endpoint; version: number }
interface Review { event: Summary; viewers: Viewer[] }
export interface Packet { to: Original; round: number; topic: Topic; events: string[] }
export type Send = (service: Endpoint, packet: Packet, signal: AbortSignal) => Promise<string>
interface Reply { id: Original; service: Endpoint; round: number; text: string }

function key(pair: Pair) { return [...pair].sort().join('/') }
function newScore(): Score { return { points: 0, day: '', today: 0, seen: new Set() } }
function matches(a: Viewer, b: Viewer) {
  return a.id === b.id && a.service === b.service && a.version === b.version
}

export class FriendsLab {
  readonly pets = { codex: pet('codex', '小白', 'A'), antigravity: pet('antigravity', '星星', 'B'), dsh: pet('dsh', '小鲸', 'B') }
  private scores = new Map<string, Score>()
  private spaces = new Map<string, Summary[]>()
  private grants = new Map<number, Viewer[]>()
  private serial = 0
  private active?: AbortController
  private order?: Pair
  private pending?: Review
  readonly replies: Reply[] = []
  status = '请先点名两只精灵。'
  spent = 0

  constructor(private send: Send, private notify: () => void = () => {}) {}
  get pair() { return this.order }
  get review() { return this.pending }
  get busy() { return !!this.active }
  get events(): readonly Summary[] { return this.order ? this.spaces.get(key(this.order)) ?? [] : [] }
  viewers(event: number): readonly Viewer[] { return this.grants.get(event) ?? [] }

  score(now: number) {
    const record = this.order && this.scores.get(key(this.order))
    return {
      points: record?.points ?? 0,
      today: record?.day === new Date(now).toDateString() ? record.today : 0,
      remaining: record?.last === undefined ? 0 : Math.max(0, record.last + cooldown - now),
    }
  }

  private update(status: string) {
    this.status = status
    this.notify()
  }
  // Drop the receiving lease before abort. Even an adapter that ignores abort
  // cannot append a late message, initiate another turn or mutate a new room.
  private interrupt() {
    const task = this.active
    this.active = undefined
    task?.abort()
  }
  private clearAccess() {
    this.interrupt()
    this.pending = undefined
    this.grants.clear()
    this.replies.length = 0
  }
  invite(first: Original, second: Original) {
    if (first === second) return false
    this.clearAccess()
    this.order = [first, second]
    this.spent = 0
    this.update('已邀请两位。共同经历尚未分享。')
    return true
  }
  remove(id: Original) {
    if (!this.order?.includes(id)) return
    this.clearAccess()
    this.order = undefined
    this.update('成员已退出，两人对话结束。再次邀请需重新授权。')
  }
  restyle(id: Original, name: string) {
    this.pets[id].name = name
    this.pets[id].look = this.pets[id].look === '春装' ? '冬装' : '春装'
    this.notify()
  }
  rebind(id: Original, endpoint: Endpoint) {
    const p = this.pets[id]
    if (p.service === endpoint) return
    if (this.order?.includes(id)) this.clearAccess()
    p.service = endpoint
    p.version++
    this.update('服务已更换。当前成员换绑后，分享需重新确认。')
  }

  interact(a: Member, b: Member, eventId: string, interaction: Interaction, now: number) {
    if (!this.order || a.copy || b.copy || key([a.id, b.id]) !== key(this.order) ||
      !eventId || !Number.isFinite(now)) return false
    const slot = key(this.order)
    const score = this.scores.get(slot) ?? newScore()
    if (score.seen.has(eventId)) return false
    // Even an event ignored during cooldown may not be replayed later.
    score.seen.add(eventId)
    this.scores.set(slot, score)
    if (interaction.type === 'paper' ? !interaction.delivered : !(interaction.seconds >= 15)) return false
    if (score.last !== undefined && now - score.last < cooldown) return false
    const day = new Date(now).toDateString()
    if (day !== score.day) { score.today = 0; score.day = day }
    if (score.today >= dailyLimit) return false
    score.points++
    score.today++
    score.last = now
    const list = this.spaces.get(slot) ?? []
    list.push({ id: ++this.serial, text: interaction.type === 'paper' ? '一起完成了一次纸团接力。' : '一起在桌面上待了至少 15 秒。' })
    this.spaces.set(slot, list)
    this.notify()
    return true
  }
  reset() {
    if (!this.order) return
    this.clearAccess()
    const record = this.scores.get(key(this.order))
    if (record) record.points = 0
    this.spaces.delete(key(this.order))
    this.update('友谊和共同经历已清空。保留今日计数、冷却和去重记录。')
  }

  private viewer(id: Original): Viewer {
    const { service, version } = this.pets[id]
    return { id, service, version }
  }
  stage(eventId: number, visible: Original[]) {
    this.pending = undefined
    const event = this.events.find(e => e.id === eventId)
    if (this.busy || !event || !visible.length || !visible.every(id => this.order?.includes(id))) return false
    this.pending = { event, viewers: [...new Set(visible)].map(id => this.viewer(id)) }
    this.notify()
    return true
  }
  discard() {
    this.pending = undefined
    this.notify()
  }
  confirm() {
    const review = this.pending
    this.pending = undefined
    if (this.busy || !review || !this.events.includes(review.event) ||
      !review.viewers.every(v => this.order?.includes(v.id) && matches(v, this.viewer(v.id)))) return false
    this.grants.set(review.event.id, review.viewers)
    this.update('已授权。只有在主动开始对话后，指定对象才能收到这条摘要。')
    return true
  }
  revoke(eventId: number, erase = false) {
    if (!this.order || !this.events.some(e => e.id === eventId)) return
    this.interrupt()
    this.pending = undefined
    this.grants.delete(eventId)
    this.replies.length = 0
    if (erase) this.spaces.set(key(this.order), this.events.filter(e => e.id !== eventId))
    this.update(erase ? '已删除摘要并撤销授权。' : '已撤销授权。摘要只留在本机。')
  }
  stop() {
    if (!this.active) return
    this.interrupt()
    this.update('已停止。已发出的请求仍计入模拟费用。')
  }

  async start(topic: Topic, rounds: number, budget: number) {
    if (this.busy || !this.order || this.pending || !topics.includes(topic) ||
      !Number.isInteger(rounds) || rounds < 1 || rounds > maxRounds ||
      !Number.isInteger(budget) || budget < 1 || budget > maxFee) return false
    const task = new AbortController()
    this.active = task
    const lineup = this.order.map(id => this.viewer(id))
    this.spent = 0
    this.replies.length = 0
    for (let round = 1; round <= rounds; round++) {
      for (const viewer of lineup) {
        if (this.active !== task) return false
        const { id, service } = viewer
        if (this.spent + cost[service] > budget) {
          this.active = undefined
          this.update('下一次请求会超过预算，已停止。')
          return false
        }
        // Explicit projection. Never forward a model's reply, identity record,
        // prior prompt, UI label, relationship score or pending candidate.
        const events = this.events.filter(e => this.viewers(e.id).some(v => matches(v, viewer)))
          .map(e => e.text)
        this.spent += cost[service]
        this.update(`第 ${round} 轮 · ${this.pets[id].name} 正在等待模拟服务 ${service}。`)
        try {
          const text = await this.send(service, { to: id, round, topic, events }, task.signal)
          if (this.active !== task) return false
          this.replies.push({ id, service, round, text })
        } catch {
          if (this.active !== task) return false
          this.active = undefined
          this.update('模拟请求失败，已停止，不会自动重试。')
          return false
        }
      }
    }
    this.active = undefined
    this.update('已完成约定轮数。')
    return true
  }
}
