import type { Group, GroupScale } from './model'
import './size.css'

export type SizeChoice = Pick<GroupScale, 'target'> & { percent?: number }

export function SizeSettings({ original, group, canScaleGroups, choice, change }: {
  original: number
  group?: Group
  canScaleGroups?: boolean
  choice: SizeChoice
  change: (next: SizeChoice) => void
}) {
  const { target } = choice
  const scale = typeof target === 'number' && target !== 0 ? group?.copies[target - 1] : original
  const percent = choice.percent ?? Math.round((scale ?? original) * 100)
  const adjust = (value: number) => change({ target, percent: value })

  return <section className="pet-size" aria-label="桌面大小">
    <div className="size-heading">
      <strong>桌面大小</strong>
      {canScaleGroups && <select aria-label="调节范围" value={target} onChange={event => {
        const value = event.target.value
        change({ target: value === 'group' || value === 'all' ? value : Number(value) })
      }}>
        <option value="0">原件</option>
        {group?.copies.map((_, i) => <option key={i} value={i + 1}>分身 {i + 1}</option>)}
        {scale === undefined && <option value={target} disabled>分身已收回</option>}
        <option value="group">当前整组</option>
        <option value="all">全部已启用的精灵</option>
      </select>}
    </div>
    {scale === undefined ? <p role="alert">分身已收回，请重新选择调节范围。</p> : <>
      <div className="size-track">
        <input type="range" aria-label="精灵大小" aria-valuetext={percent + '%'} min={50} max={500} step={5}
          value={percent} onChange={event => adjust(event.target.valueAsNumber)} />
        <output>{percent}%</output>
      </div>
      <div className="size-presets">
        {[50, 100, 200, 300, 500].map(value =>
          <button key={value} type="button" aria-pressed={value === percent}
            onClick={() => adjust(value)}>{value}%</button>)}
      </div>
      <p>{target === 'all' ? '调整后保存会覆盖所有已启用精灵及分身的大小，包括已收起的精灵。'
        : target === 'group' ? '调整后保存会统一原件与本组分身的大小。'
          : target === 0 ? '只调整原件，已有分身保持不变。' : '仅修改此分身，取消复制或退出后清除。'}</p>
      <p>每步 5%，空间不足时按可用桌面显示。</p>
    </>}
  </section>
}
