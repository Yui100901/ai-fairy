import { useEffect, useState } from 'react'
import type { AtomicAction } from '../../appearance/actionProtocol'
import type { Profile } from '../../profiles/model'
import type { Pack } from '../../wardrobe/Preview'
import type { Confirm } from '../LibraryEditor'
import { BindingEditor } from './BindingEditor'
import { ActionFields, Markers, NumberField, Title } from './Fields'
import { Rehearsal } from './Rehearsal'
import { RuleEditor } from './RuleEditor'
import { Timeline } from './Timeline'
import type { ActionDocument, AuthorApi } from './api'
import { definitions, getBinding, kind, removeAction, sections, setBinding, type Definition } from './builder'
import type { Author } from './useAuthor'

interface Props {
  api?: AuthorApi
  editor: Author
  item: Definition
  pets: Profile[]
  packs: Pack[]
  confirm: Confirm
}

function Mapping({ api, editor, packs, atom, document }: {
  api: AuthorApi; editor: Author; packs: Pack[]; atom: AtomicAction; document: ActionDocument
}) {
  const bound = document.bindings.filter(b => b.actionId === atom.id).map(b => b.appearanceId)
  const [selected, select] = useState<string>()
  useEffect(() => {
    if (editor.issue?.target === atom.id && editor.issue.appearance) select(editor.issue.appearance)
  }, [editor.issue, atom.id])
  const options = new Map(packs.map(pack => [pack.packId, pack.displayName]))
  for (const id of bound) if (!options.has(id)) options.set(id, '已缺失')
  const pack = selected ?? bound[0] ?? packs[0]?.packId ?? ''
  return <section className="as-card">
    <div className="fs-row"><strong>作者映射</strong><span className="as-label">已设置 {bound.length} 个形象</span></div>
    <p>映射随动作库版本在本机发布。单只精灵的覆盖请在其形象页设置。</p>
    {options.size > 0 && <label>映射形象<select aria-label="映射形象" value={pack} onChange={event => select(event.target.value)}>
      {[...options].map(([id, name]) => <option key={id} value={id}>{name} · {id.slice(-6)}{bound.includes(id) && ' · 已设置'}</option>)}
    </select></label>}
    <BindingEditor api={api} packId={pack} atom={atom} layer={getBinding(document, pack, atom.id)}
      inherited="角色包映射或动作替代" change={layer => editor.edit(doc => setBinding(doc, pack, atom.id, layer))} />
  </section>
}

function Attributes({ item }: { item: Definition }) {
  return <section className="as-card">
    <h3>{item.name}</h3>
    {'event' in item ? <p>事件 {item.event} · 动作 {item.action} · 优先级 {item.priority}</p> :
      <><p>{'durationMs' in item ? item.durationMs + ' 毫秒' + (item.broadcast ? ' · 可广播' : '') :
        item.slots + ' 个角色 · ' + item.segments.length + ' 个分段'}
        {item.tags.length > 0 && ' · ' + item.tags.join('、')}</p>
        {item.fallback && <p>失败替代 · {item.fallback}</p>}</>}
  </section>
}

export function ActionDetail({ api, editor, item, pets, packs, confirm }: Props) {
  const { document, source, kind: category } = editor.file!
  const { library } = document
  const author = category === 'draft' ? api : undefined
  function change(update: (target: Definition) => void) {
    editor.edit(({ library }) => {
      const target = definitions(library).find(d => d.id === item.id)
      if (target) update(target)
    })
  }
  function remove() {
    confirm('从草稿移除“' + item.name + '”及作者映射？保留引用，发布前需逐项检查。', '移除动作', () => {
      editor.edit(doc => {
        removeAction(doc, item.id)
        editor.select(definitions(doc.library)[0]?.id)
      })
    })
  }
  return <>
    <div className="fs-row"><span className="as-label">{sections[kind(item)]}</span>
      <code className="fs-grow">{item.id}</code>
      {author && <button type="button" className="fs-danger" onClick={remove}>移除动作</button>}
    </div>
    {author ? <>
      <Title item={item} hidden={!!library.hidden?.includes(item.id)}
        change={name => change(next => { next.name = name })}
        hide={value => editor.edit(({ library }) => {
          const ids = new Set(library.hidden)
          if (value) ids.add(item.id)
          else ids.delete(item.id)
          library.hidden = [...ids]
        })} />
      {'event' in item ? <RuleEditor library={library} rule={item}
        change={edit => change(next => { if ('event' in next) edit(next) })} /> :
        <>
          <ActionFields item={item} library={library} change={edit => editor.edit(({ library }) => {
            const target = [...library.atoms, ...library.composites].find(d => d.id === item.id)
            if (target) edit(target, library)
          })} />
          {'segments' in item ? <Timeline library={library} group={item}
            issue={editor.issue?.target === item.id ? editor.issue : undefined}
            change={edit => change(next => { if ('segments' in next) edit(next) })} /> :
            <>
              <NumberField label="动作时长（毫秒）" min={1} value={item.durationMs}
                change={value => change(next => { if ('durationMs' in next) next.durationMs = value })} />
              <Markers atom={item} change={edit => change(next => { if ('durationMs' in next) edit(next) })} />
              <Mapping api={author} packs={packs} editor={editor} atom={item} document={document} />
            </>}
        </>}
    </> : <Attributes item={item} />}
    <Rehearsal key={'segments' in item ? item.slots : item.id}
      document={document} source={source} action={item} pets={pets} drafts={author} published={category === 'studio' || category === 'library'} />
  </>
}
