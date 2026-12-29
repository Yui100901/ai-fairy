# 2D 渲染迁移复核

本记录覆盖 [#137](https://github.com/Yui100901/ai-fairy/issues/137) 的可重复自动测试。2026-12-29 复核。硬件采集仍未完成。

## 同一组输入

迁移前取 [#140](https://github.com/Yui100901/ai-fairy/pull/140) 的测试分支 `56dfc6c5`，生产代码与 `f984b44` 相同。迁移后取 [#153](https://github.com/Yui100901/ai-fairy/pull/153) 的 `0d888c24`，已核实与合入后的 `3c04f866` 文件树相同。按[原始基线](rendering-baseline.md)分别执行以下命令。

```sh
pnpm exec vitest run --maxWorkers=2 src/appearance src/pet/gesture.test.tsx src/pet/groupSurface.test.tsx src/wardrobe src/studio
```

迁移前 11 个文件 91 项通过，迁移后 12 个文件 109 项通过。新增的测试使总数变化。比较以下同一组行为和计数，完整回归命令见[多宠回归](instance-acceptance.md)。

| 检查项 | 观测结果与复跑入口 |
| --- | --- |
| 内置画布 | 三款各五种姿态的填充和描边命令一致。正常动画 1 秒含首帧 13 帧，减动显示一帧。可见性变化后从时间 0 恢复。见 Fairy 和 rendererBaseline 测试 |
| 同包两只原件 | 两只各自首选 4，动作别名均落回待机后各自选 8。衣柜固定、缩放和隐藏不改变桌宠历史。共 11 次静图解码，逐张关闭，主动试听 1 次 |
| 静图、分片与透明视频 | PackFairy、video 测试覆盖首帧、缺片、透明度失败、超时和逐级海报回退。只缓存当前与下一片，视频上限 24 FPS。缺失素材恢复后沿用同一个目标 |
| 分身和命中 | 原始分片样例两次绘制和两次复制，恢复后再各一次。由 7 次减少到 6 次，仅取消首帧前的空白复制。验证非方形留白、alpha 23/24、热区优先、静态换源、同步和自由活动 |
| 桌面互动 | gesture、groupSurface、sharedFrames、tests/play、studio/runtime 和 voice 测试覆盖触摸、右键菜单、双击、拖动、录音互斥、语音对象和纸团。空小屋与重排见 tests/roster。仅双原件或一原件与最多两个分身参与交互。5/10 份档案只验证数据 |
| 权限与格式 | Rust 的 packs::tests 覆盖最小包、完整包、八种台词/人设/行为组合、旧版和第三方转换、移走源目录再导出重导。无新增模型字段。非法类型、路径和过期请求必须拒绝。desktop::registry、core::tests 与 packs::tests::compatibility 核对窗口注册、他宠包、草稿和音轨边界 |

## 复查隐藏与构建边界

```sh
pnpm exec vitest run src/appearance/idleAcceptance.test.tsx
node scripts/check-render-output.mjs
```

第一条命令使用同形象的两个目标，按内置、静图、分片循环三轮。每轮隐藏 5 秒，记录绘制计数与资源请求，再观察 10 秒，两者无增长。共 24 次播放器启动和释放、18 张位图，卸载后活动播放器、观察器、位图和定时器均为 0。只允许图像读取和动作解析，未请求音轨、模型推理、网络或 WebGL。监听器成对释放见 Fairy 的反复挂载用例，视频和对象 URL 释放见 video 用例。以上使用模拟时钟、画布和本地接口。

第二条命令在内存中构建生产包并检查实际输出模块。所有 JS 块排除测试模块，应用入口的静态依赖排除三维引擎和未打包的远程模块。该检查不能替代交互路径的运行时验证。适配器接入、动作、权限和回退见[显示契约](rendering.md)。

## 同版本构建对照

两次均为 0.3.0-dev.0。取自 [迁移前 CI](https://github.com/Yui100901/ai-fairy/actions/runs/52459346468) 和 [迁移后 CI](https://github.com/Yui100901/ai-fairy/actions/runs/52462620581) 的生产构建输出及安装包校验日志。PR 工作流在临时合并提交上打包，两次分别为 `570667f7`、`c3a7e155`。

| 项目 | 迁移前 | 迁移后 | 差值 |
| --- | ---: | ---: | ---: |
| Web 入口 JS，kB | 538.93 | 544.23 | +5.30 |
| Web 入口 JS gzip，kB | 179.65 | 181.80 | +2.15 |
| Windows x64 NSIS，字节 | 4,089,691 | 4,092,480 | +2,789 |
| Linux amd64 deb，字节 | 5,882,810 | 5,885,958 | +3,148 |

两次入口 JS 均有超过 500 kB 的 Vite 提示。比较 `git diff f984b44 3c04f866 -- package.json pnpm-lock.yaml src-tauri .github` 无差异。未新增依赖、模型、原生权限或远程加载步骤。安装包大小包含构建环境的影响，不能用于推算常驻内存或 GPU 负载。

## 待实机验证

- [ ] [#20](https://github.com/Yui100901/ai-fairy/issues/20) 按[性能采集方法](performance.md)用同机同版本 Windows Release 安装，预热 60 秒后采集 300 个区间。双内置待机 CPU 中位数 ≤ 2%，私有工作集中位数 ≤ 250 MiB。分别记录托盘、单宠、双宠、隐藏和外部动画，另做隐藏 5 秒后观察 10 秒无新增绘制。当前无实测值，无法判定达标或超标。
- [ ] [#124](https://github.com/Yui100901/ai-fairy/issues/124) 验证同名同包双宠的真实窗口、导入选择器、系统音轨、WebView 透明解码、换装、跨屏与不同 DPI 的原生穿透和拖动。
- [ ] [#19](https://github.com/Yui100901/ai-fairy/issues/19) 单列 Linux X11、Wayland 和兼容窗口结果。macOS 暂缓。以上平台打包成功均不等于完成设备验收。
