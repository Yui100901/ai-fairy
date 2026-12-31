import type { Emotion, Trait } from '../config'
import type { EventKind, Need } from '../engine'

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
const reasons: Record<string,string> = {
  recalled: '同一伙伴的近期经历', waiting: '时间推进', mandatory: '仅标记强制提醒', costume: '换装并重置触摸',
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
