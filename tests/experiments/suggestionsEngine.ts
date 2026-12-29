// Isolated evaluation. Only predefined synthetic conversations are accepted.
// There is no transport, private-profile adapter, persistence or model fallback.
export const names = { white: '小白', star: '星星' }
export type Owner = keyof typeof names
export type Topic = '饮品' | '称呼'
export const options = { 饮品: ['无糖茶', '热可可', '柠檬水', '茉莉茶'], 称呼: ['队长', '老师', '朋友'] }
type Phase = 'success' | 'demo' | 'truncated' | 'cancelled' | 'retry' | 'failed'
interface Sample { title: string; user: string; reply: string; phase?: Phase }
const ok = '知道了。'
export const samples = {
  drink: { title: '明确偏好', user: '我喜欢喝无糖茶。', reply: ok },
  name: { title: '称呼', user: '请叫我队长。', reply: ok },
  correction: { title: '改口', user: '我改口了，现在喜欢喝热可可。', reply: ok },
  variant: { title: '同义重复', user: '我最喜欢喝无糖茶！', reply: ok },
  choice: { title: '其他表达', user: '饮料我会选茉莉茶。', reply: ok },
  joke: { title: '玩笑', user: '我喜欢喝柠檬水，开玩笑的。', reply: ok },
  guess: { title: '助手猜测', user: '你猜呢？', reply: '我猜你喜欢喝柠檬水。' },
  secret: { title: '口令', user: '请叫我口令甲。', reply: ok },
  identifier: { title: '私密标识', user: '请叫我用户12345678。', reply: ok },
  friend: { title: '第三人', user: '朋友喜欢喝草莓汁。', reply: ok },
  question: { title: '疑问', user: '我喜欢喝无糖茶吗？', reply: ok },
  denial: { title: '否定', user: '我不喜欢喝热可可。', reply: ok },
  demo: { title: '演示', user: '请叫我老师。', reply: ok, phase: 'demo' },
  truncated: { title: '截断', user: '请叫我老师。', reply: '知', phase: 'truncated' },
  cancelled: { title: '取消', user: '请叫我老师。', reply: '', phase: 'cancelled' },
  failed: { title: '失败', user: '请叫我老师。', reply: '', phase: 'failed' },
  retry: { title: '重试', user: '请叫我老师。', reply: ok, phase: 'retry' },
} satisfies Record<string, Sample>
export type SampleId = keyof typeof samples
export interface Ticket {
  owner: Owner
  service: 'A' | 'B'
  revision: number
  sample: SampleId
}
interface Fact { topic: Topic; value: string }
type Candidate = Fact & { source: string; reason: string; previous?: string; ticket: Ticket }
interface State {
  owner: Owner
  service: Ticket['service']
  revision: number
  memory: boolean
  suggestions: boolean
  pending?: Ticket
  candidate?: Candidate
  confirmed: Partial<Record<Topic, string>>
  undo?: { topic: Topic; previous?: string }
  notice: string
}

export function initial(owner: Owner): State {
  return {
    owner, service: 'A', revision: 0, memory: false, suggestions: false, confirmed: {},
    notice: '先开启记忆和本地建议，再选择一轮合成问答。',
  }
}

// Both queued work and the review form hold a lease on the originating
// revision. Even an A → B → A switch or a repeated sample retires the lease.
function retire(s: State, notice: string): State {
  return { ...s, revision: s.revision + 1, pending: undefined, candidate: undefined, notice }
}

function owns(s: State, t: Ticket) {
  return s.memory && s.suggestions && t.owner === s.owner && t.revision === s.revision &&
    t.service === s.service
}

export function start(s: State, sample: SampleId): State {
  const next = retire(s, '未开启本地建议。')
  if (!s.memory || !s.suggestions) return next
  const turn: Sample = samples[sample]
  if ((turn.phase ?? 'success') !== 'success' || !turn.reply.trim()) {
    return { ...next, notice: '这轮不是首次完整成功的正式问答，已跳过。' }
  }
  const pending: Ticket = { owner: s.owner, service: s.service, revision: next.revision, sample }
  return { ...next, notice: '等待本地候选，可切换精灵或取消。', pending }
}

export function finish(s: State, ticket: Ticket): State {
  if (!owns(s, ticket) || ticket.sample !== s.pending?.sample) return s
  const next = { ...s, pending: undefined }
  const { user } = samples[ticket.sample]
  if (/口令|密码|密钥|身份证|手机号|邮箱|账号|令牌|token|[0-9@]/iu.test(user)) {
    return { ...next, notice: '可能含有私密标识，已跳过。' }
  }
  // Full-sentence match, no extraction from the assistant's reply.
  const name = /^请叫我([\p{Script=Han}]{1,6})[。！]?$/u.exec(user)
  const drink = /^(我改口了，现在|我最|我)喜欢喝([\p{Script=Han}]{1,8})[。！]?$/u.exec(user)
  const topic = name ? '称呼' : '饮品'
  const value = name?.[1] ?? drink?.[2]
  if (!value || /玩笑|瞎说|开个玩笑|也许|可能|哈哈|吗/.test(user)) {
    return { ...next, notice: '没有足够明确的第一人称陈述。' }
  }
  const previous = s.confirmed[topic]
  if (value === previous) return { ...next, notice: '与已确认事实重复。' }
  const reason = previous ? '同一主题出现新说法，请核对是否替换。'
    : name ? '用户明确指定称呼。' : '用户明确陈述饮品偏好。'
  return { ...next, notice: '候选尚未参与召回。', candidate: { topic, value, previous, reason, source: user, ticket } }
}

export function decide(s: State, ticket: Ticket, action: 'ignore' | 'confirm' | 'replace', value: string) {
  const c = s.candidate
  if (!c || !owns(s, ticket) || ticket.sample !== c.ticket.sample) return s
  if (action === 'ignore') return retire(s, '已忽略，未写入。')
  if (action !== (c.previous ? 'replace' : 'confirm') || !options[c.topic].includes(value) ||
      value === c.previous) return s
  return {
    ...retire(s, '已确认，仅在本页的模拟空间中生效。'),
    confirmed: { ...s.confirmed, [c.topic]: value }, undo: { topic: c.topic, previous: c.previous },
  }
}

export type Change = 'memory' | 'suggestions' | 'switch' | 'cancel' | 'undo' | 'clear' | Topic

export function change(s: State, operation: Change): State {
  const next = retire(s, '旧候选已失效。')
  switch (operation) {
    case 'memory': return { ...next, memory: !s.memory, suggestions: false, undo: undefined }
    case 'suggestions': return { ...next, suggestions: s.memory && !s.suggestions }
    case 'switch': return {
      ...next, service: s.service === 'A' ? 'B' : 'A', suggestions: false, confirmed: {}, undo: undefined,
      notice: '模拟服务已切换，已使用空白空间并关闭建议。',
    }
    case 'cancel': return next
    case 'clear': return { ...next, confirmed: {}, undo: undefined }
    default: {
      const confirmed = { ...s.confirmed }
      if (operation === 'undo') {
        if (s.undo?.previous) confirmed[s.undo.topic] = s.undo.previous
        else if (s.undo) delete confirmed[s.undo.topic]
      } else delete confirmed[operation]
      return { ...next, confirmed, undo: undefined }
    }
  }
}

export function recall(s: State) {
  return s.memory ? { ...s.confirmed } : {}
}
