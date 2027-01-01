import type { ActionLibrary } from '../appearance/actionProtocol'
import type { Interactions } from '../appearance/partBindings'
import type { Behavior, Book } from '../studio/model'
import type { Preview } from './export'

// Read the same public modules as the raw inspector. The host already chose
// the library and filtered every response before computing the approval digest.
export function PublishedLines({ modules }: Pick<Preview, 'modules'>) {
  const book = modules['lines.json'] as Book | undefined
  const lines = book?.lines ?? []
  const byId = new Map(lines.map(line => [line.id, line.text]))
  const reference = (id: string) => id + ' → ' + (byId.get(id) ?? '成品台词库没有此编号')
  const parts = (modules['appearance.json'] as { interactions?: Interactions } | undefined)?.interactions
  const rules = parts?.rules ?? []
  const inline = rules.filter(r => r.line)
  const refs = rules.filter(r => r.lineId)
  const behavior = modules['behavior.json'] as Behavior | undefined
  const events = Object.entries(behavior?.events ?? {}).flatMap(([event, rule]) =>
    rule.lineIds?.map(id => event + ' · ' + reference(id)) ?? [])
  const program = modules['actions.json'] as { sources: Record<string, { library: ActionLibrary }> } | undefined
  const dialogue = Object.values(program?.sources ?? {}).flatMap(({ library }) =>
    library.composites.flatMap(action => action.segments.flatMap(segment =>
      segment.steps.flatMap(step => step.text ? [action.name + ' · ' + step.text] : []))))

  return <section aria-label="公开台词核对">
    <p>台词库 {lines.length} 句 · {lines.filter(line => line.audio).length} 句带原音</p>
    <p>公开部位短句 {inline.length} 句 · 部位台词引用 {refs.length} 条</p>
    {parts && <small>公开部位声明随形象素材分发。单宠程序暂不支持这些部位手势。本只和作品的私有标定不会导出。</small>}
    {!!lines.length && <details><summary>查看台词库 · {book?.name}</summary>
      <pre>{lines.map(line => line.id + ' · ' + line.text + (line.audio ? '（带原音）' : '')).join('\n')}</pre>
    </details>}
    {!!inline.length && <details><summary>查看公开部位短句</summary>
      <pre>{inline.map(r => [r.partId, r.gesture, r.line].join(' · ')).join('\n')}</pre>
    </details>}
    {!!refs.length && <details><summary>查看部位台词引用</summary>
      <pre>{refs.map(r => [r.partId, r.gesture, reference(r.lineId!)].join(' · ')).join('\n')}</pre>
    </details>}
    {!!events.length && <details><summary>行为台词引用 {events.length} 条</summary><pre>{events.join('\n')}</pre></details>}
    {!!dialogue.length && <details><summary>组合动作对白 {dialogue.length} 句</summary><pre>{dialogue.join('\n')}</pre></details>}
  </section>
}
