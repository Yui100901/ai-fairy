import { InteractionKit } from '../interactions/InteractionKit'
import { useLayoutEffect, useRef, useState } from 'react'
import type { Profile } from '../../profiles/model'
import type { Pack } from '../../wardrobe/Preview'
import type { Confirm } from '../LibraryEditor'
import { InteractionDesigner } from './InteractionDesigner'
import { ActionDetail } from './ActionDetail'
import { LibraryPanel, LibraryTools } from './LibraryPanel'
import type { AuthorApi } from './api'
import { definitions } from './builder'
import { useAuthor, type Author, type Check } from './useAuthor'
import './actions.css'

const uses: Record<string, string> = {
  composite: '组合', atom: '原子', rule: '规则', shortcut: '快捷动作', instance: '精灵', work: '作品', dependency: '依赖',
}

function ReviewPanel({ editor, check }: { editor: Author; check: Check }) {
  const switching = check.type === 'switch'
  const id = switching ? check.id : check.review.sourceId
  const version = switching ? check.version : check.review.version
  const { affected, revision } = switching ? check : check.review
  const stale = editor.index.revision !== revision
  const action = switching ? version == null ? '下架' : '切换版本' : check.type === 'import' ? '导入' : '发布'
  return <div className="as-review">
    <section className="as-main">
      <h3>确认{action} · {id} {version != null && ' · v' + version}</h3>
      <p>当前目录修订号 {revision}。保存后更新本机可用动作，个人权限和规则开关保持不变。</p>
      {version == null && <p>下架后依赖本库的动作可能无法使用。其他作品与历史版本均会保留。</p>}
      {!switching && <>
        {check.review.warnings.map((warning, i) => <p key={i} className="fs-warning">{warning}</p>)}
        <div className="as-card">
          <strong>已检查的依赖 · {check.review.dependencies.length}</strong>
          {check.review.dependencies.map(dep => <p key={dep.sourceId}>{dep.sourceId} · 主版本 {dep.major}
            {' · v' + dep.version + ' · ' + dep.contentSha256.slice(0, 10)}</p>)}
        </div>
      </>}
      <div className="as-card">
        <strong>受影响的引用 · {affected.length}</strong>
        {!affected.length && <p>没有找到已有的组合、规则、快捷动作、作品或精灵引用。</p>}
        {affected.map((row, i) => <p key={i}>{uses[row.kind] ?? row.kind} · {row.owner} · {row.id}</p>)}
      </div>
      {stale && <p role="alert">动作目录已变更，返回后请重新检查。</p>}
    </section>
    <div className="fs-bottom fs-row">
      <button type="button" onClick={() => editor.setPending(undefined)}>返回编辑</button>
      <button type="button" className="fs-primary" disabled={stale} onClick={editor.apply}>确认{action}</button>
    </div>
  </div>
}

interface Props {
  api?: AuthorApi
  packs: Pack[]
  pets: Profile[]
  confirm: Confirm
  onDirty: (dirty: boolean) => void
  onBusy: (busy: boolean) => void
  visible: boolean
}

export function ActionWorkbench({ api, packs, pets, confirm, onDirty, onBusy, visible }: Props) {
  const editor = useAuthor(api, confirm)
  const { index, file, selected, busy, pending, error, message } = editor
  const editable = file?.kind === 'draft' && !!api
  const item = file && definitions(file.document.library).find(item => item.id === selected)
  const main = useRef<HTMLDivElement>(null)
  const [design, show] = useState(false)
  const [opened, start] = useState(false)
  const [editing, dirty] = useState(false)
  const [saving, lock] = useState(false)
  useLayoutEffect(() => { onBusy(busy || saving) }, [busy, saving, onBusy])
  useLayoutEffect(() => { onDirty(!!file?.dirty || editing) }, [file?.dirty, editing, onDirty])
  useLayoutEffect(() => { if (main.current) main.current.scrollTop = 0 }, [file?.source, selected])
  return <fieldset className="as-shell" disabled={busy || saving} hidden={!visible} aria-label="动作创作">
    {opened && <InteractionDesigner Kit={InteractionKit} visible={design && visible} api={api} pets={pets} packs={packs}
      close={() => show(false)} onDirty={dirty} onBusy={lock} revision={index.revision} />}
    {!design && (pending ? <ReviewPanel editor={editor} check={pending} /> : <>
      <LibraryPanel editor={editor} canWrite={!!api} design={() => { start(true); show(true) }} />
      <div className="as-main" ref={main}>
        {!api && <p className="fs-warning">浏览器仅预览内置动作。创作、导入和发布请使用桌面版。</p>}
        <LibraryTools editor={editor} canWrite={!!api} />
        {item && file && <ActionDetail key={file.kind + '/' + file.source + '/' + item.id}
          item={item} editor={editor} api={api} packs={packs} pets={pets} confirm={confirm} />}
        {editable && !item && <section className="as-card">
          <h3>先选一个动作模板</h3>
          <p>从“咬一口”开始，为不同形象选择素材，再插入“单宠点心”或“双宠偷吃”试演。也可新建自己的原子和组合。</p>
        </section>}
      </div>
      <div className="fs-bottom fs-row">
        <div className="fs-message" role={error ? 'alert' : 'status'}>
          {busy ? '处理中…' : error || message || (editable ?
            (file.dirty ? '更改尚未保存。' : '草稿已保存。') + '可保存未完成的草稿。' : '动作目录 · 修订 ' + index.revision)}
        </div>
        {error && <button type="button" onClick={editor.reload}>重新读取动作库</button>}
        {editable && <>
          <button type="button" onClick={editor.save}>保存草稿</button>
          <button type="button" className="fs-primary" onClick={editor.preflight}>检查并发布</button>
        </>}
      </div>
    </>)}
  </fieldset>
}
