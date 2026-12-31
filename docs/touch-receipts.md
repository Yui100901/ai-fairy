# 跨窗触摸回执核验

小窗按实际绘制帧检查实体像素、成员和热区。小屋只接收当前原件及其修订对应的通道。头部的 `gesture` 有效期最多 3000 毫秒，身体的 `interaction` 最多 1200 毫秒。两者都是一次性的窗口输入。通过形状、成员和来源检查后，在首次接收时使用 #658 的 `localDeadline`，允许发送时钟领先最多 16 毫秒。有效截止取原截止和接收时刻加原有效时长两者中较早的值。过期、非法时长或缺少时间均拒收。其他机会与租约继续按原时钟校验。

原始消息、事件编号和 Rust 对部位冷却、候选、媒体及语音的裁决保持不变。未绘制的提案在有效截止前等待首次确认，共用已有的展示计时器。正常确认后保留台词的完整阅读时长。工作抢占、撤权和换装使旧回执失效。

## 隔离检查

在仓库根目录运行 `pnpm exec vitest run src/runtime src/studio/runtime.test.tsx src/pet/legacyTouchReplay.test.tsx src/pet/confirmedTouch.test.tsx src/work/subscription.test.tsx`。同一组偏差输入覆盖头部和身体，从鼠标按下、松开和点击，经过合成像素与热区检查、窗口通道、固定原生回复，到实际气泡提交与语音启动。另测换帧、透明洞、错误成员、重复、迟到、未绘制与 60 毫秒工作中断。运行 `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib psychology::scene::` 验证真实部位去重、32 项上限、650 毫秒边界及绘制后的结算。

## Windows 现场待验

仅用 `vite build --mode test` 的隔离构建，在两端被动监听窗口事件 `ai-fairy:touch-check`。按 `detail.serial` 关联两端，`offsetMs` 为原发送时间减小屋首次接收时间。负编号对应本地未命中或无可关联编号。只保留匿名编号、阶段结果和毫秒差，不读取或记录原始消息。

| 结果 | 含义 |
| --- | --- |
| `miss`、`sent` | 未命中或抬手时目标已变、已发出输入 |
| `invalid`、`future`、`expired` | 形状或范围无效、时钟超出容差、截止已到 |
| `duplicate`、`capacity` | 重复事件或阶段、收件箱已满 |
| `muted`、`busy` | 接收端静音或不可见、存在抢占 |
| `received`、`unselected`、`cancelled` | 已交给计划入口、无可展示计划、旧计划失效或成员不匹配 |
| `shown`、`painted` | 发出显示指令、已确认动作首帧或纯文字气泡提交 |

按 #659 在相同配置下分别用原生鼠标与仅投递给测试窗口的输入点击 12 次。记录每个匿名编号是否获选及实际绘制。已撤销监听时只会看到发送端记录。现场不要重放输入，也不要导出正式素材、原件标识或台词内容。
