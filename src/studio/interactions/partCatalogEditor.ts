import { semanticId } from '../../appearance/hotspots'
import type { Interactions, Part } from '../../appearance/partBindings'
import { partById } from './parts'
import { labelOk, partCatalog } from './partRuleOptions'

export interface PartDraft {
  part: Part
  creating: boolean
  other?: Part
}

export function boundParts(author: Interactions, value: Interactions, used?: readonly string[]) {
  return new Set(used ?? [
    ...Object.values({ ...author.zones, ...value.zones }),
    ...(value.spatial ?? author.spatial ?? []).map(z => z.partId),
  ])
}

export function removalError(author: Interactions, value: Interactions, id: string,
  used: ReadonlySet<string> = boundParts(author, value)) {
  // Restoring an override leaves the original definition at this ID.
  if (author.parts?.some(p => p.id === id)) return ''
  const references: string[] = []
  if (used.has(id)) references.push('区域绑定')
  if (value.rules?.some(r => r.partId === id) || author.rules?.some(r => r.partId === id)) references.push('反馈规则')
  const children = [...partCatalog(author, value).values()].filter(p => p.parent === id)
  if (children.length) references.push('子部位「' + children.map(p => p.name).join('、') + '」')
  return references.length ? '请先调整引用该部位的' + references.join('、') + '，再移除定义。' : ''
}

function catalogError(parts: Map<string, Part>) {
  const custom = Array.from(parts.values()).filter(p => !partById(p.id))
  if (custom.length > 64) return '合并作者设置后最多保留 64 个自定义部位。'
  for (const p of custom) {
    if (!semanticId.test(p.id)) return '部位编号需要 1 至 64 个英文字母、数字、下划线或连字符。'
    if (!labelOk(p.name, 32)) return '名称需要 1 至 32 个字，不接受首尾留空或控制字符。'
    if (p.opposite !== undefined) {
      const other = parts.get(p.opposite)
      if (!other || other.id === p.id || other.opposite !== p.id || other.base !== p.base || partById(other.id)) {
        return '另一侧必须是同类自定义部位，且左右相互指向。'
      }
    }
    const visited = new Set([p.id])
    let parent = p.parent
    while (parent !== undefined) {
      if (visited.has(parent)) return '父级不能循环引用 · ' + p.name
      const ancestor = parts.get(parent)
      if (!ancestor || ancestor.base !== p.base) return '请先调整「' + p.name + '」的父级，父级需要存在且属于同一类。'
      visited.add(parent)
      parent = ancestor.parent
    }
  }
  return ''
}

// Both sides must change in a single draft update. Avoid writing a local
// copy of an author-defined counterpart when the pair is unchanged.
export function revisePart(author: Interactions, value: Interactions, draft: PartDraft, reset = false,
  used?: ReadonlySet<string>):
  { next?: Interactions; error?: string } {
  const { part, creating, other } = draft
  const all = partCatalog(author, value)
  const overrides = new Map(value.parts?.map(p => [p.id, p]))
  function updatePartner(p: Part) {
    const original = author.parts?.find(a => a.id === p.id)
    if (original && original.base === p.base && original.name === p.name
      && original.opposite === p.opposite && original.parent === p.parent) overrides.delete(p.id)
    else overrides.set(p.id, p)
  }
  const before = all.get(part.id)
  if (partById(part.id)) return { error: '不能覆盖标准部位。' }
  if (creating && before) return { error: '此编号已经存在，请选择该部位进行编辑。' }
  if (reset) {
    const error = removalError(author, value, part.id, used)
    if (error) return { error }
  }
  const replacement = reset ? author.parts?.find(p => p.id === part.id) : other ? { ...part, opposite: other.id } : part
  if (before?.opposite && before.opposite !== replacement?.opposite) {
    const former = all.get(before.opposite)
    if (former?.opposite === part.id) {
      const unpaired = { ...former }
      delete unpaired.opposite
      updatePartner(unpaired)
    }
  }
  if (reset) overrides.delete(part.id)
  else overrides.set(part.id, replacement!)
  if (replacement?.opposite !== undefined) {
    if (!reset && other && all.has(other.id)) return { error: '另一侧编号已经存在，请从列表中选择。' }
    const partner = !reset && other ? other : all.get(replacement.opposite)
    if (!partner || partner.id === part.id || partner.base !== replacement.base || partById(partner.id)) {
      return { error: '另一侧需要不同的自定义编号，且与本部位属于同一类。' }
    }
    if (partner.opposite && partner.opposite !== part.id) return { error: '另一侧已经配对，请先解除原有配对。' }
    if (partner.opposite !== part.id || (!reset && other)) {
      updatePartner({ ...partner, opposite: part.id })
    }
  }
  const next = { ...value }
  if (overrides.size) next.parts = [...overrides.values()]
  else delete next.parts
  const error = catalogError(partCatalog(author, next))
  return error ? { error } : { next }
}
