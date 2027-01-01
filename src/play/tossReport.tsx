import { memo, useLayoutEffect, useState } from 'react'
import { getFrame } from '../appearance/frame'
import { interactionFor, interactionId } from '../appearance/interactions'
import { prepareTossImages, type TossImage } from '../appearance/tossImages'
import type { Profile } from '../profiles/model'
import type { Work } from '../studio/model'
import { stepMs, type Point } from './tossSimulation'

interface Stage {
  from: number
  name: string
  action?: string
  image?: TossImage
  status?: string
  readyMs?: number
  paintMs?: number
  receipt?: string
}

interface Report {
  round: number
  started: number
  wait: number
  stages: Stage[]
}

export function phaseAt(frame: Point | undefined, index: number, end: number, last: number) {
  return last > end && index >= last ? 'dizzy' : frame?.edge === 'peek' ? 'edge-peek' : frame?.phase
}

export function useTossReport(pet: Profile | Work, frames: Point[], last: number, index: number,
  reduced: boolean, round: number, active: boolean) {
  const [report, set] = useState<Report>()
  const [previous, save] = useState<Report>()
  function archive() {
    // Keep one comparison, without retaining images or native plans.
    if (report) save({ ...report, stages: report.stages.map(({ image, ...row }) => row) })
  }
  useLayoutEffect(() => { if (!active) save(undefined) }, [active])
  const petId = 'generation' in pet ? pet.id : undefined
  const { packId, modelSettings } = pet
  const mode = modelSettings?.packId === packId ? modelSettings?.mode : undefined
  useLayoutEffect(() => {
    if (!frames.length || reduced) { set(undefined); return }
    const stages: Stage[] = []
    const flight: Stage[] = []
    let right = false
    for (let i = 0; i <= last; i++) {
      const point = frames[Math.min(i, frames.length - 1)]!
      right = point.wall?.right ?? right
      const phase = phaseAt(point, i, frames.length - 1, last)
      const item = phase && interactionFor(phase)
      const action = item && interactionId(item.key, right ? 'right' : 'left')
      if (stages.length && stages.at(-1)!.action === action) continue
      const stage = { action, name: item?.name ?? '碰边即停', from: i }
      stages.push(stage)
      if (item?.group === 'flight') flight.push(stage)
    }
    function start(images: TossImage[], wait: number) {
      images.forEach((image, i) => {
        const stage = flight[i]!
        stage.image = image
        stage.status = image.status
        stage.readyMs = image.readyMs
      })
      set({ round, started: performance.now(), wait, stages })
    }
    if (!packId) { start([], 0); return }
    return prepareTossImages(packId, petId, mode, flight.map(s => s.action!), start)
  }, [frames, last, packId, petId, mode, reduced, round])

  const current = report?.round === round ? report : undefined
  const stage = current?.stages.reduce((active, next) => next.from <= index ? next : active)
  useLayoutEffect(() => {
    // A missed animation frame may have skipped one or more short stages.
    if (current && stage) for (const row of current.stages) {
      if (row.from >= stage.from) break
      row.image?.release()
    }
  }, [current, stage])

  function painted(canvas: HTMLCanvasElement) {
    if (!current || !stage || stage.paintMs !== undefined) return
    const frame = getFrame(canvas)
    if (!frame || frame.placeholder) return
    const detail = frame.interaction
    if (detail && detail.request !== stage.action) return
    const paintMs = Math.round(performance.now() - current.started)
    const receipt = detail && [detail.selected, detail.media, detail.reason].filter(Boolean).join(' · ')
    set(prev => prev === current ? { ...current, stages: current.stages.map(s =>
      s === stage ? { ...s, paintMs, receipt } : s) } : prev)
  }
  return { report: current, previous, archive, image: stage?.image, painted }
}

export const TossReport = memo(function TossReport({ report, past = false }: { report: Report; past?: boolean }) {
  const { round, wait, stages } = report
  const warnings = new Set(stages.flatMap(({ name, status }) =>
    status && status !== '专用图就绪' ? [name + ' · ' + status] : []))
  return <>
    {!past && warnings.size > 0 && <small role="status">{[...warnings].join('。')}</small>}
    <details data-toss-round={round}>
      <summary>第 {round} 轮绘制记录 · 准备 {wait} 毫秒</summary>
      <small>就绪时间从准备开始算。阶段与首绘时间从轨迹开始算，单位均为毫秒。仅记录各阶段首次实际绘制。</small>
      {stages.map(({ from, action, name, status, readyMs, paintMs, receipt }, i) =>
        <div key={from} data-toss-phase={action} data-ready-ms={readyMs} data-paint-ms={paintMs} data-receipt={receipt}>
          {name} {from * stepMs}–{stages[i + 1] ? stages[i + 1]!.from * stepMs : '停留'}
          {' · '}{status ?? '按需显示'} {readyMs}
          {' · 首绘 '}{paintMs ?? '—'}{' · 回执 '}{receipt ?? '—'}
        </div>)}
    </details>
  </>
})
