// Profile ids are the entire writable protocol. The native player owns all
// numbers. The rehearsal shows the same four bounded profiles locally.
export const presets = {
  normal: { name: '普通 · 标准重量，轻弹，可旋转', gravity: 2250, bounce: .29 },
  heavy: { name: '沉稳 · 重，低弹，不旋转', gravity: 3300, bounce: .10 },
  spring: { name: '弹跳 · 轻，高弹，可旋转', gravity: 1950, bounce: .55 },
  glide: { name: '滑翔 · 空中恢复，缓降，不旋转', gravity: 1400, bounce: 0 },
} as const
export type Physics = keyof typeof presets
