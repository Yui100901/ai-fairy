import type { Emotion, Trait } from '../config'
import type { EventKind, Need } from '../protocol'

export const traits: Record<Trait, string> = {
  courage: '勇敢', sensitivity: '敏感', curiosity: '好奇', activity: '活泼',
  extraversion: '外向', friendliness: '友善', attachment: '依赖', mischief: '调皮',
}
export const emotions: Record<Emotion, string> = {
  joy: '开心', sadness: '悲伤', fear: '恐惧', curiosity: '好奇', surprise: '惊讶',
  anger: '生气', affection: '亲近', jealousy: '嫉妒', embarrassment: '害羞', boredom: '无聊',
}
export const needs: Record<Need, string> = {
  rest: '休息', play: '娱乐', social: '社交', attention: '关注', exploration: '探索', safety: '安全感', food: '进食',
}
export const events: Record<EventKind, string> = {
  'pet.summon': '召唤', 'pet.head': '摸头', 'pet.play': '玩耍', 'pet.land': '落地',
  'pet.idle': '空闲机会', 'pet.arrive': '到达', 'pet.interaction': '互动阶段',
  'attention.near': '鼠标靠近', 'attention.drag': '拖动', 'attention.typing': '输入节奏',
  'work.phase': '工作阶段', 'work.started': '开始工作', 'work.completed': '工作完成', 'work.failed': '工作失败',
  'work.running': '工作中', 'work.waiting': '工作等待中', 'chat.replied': '回复完成',
  'chat.failed': '回复失败', 'chat.ended': '对话结束', 'chat.thinking': '思考中', 'chat.speaking': '朗读中',
  'touch.poke.confirmed': '逗弄一次', 'touch.soothe.confirmed': '摸头安抚',
  'lift.start': '提起', 'lift.shake.confirmed': '急晃', 'lift.held': '久提', 'lift.release.gentle': '轻放',
  'social.encounter': '新相遇', 'social.ball.near': '纸团靠近', 'social.threat.started': '玩闹威吓',
  'social.watch.started': '旁观摸头', 'social.cooperation.completed': '合作完成', 'social.retreat.completed': '退让完成',
  'social.comfort.completed': '安慰完成', 'social.relay.completed': '接力完成',
}
export const simulationEvents = {...events, 'sim.handoff':'落地后安全交接', 'sim.finish':'反馈播放结束', 'sim.handled':'已有专属受惊表现', 'sim.wait':'仅等待', 'sim.costume':'换装', 'sim.reminder':'合成提醒'}
const reasons: Record<string,string> = {
  'voice-audio':'台词原音','voice-system':'本地合成','voice-openai':'OpenAI 兼容合成','voice-http':'HTTP 合成',
  'voice-script':'沿用组合对白','voice-no-line':'未匹配台词','voice-muted':'按设置静音','voice-busy':'已有朗读或录音',
  'voice-expired':'自动朗读超时','voice-cancelled':'朗读被抢占或配置已变','voice-failed':'声音播放失败',
  'voice-unconfirmed':'台词或参数范围需重新授权','voice-unavailable':'声音不可用',
  'summary-included':'本轮请求已附摘要','summary-skipped':'未授权本轮摘要或主动跳过','summary-expired':'摘要预览已失效',
  'rate-limit':'重复或单次限幅','no-source':'目标没有剩余正贡献','source-exhausted':'目标贡献已完全消退',
  'idle-window':'当前不在本只空闲时段','idle-daily-limit':'本只每日空闲次数已用完',
  'idle-clock':'无法读取本机时间','idle-clock-reversed':'本机日期回拨，暂停空闲动作',
  'program-unbound':'原地安慰需双方各自绑定节目','program-disabled':'一方已停用原地安慰',
  'source-limit':'来源数达上限','aggregate-limit':'累计贡献达上限', eligible:'具备条件',refused:'伙伴拒绝',
  'feedback-only':'等待安全交接', handoff:'安全交接', 'idle-wait':'空闲机会未到', 'no-feedback':'没有待交接的反馈',
  'feedback-handled':'已由专属动作处理', 'feedback-pending':'反馈尚未结束', 'no-playback':'没有播放中的反馈',
  recalled: '同一伙伴的近期经历', waiting: '时间推进', mandatory: '仅标记强制提醒', costume: '换装并重置触摸',
  painted:'已确认素材起播', 'not-started':'未起播即取消', 'not-resting':'未进入有效休息', 'not-recovering':'未进入有效恢复时段',
  'no-recovery':'完成后无需求收益', 'interval-only':'按时间恢复，不额外结算',
  'interval-recovery':'按实际时长恢复', 'no-change':'结算后无变化', recovered:'需求已恢复', cost:'动作消耗',
  candidate:'候选表现', 'daily-limit':'今日次数已用完', 'dependency-version':'素材主版本不匹配',
  'body-occupied':'身体动作被占用', 'undeclared-action':'未声明动作依赖', 'base-scene':'使用基础场景',
  locked: '本轮锁定', 'touch-round':'本轮尚未锁定',
  role: '缺少其他角色', interrupt: '被打断', refuse: '对方拒绝', missing: '缺少素材', perceived: '确认刺激', matched: '命中规则', condition: '条件不符', exclusive: '被同组规则替代',
  expired: '已过期', forbidden: '权限禁止', duplicate: '已去重', overflow: '队列已满',
  revision: '配置已变', owner: '非目标原件', order: '旧序号', inactive: '事件已结束',
  quiet: '选择安静', empty: '没有合格动作', selected: '已选中，尚未起播', busy: '忙碌中',
  unavailable: '缺少素材', cooldown: '冷却中', priority: '优先级较低', 'no-expression': '没有可用表现',
  'variant-weight': '表现权重为零', weight: '意图权重为零', 'fallback-denied': '禁止替代',
  intensity: '强度不符', paused: '已暂停', playing: '已起播', completed: '已完成',
  cancelled: '已取消', interrupted: '被打断', blocked: '已拦截', 'work-takeover': '工作抢占',
}
export const reason = (value: string) => Object.hasOwn(reasons, value) ? reasons[value]! : value
export const number = (value: number) => Number(value.toFixed(3)).toString()
export const percent = (value: number) => number(value * 100) + '%'
