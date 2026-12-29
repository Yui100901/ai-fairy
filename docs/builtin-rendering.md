# 内置形象的绘制和回退

内置形象由 [builtinAdapter](../src/appearance/builtin.ts) 在[统一显示宿主](rendering.md)内绘制。绘制函数只接收内置外观 `appearance`、五种姿态之一 `pose`、画布实际像素尺寸 `size` 和经过时间。动态实例 ID 和显示目标留在宿主，重名或使用同一外观的精灵可独立显示。

- 宿主按逻辑尺寸与当前屏幕像素比给出视口。画布边长取二者乘积并四舍五入，至少 1 像素。首帧时间为 0，正常可见时沿用 12 FPS。
- 减少动态效果时只发布首帧，姿态或像素比变化时更新一次。离屏、隐藏或卸载时宿主撤销当前帧，适配器取消计时器。恢复显示从时间 0 开始。
- 首帧与后续帧都通过同一接口提供透明命中、完整内容矩形和共享画面。无需访问角色包、网络、音轨或图形扩展。缺少 2D 上下文或绘制失败时仅终止该目标当次播放，不启动重试计时器。

## 复跑

运行 `pnpm exec vitest run src/appearance/Fairy.test.tsx src/appearance/rendererBaseline.test.tsx src/pet/groupSurface.test.tsx src/pet/gesture.test.tsx`。对照[迁移基线](rendering-baseline.md)检查三款形象的五种姿态及分身行为。测试使用模拟时钟、屏幕参数和画布。真实跨屏缩放、桌面穿透和驻留性能仍须按[实机采集说明](performance.md)验证。
