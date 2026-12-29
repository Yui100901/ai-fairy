# 单宠与小屋的共享播放

场景调度在 `src/runtime/presenter.ts`。小屋通过 `usePackPresets` 和 `useLines` 先解析形象默认、作品和台词库，再把每只精灵的只读引用交给调度者。独立宿主使用 `useSingleScene`，直接传一只精灵和已验证的内嵌内容。两条路径共用 `resolveBehavior`、`sceneHistory`、`useSpeech` 与 `FloatingPet` 的显示逻辑。播放层只需要 `loadBook` 和 `readAudio`，不持有工作台管理接口。

## 宿主职责

- 通过 `RuntimeEnvironment` 提供稳定的时钟、定时器、随机源、通道和实际可见性。普通页面默认使用页面可见性。独立程序由浮窗拥有播放状态，设置面板只改偏好。关闭设置不应改变浮窗的可见性。
- 把收起、睡眠、交互占用、语音录制和勿扰转换为 `open`、`blocked`、`busy`、`muted`。实时管理状态不写入公开内容。转场、隐藏和卸载会中断本次播放并使未完成的读取失效。
- 每只原件只挂一个调度者。分身复用原件的计时、选句、声音和冷却。浮窗只上报手势，不发送台词或声音令牌。事件编号在原件内去重，最近 64 条只驻留内存。新窗口握手只重发未过期的画面。
- 手动朗读和录音优先于自动台词。场景反应过期后不会排队追播。音频权限和有效期由共享语音队列再次核对。

执行 `pnpm exec vitest run src/studio/runtime.test.tsx src/voice/speech.test.tsx src/pet` 可以重放同源五种场景、显隐、晚到读取、重复手势、同步分身、音频抢占与回收。
