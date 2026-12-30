import { useEffect, useState } from 'react'
import { queryCatalog } from '../appearance/catalog'
import { previewEntry } from '../play/DemoLibrary'
import { ScorePreview } from '../play/ScorePreview'
import type { Score } from '../play/score'
import type { Profile } from '../profiles/model'
import { reference } from '../runtime/single'
import type { Plan } from './clock'

// The house alone can resolve a multi-role program. This path never calls
// story_prepare, reserves a real desktop actor or updates the diary.
export function CalendarProgram({ plan, pets, close }: { plan: Plan; pets: Profile[]; close: () => void }) {
  const [result, set] = useState<{ score: Score; cast: Profile[] } | null>()
  useEffect(() => {
    let active = true
    async function inspect() {
      const view = await queryCatalog({ entry: 'demo' })
      const item = view.items.find(i => i.composite && reference(i) === plan.action)
      const cast = [plan.target, plan.partner].filter(Boolean).flatMap(id => pets.filter(p => p.id === id))
      if (!item || cast.length !== item.slots) return null
      const report = await previewEntry({ item, key: plan.action, kind: 'composite', source: item.sourceKind,
        slots: item.slots, max: item.slots, tags: item.tags, label: item.name }, cast, view.revision)
      return report.score && report.support !== 'unavailable' && report.support !== 'review'
        ? { score: report.score, cast } : null
    }
    void inspect().catch(() => null).then(value => { if (active) set(value) })
    return () => { active = false }
  }, [plan, pets])
  if (!result) return <p>{result === null ? '剧目不可用，请检查角色与发布状态。' : '正在检查剧目…'}</p>
  return <ScorePreview {...result} still={false} close={close} />
}
