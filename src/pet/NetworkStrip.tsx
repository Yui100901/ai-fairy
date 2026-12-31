import { useLayoutEffect, useRef } from 'react'
import type { Desktop } from '../desktop'
import { currentValue, useMetrics, type Reading } from '../metrics/client'
import { silhouette, silhouetteChange } from './hitMap'

const states = {
  ready: '已过期', expired: '已过期', clock: '时间异常', warming: '预热中', offline: '离线',
  missing: '缺测', denied: '未授权', disabled: '未开启', unsupported: '不支持', timeout: '超时',
}

export function rate(read?: Reading) {
  const bytes = currentValue(read)
  if (bytes === undefined) return read ? states[read.status] : '等待读数'
  if (bytes < 0) return '缺测'
  if (bytes > 0 && bytes < .5) return '<1 B/s'
  if (bytes < 999.5) return Math.round(bytes) + ' B/s'
  if (bytes < 999950) return (bytes / 1000).toFixed(1) + ' KB/s'
  if (bytes >= 1e10) return '≥10⁴ MB/s'
  return (bytes / 1e6).toFixed(1) + ' MB/s'
}

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>
// The hit map, client rects and work area all use CSS pixels. Intersect
// the original's canvas with painted rows, and reserve every other member.
export function stripPosition(rows: number[][], body: Box, view: Box, avoid: Box[]) {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity
  for (let y = Math.max(0, Math.floor(body.top)); y < Math.min(body.bottom, rows.length); y++) {
    const row = rows[y]!
    for (let i = 0; i < row.length; i += 2) {
      const l = Math.max(body.left, row[i]!), r = Math.min(body.right, row[i + 1]!)
      if (l >= r) continue
      left = Math.min(l, left)
      right = Math.max(r, right)
      top = Math.min(y, top)
      bottom = y + 1
    }
  }
  if (!Number.isFinite(top)) return
  function fit(x: number, y: number, stacked: boolean) {
    const w = stacked ? 78 : 156, h = stacked ? 32 : 16
    const l = Math.round(x), t = Math.round(y), r = l + w, b = t + h
    if (l < view.left || r > view.right || t < view.top || b > view.bottom ||
        avoid.some(a => a.left < r && a.right > l && a.top < b && a.bottom > t)) return
    for (let v = t; v < b; v++) {
      const row = rows[v]
      if (!row) return
      for (let i = 0; i < row.length; i += 2) if (row[i]! < r && row[i + 1]! > l) return
    }
    return { left: l, top: t, stacked }
  }
  const center = (left + right) / 2
  const above = fit(Math.max(Math.ceil(view.left), Math.min(center - 78, Math.floor(view.right) - 156)), top - 18, false)
  if (above) return above
  const middle = Math.max(view.top, Math.min((top + bottom) / 2 - 16, view.bottom - 32))
  // Also try the transparent corners including the lower side gutters
  // when the canvas fills the window. Never cover an interactive pixel.
  for (const y of [middle, Math.max(view.top, top - 16), Math.min(bottom, view.bottom - 32)]) {
    const side = fit(Math.min(right + 2, Math.floor(view.right) - 78), y, true)
      ?? fit(Math.max(left - 80, Math.ceil(view.left)), y, true)
    if (side) return side
  }
}

export function NetworkStrip({ host }: { host: Desktop }) {
  const ref = useRef<HTMLDivElement>(null)
  const { download, upload } = useMetrics(['download', 'upload'])
  useLayoutEffect(() => {
    const bar = ref.current!, root = bar.parentElement!
    let frame = 0, live = true
    let unwatch: (() => void) | undefined
    function place() {
      frame = 0
      const rows = silhouette(root)
      const body = root.querySelector('[data-member="0"] canvas')?.getBoundingClientRect()
      if (!rows?.length || !body) { bar.hidden = true; return }
      const area = root.getBoundingClientRect()
      const desktop = window.screen as Screen & { availLeft?: number; availTop?: number }
      const x = (desktop.availLeft ?? window.screenX) - window.screenX
      const y = (desktop.availTop ?? window.screenY) - window.screenY
      const view = {
        left: Math.max(0, x), top: Math.max(0, y),
        right: Math.min(root.clientWidth, x + (desktop.availWidth || innerWidth)),
        bottom: Math.min(root.clientHeight, y + (desktop.availHeight || innerHeight)),
      }
      const avoid = Array.from(root.querySelectorAll('.fairy-message:not(:empty),.pet-quota,.member-label'),
        el => el.getBoundingClientRect()).filter(box => box.width && box.height)
      const pos = stripPosition(rows, body, view, avoid)
      bar.hidden = !pos
      if (!pos) return
      bar.style.left = pos.left - area.left + 'px'
      bar.style.top = pos.top - area.top + 'px'
      bar.dataset.stacked = String(pos.stacked)
    }
    function schedule() { if (live && !frame) frame = requestAnimationFrame(place) }
    const changes = new MutationObserver(events => {
      if (events.some(e => !bar.contains(e.target))) schedule()
    })
    changes.observe(root, { childList: true, characterData: true, subtree: true })
    root.addEventListener(silhouetteChange, schedule)
    window.addEventListener('resize', schedule)
    void host.watchMove?.(schedule).then(stop => { if (live) unwatch = stop; else stop() }).catch(() => {})
    place()
    return () => {
      live = false
      unwatch?.()
      cancelAnimationFrame(frame)
      changes.disconnect()
      root.removeEventListener(silhouetteChange, schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [host])
  return <div ref={ref} className="network-strip" hidden aria-live="off">
    <span>↓ {rate(download)}</span><span>↑ {rate(upload)}</span>
  </div>
}
