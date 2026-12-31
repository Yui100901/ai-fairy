import { useState } from 'react'
import type { Definition, Section } from './builder'
import { addAtom, addGroup, addRule, definitions, kind, sections, type Pattern } from './builder'
import { category, versions, type Author } from './useAuthor'
import type { Header } from './api'

const identity = (row: Header) => row.kind + '/' + row.sourceId
const label = (row: Header) => category[row.kind] + ' · ' + (row.kind === 'builtin' ? '内置动作' : row.name) + ' · v' + row.version

export function LibraryPanel({ editor, canWrite, design }: { editor: Author; canWrite: boolean; design: () => void }) {
  const { file, index, selected } = editor
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Section | 'all'>('all')
  const [swap, setSwap] = useState(false)
  const menus = [...index.drafts, ...index.sources]
  const key = file?.kind + '/' + file?.source
  const custom = file?.kind === 'draft' && canWrite
  const library = file?.document.library
  const rows = library ? definitions(library).filter(item => {
    if (filter !== 'all' && kind(item) !== filter) return false
    const labels = 'tags' in item ? item.tags : [item.event]
    return [item.id, item.name, ...labels].join(' ').toLowerCase().includes(search.trim().toLowerCase())
  }) : []
  function clear() { setSearch(''); setFilter('all') }
  function add(what: Section | 'bite' | Pattern) {
    editor.edit(({ library }) => {
      const item: Definition = what === 'atoms' || what === 'bite' ? addAtom(library, what === 'bite') :
        what === 'rules' ? addRule(library, selected) : addGroup(library, what === 'composites' ? 'blank' : what, selected, swap)
      editor.select(item.id)
    })
    clear()
  }
  return <aside className="as-library">
    <button type="button" className="fs-primary" onClick={design}>按互动设计角色</button>
    <label>选择动作库<select aria-label="选择动作库" value={key}
      onChange={event => {
        const row = menus.find(row => identity(row) === event.target.value)
        if (row) { clear(); editor.open(row) }
      }}>
      {!menus.some(row => identity(row) === key) &&
        <option value={key}>{file ? '未保存 · ' + (library?.name || file.source) : '正在读取动作库…'}</option>}
      {menus.map(row => <option key={identity(row)} value={identity(row)}>{label(row)} · {row.sourceId}</option>)}
    </select></label>
    {canWrite && <div className="fs-row">
      <button type="button" className="fs-primary" onClick={() => { clear(); editor.create() }}>新建动作库</button>
      <button type="button" onClick={editor.importFile}>导入动作库</button>
    </div>}
    <input type="search" aria-label="搜索动作" placeholder="搜索名称、标签或编号" value={search}
      onChange={event => setSearch(event.target.value)} />
    <div className="as-filters" role="group" aria-label="动作类型">
      <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部</button>
      {(Object.keys(sections) as Section[]).map(section => <button type="button" key={section}
        aria-pressed={filter === section} onClick={() => setFilter(section)}>{sections[section]}</button>)}
    </div>
    {custom && <>
      <div className="fs-row as-add">
        <button type="button" onClick={() => add('atoms')}>新建原子</button>
        <button type="button" onClick={() => add('composites')}>新建组合</button>
        <button type="button" onClick={() => add('rules')}>新建规则</button>
      </div>
      <details className="as-patterns" open>
        <summary>点心模板</summary>
        <p>选择原子再插入组合，模板会展开成可编辑分段。</p>
        <label className="fs-check"><input type="checkbox" checked={swap}
          onChange={event => setSwap(event.target.checked)} />对调双宠角色</label>
        <div className="fs-row">
          <button type="button" onClick={() => add('bite')}>咬一口</button>
          <button type="button" onClick={() => add('snack')}>单宠点心</button>
          <button type="button" onClick={() => add('duet')}>双宠偷吃</button>
          <button type="button" onClick={() => add('choice')}>单宠限时选择</button>
          <button type="button" onClick={() => add('receipt')}>星星签收</button>
          <button type="button" onClick={() => add('cookies')}>双宠偷吃与分享</button>
          <button type="button" onClick={() => add('relay')}>三宠接力</button>
        </div>
      </details>
    </>}
    <div className="as-items" aria-label="动作列表">
      {rows.map(item => <button key={item.id} type="button"
        aria-pressed={selected === item.id} onClick={() => editor.select(item.id)}>
        <span>{sections[kind(item)]}</span><strong>{item.name || '未命名'}</strong>
        <small>{library?.hidden?.includes(item.id) && '已隐藏 · '}{item.id}</small>
      </button>)}
      {!rows.length && <p>{search || filter !== 'all' ? '未找到匹配的动作。' : '新建动作或插入点心模板开始创作。'}</p>}
    </div>
    {canWrite && Object.keys(index.versions).some(id => !Object.hasOwn(index.active, id)) &&
      <details><summary>已下架的动作库</summary>
        {Object.keys(index.versions).filter(id => !Object.hasOwn(index.active, id)).map(id =>
          <div key={id}><strong>{id}</strong><div className="fs-row">{versions(index, id).map(version =>
            <button type="button" key={version} onClick={() => editor.switchVersion(id, version)}>恢复 v{version}</button>)}</div></div>)}
      </details>}
  </aside>
}

export function LibraryTools({ editor, canWrite }: { editor: Author; canWrite: boolean }) {
  const { index, file } = editor
  if (!file) return null
  const { kind, source, document: { library } } = file
  const editable = kind === 'draft'
  const released = kind === 'studio' || kind === 'library'
  const prior = versions(index, source).filter(version => version !== index.active[source])
  const current = index.sources.find(row => row.sourceId === source)
  const stale = !editable && (!current || current.version !== library.revision)
  return <div className="as-tools">
    <div className="fs-row">
      {editable ? <label className="fs-grow">动作库名称<input aria-label="动作库名称" maxLength={80} value={library.name ?? ''}
        onChange={event => editor.edit(next => { next.library.name = event.target.value })} /></label> :
        <h3 className="fs-grow">{kind === 'builtin' ? '内置动作' : library.name || source}</h3>}
      <span className="as-label">{category[kind]} · v{library.revision}</span>
      {canWrite && <button type="button" onClick={() => editor.create(true)}>
        {editable ? '另存为新库' : '复制为自定义'}</button>}
    </div>
    <div className="fs-row"><code className="fs-grow">{source}</code>
      {stale && current && <button type="button" onClick={() => editor.open(current)}>读取最新版本</button>}
      {canWrite && !stale && <>
        {kind === 'studio' && <button type="button" onClick={editor.editReleased}>继续编辑</button>}
        {editable && <button type="button" className="fs-danger" onClick={editor.discard}>删除草稿</button>}
        {released && <>
          <button type="button" onClick={editor.exportFile}>导出独立动作库</button>
          <button type="button" className="fs-danger" onClick={() => editor.switchVersion(source, null)}>下架</button>
        </>}
      </>}
    </div>
    {stale && <p role="alert">目录已更改，当前显示上次打开的快照。</p>}
    {canWrite && released && !!prior.length && <details>
      <summary>历史版本 · {prior.length}</summary>
      <div className="fs-row">{prior.map(version => <button key={version} type="button"
        onClick={() => editor.switchVersion(source, version)}>切换到 v{version}</button>)}</div>
    </details>}
    {!!library.dependencies?.length && <details><summary>依赖来源 · {library.dependencies.length}</summary>
      {library.dependencies.map(dep => <p key={dep.sourceId}>{dep.sourceId} · 主版本 {dep.major} · {dep.actions.join('、')}</p>)}
    </details>}
  </div>
}
