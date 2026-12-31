// Profile ids are the entire writable protocol. The native player owns all
// numbers. These labels only identify the four native presets.
export const presets = {
  normal: { name: '普通 · 标准重量，轻弹，可旋转' },
  heavy: { name: '沉稳 · 重，低弹，不旋转' },
  spring: { name: '弹跳 · 轻，高弹，可旋转' },
  glide: { name: '滑翔 · 空中恢复，缓降，不旋转' },
} as const
export type Physics = keyof typeof presets

export const sideImpacts = { bounce: '按力度反弹', peek: '躲进侧边', stop: '碰边即停' } as const
export type SideImpact = keyof typeof sideImpacts
export type WallHit = { atMs: number; right: boolean; incoming: number; outgoing: number }
