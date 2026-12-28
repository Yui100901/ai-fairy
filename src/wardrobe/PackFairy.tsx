import { invoke, isTauri } from '@tauri-apps/api/core'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Fairy } from '../pet/Fairy'
import type { FairyProps } from '../pet/drawFairy'

interface FrameProps {
  packId: string
  action: string
  size: number
  preview?: string
  fallback: ReactNode
}

// Only the native normalizer can supply PNG bytes. No URLs, scripts or paths
// from a third-party manifest are handed to the WebView.
async function decode(payload: string) {
  const raw = atob(payload)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }))
}

export function PackFrame({ packId, action, size, preview, fallback }: FrameProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas || failed) return
    let current = true
    const ready = () => canvas.dispatchEvent(new CustomEvent('fairy-frame-ready', { bubbles: true }))
    const render = async () => {
      const payload = preview ?? await invoke<string>('read_pack_frame', { packId, action })
      if (!current) return
      const bitmap = await decode(payload)
      try {
        if (!current) return
        const context = canvas.getContext('2d')
        if (!context || !bitmap.width || !bitmap.height) throw new Error('无法绘制形象')
        const edge = Math.max(1, Math.round(size * window.devicePixelRatio))
        canvas.width = canvas.height = edge
        const scale = edge / Math.max(bitmap.width, bitmap.height)
        const width = bitmap.width * scale
        const height = bitmap.height * scale
        context.drawImage(bitmap, (edge - width) / 2, (edge - height) / 2, width, height)
        ready()
      } finally {
        bitmap.close()
      }
    }
    void render().catch(() => {
      if (!current) return
      setFailed(true)
      // Ask the parent to resample once the built-in fallback has rendered.
      ready()
    })
    return () => { current = false }
  }, [packId, action, preview, size, failed])

  if (failed) return fallback
  return <canvas ref={ref} aria-hidden="true" width={size} height={size}
    style={{ display: 'block', width: size, height: size }} />
}

export function PackFairy({ packId, ...props }: FairyProps & { packId: string | null }) {
  const builtin = <Fairy {...props} />
  if (!packId || !isTauri()) return builtin
  return <PackFrame key={packId + '/' + props.pose} packId={packId} action={props.pose}
    size={props.size} fallback={builtin} />
}
