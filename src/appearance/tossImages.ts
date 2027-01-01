import { sampleFrame } from './atomic'
import { displayOrder, type DisplayMode } from './model3d'
import { resolveAction, selectAsset, type Candidate, type Plan } from './pack'
import { readPng } from './png'
import { readStrip } from './strips'

export const tossWaitMs = 600

// A ticket belongs to one occurrence on the local stage. It can only be
// redeemed by the matching player and never outlives this rehearsal.
export interface TossImage {
  status: string
  readyMs?: number
  match(packId: string, action: string, petId?: string): {
    plan: Plan; asset?: Candidate; take(): ImageBitmap | undefined
  } | undefined
  release(): void
}

export function prepareTossImages(packId: string, petId: string | undefined, mode: DisplayMode | undefined,
  actions: readonly string[], done: (images: TossImage[], elapsed: number) => void) {
  const started = performance.now()
  const history = new Map<string, number>()
  let preparing = true
  const current = () => preparing && performance.now() - started < tossWaitMs

  function ticket(action: string) {
    let plan: Plan | undefined
    let asset: Candidate | undefined
    let image: ImageBitmap | undefined
    function take() {
      const bitmap = image
      image = undefined
      return bitmap
    }
    const result: TossImage = {
      status: '准备超时，按需加载，有旧图时短暂保留',
      match(pack, request, owner) {
        if (plan && pack === packId && request === action && owner === petId) return { plan, asset, take }
      },
      release() { take()?.close(); plan = undefined },
    }
    async function load() {
      try {
        const resolved = await resolveAction(packId, action, { petId, sourceId: 'builtin' })
        if (!current()) return
        plan = resolved
        if (displayOrder(plan, packId, { packId, mode })[0] === '3d') {
          result.status = '模型按需播放'
          return
        }
        if (!plan.candidates.length) {
          result.status = '缺少专用图，回退到封面或内置形象'
          return
        }
        asset = selectAsset(plan, history, mode ?? 'auto')
        const fallback = plan.reason || plan.resolvedAction !== action
        if (asset.kind === 'video') {
          result.status = fallback ? '缺少专用图，回退视频按需播放' : '视频按需播放'
          return
        }
        // A cut may start in a later shard. Never warm the neighbouring pose.
        const bitmap = asset.kind === 'strip' && asset.frameCount > 1
          ? (await readStrip(packId, asset, Math.floor(sampleFrame(asset, 0) / asset.perStrip), current, plan.catalogRevision))?.bitmap
          : await readPng(packId, asset.assetId, plan.catalogRevision, current)
        if (!current()) { bitmap?.close(); return }
        if (!bitmap) throw Error('缺图')
        image = bitmap
        result.readyMs = Math.round(performance.now() - started)
        result.status = fallback ? '缺少专用图，回退图就绪' : '专用图就绪'
      } catch {
        if (current()) result.status = '素材读取失败，按需重试或回退'
      }
    }
    return { result, load }
  }

  // Two readers share a single deadline. At most ten opening images (each
  // at most six 384px frames), even if a trajectory contains more stages.
  const tickets = actions.slice(0, 10).map(ticket)
  let index = 0
  async function worker() {
    while (current() && index < tickets.length) await tickets[index++]!.load()
  }
  function finish() {
    if (!preparing) return
    preparing = false
    window.clearTimeout(timer)
    done(tickets.map(t => t.result), Math.round(performance.now() - started))
  }
  const timer = window.setTimeout(finish, tossWaitMs)
  void Promise.all([worker(), worker()]).then(finish)
  return () => {
    preparing = false
    window.clearTimeout(timer)
    for (const t of tickets) t.result.release()
  }
}
