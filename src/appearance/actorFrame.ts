import { getFrame } from './frame'

// Copy synchronously from RenderSurface.onPaint. No parent DOM, overlays,
// display capture or extra WebGL context. The caller owns the destination.
export function drawActorFrame(ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement,
  x: number, y: number, width: number, height: number) {
  if (!getFrame(canvas)) throw Error('角色画面尚未完成或已经失效。')
  if (![x, y, width, height].every(Number.isFinite) || !(width > 0 && height > 0) ||
    !canvas.width || !canvas.height || Math.max(canvas.width, canvas.height, width, height) > 4096) {
    throw Error('角色画面尺寸无效。')
  }
  ctx.drawImage(canvas, x, y, width, height)
}
