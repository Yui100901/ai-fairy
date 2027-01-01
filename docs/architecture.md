# 技术决策与安装体积

**决定采用 Tauri 2、Rust、React 19、TypeScript 严格模式、Vite 和 Canvas 2D。** 产品是长期驻留的桌面玩具。核心包不携带 Node.js、完整 Chromium、AI 客户端、语音模型或角色包。构建期可以使用 Node.js 和 pnpm。运行时如某个外部 CLI 自己依赖 Node.js，由该 CLI 的安装流程负责。

## Electron 会有多大

[Electron](https://www.electronjs.org/docs/latest/) 将 Chromium 和 Node.js 一起分发。统一内核与调用 Node SDK 很方便，但即使把角色素材全拿掉，应用仍要交付这一套运行时。以下为 2026-12-28 核对的 GitHub Release 附件，按字节除以 1,048,576 计算。

| Windows 下载样本 | 压缩下载大小 | 如何理解 |
| --- | --- | --- |
| [Electron 45.8.2](https://github.com/electron/electron/releases/tag/v45.8.2) | 151.25 MiB | Windows x64 官方运行时 ZIP，不能当作安装包下限 |
| [Desktop Pet 0.1.0](https://github.com/RJ1107/desktop-pet/releases/tag/v0.1.0) | 89.21 MiB | Electron 桌宠的 Windows Setup EXE |
| [Desktop Pet 0.5.3](https://github.com/TonyNa-code/desktop-pet/releases/tag/v0.5.3) | 146.45 MiB | 另一款 Electron 桌宠的 x64 Setup EXE |
| [CacheWraith 0.5.1](https://github.com/cachewraith/cachewraith-desktop-pet/releases/tag/v0.5.1) | 3.51 MiB | Tauri 桌宠的 x64 Setup EXE |
| [CC GUI 1.3.2](https://github.com/zhukunpenglinyutong/desktop-cc-gui/releases/tag/v1.3.2) | 18.37 MiB | Tauri 多 Agent 桌面客户端的 x64 Setup EXE |

项目功能、压缩参数、依赖和素材不同，不能通过两行相减推算框架节省量。上述数字没有测量安装后磁盘占用或常驻内存。AI Fairy 初始目标为 **Windows x64 标准安装包不超过 15 MiB**。这是一项待实测的工程预算，超标先拆解组成，再决定是否调整。

## 三端交付

[Tauri 复用系统 WebView](https://v2.tauri.app/reference/webview-versions/)。代价是三端渲染、音频和窗口行为需分别验证。锁定经过验证的 Tauri 2.x 补丁版本，Tauri 与 tauri-runtime-wry 基线均为 2.12.1 或更新的兼容版。提交 Cargo.lock、pnpm-lock.yaml 与工具链约束。

| 平台与首批环境 | 分发 | 验证重点与退路 |
| --- | --- | --- |
| Windows 11 x64，补测 Windows 10 22H2 | NSIS 当前用户安装，使用系统 WebView2 | 100% 与 150% 双屏、负坐标、登录启动、置顶不抢焦点。缺运行时时提示并使用官方引导下载 |
| macOS 13+，先验证 arm64 | 应用包与 DMG | WKWebView、屏幕空间、麦克风用途声明、登录项、签名与公证状态。[2.12.1 透明窗变更](https://v2.tauri.app/release/tauri-runtime-wry/v2.12.1/)无需默认启用旧私有 API 选项 |
| Linux x64，Ubuntu 22.04/24.04 | 优先 [deb](https://v2.tauri.app/distribute/debian/)，依赖系统 WebKitGTK 4.1 | 分测 X11 与 Wayland。自动定位或透明穿透受限时提供可拖动的双宠小窗。托盘不可用时，小窗内提供恢复和退出按钮 |

[Windows 安装选项](https://v2.tauri.app/distribute/windows-installer/)中，默认在线引导不额外嵌入运行时。离线安装器约多 127 MB，固定运行时约多 180 MB。缺失 WebView2 的设备首次安装可能需要联网。Linux [AppImage](https://v2.tauri.app/distribute/appimage/) 包含更多依赖，体积可能超过 70 MB。离线包与 AppImage 另行计量，不参与 Windows 标准包比较。

## 执行权与回执

自 [#574](https://github.com/Yui100901/ai-fairy/issues/574) 起，新功能和本次改动触及的业务路径按下表评审。一个业务事实只有一个写入方，一次行为机会只作一次选择。先按一致性、归属和生命周期划分职责，再以测量决定性能优化。 逐只动作、工作占用、监控与试抛的组合回归见[四组跨模块验收](action-integration.md)。

| 领域 | Rust 宿主及可复用计算库 | TypeScript、React 与 WebView |
| --- | --- | --- |
| 心理与行为 | 正式时钟、随机流、性格推导、评价和衰减，意图、动作与台词，去重、冷却、关系和收益。关闭心理功能时仍执行基础策略 | 编辑器草稿、校验提示、已确认的输入事实、计划显示、回执和只读诊断 |
| 物理与互动 | 权限与占用、路径、碰撞、外沿、落点、预约和中断。正式行为和试演共用算法 | 指针、局部坐标、帧时钟、命中采样、承诺的接点、插值与绘制结果 |
| 工作、监控与提醒 | 来源与账号范围、共享采样、时段、阈值、到期、派发、候补与签收。必要提醒和工作确认独立于可选表现 | 编辑规则、只读数值、提示和确认按钮。显示开关不写入送达账本 |
| 文件、模型、语音 | 校验、进程与凭据、服务调用、持久化、权限、取消和后台构建 | 交互预览、流式文字和音频播放，浏览器设备采集与 AudioWorklet 分块 |
| 渲染与试算 | 元数据预处理与缓存、同源 Rust 算法和隔离试算 | Canvas、视频、GLB/VRM、GPU、帧时钟和不影响业务结果的视觉变化 |

1. 窗口只报最小输入。宿主从调用窗口和实时注册表获得原件，校验阶段、代次、修订、授权和有效期。临时分身共用原件预算。事件 ID 对应一次决定，计划携带决策 ID，真实起播、完成、取消分别回执。过期、重放、撤权或跨原件回执不能改变状态，返回可说明的原因。命令、工作确认、提醒和物理收尾不得被随机表现吞掉。
2. 订阅集合、唤醒、缓存和取消归宿主。只推送所需增量并带上修订或票据，诊断按需分页。最后一个消费者离开即停止对应任务。不能用窗口数量放大定时器、查询或结算。WebView 本地仅保留草稿、界面偏好和只读投影，广播无法授予权限。
3. 阻塞 I/O、批量试算和大包构建进入有并发、内存、队列与取消上限的后台任务。短锁内领取票据，离锁计算或读写，提交前重新核对版本和取消状态。不得在 UI 线程或全局锁中长时间等待。不要逐帧来回传像素、模型、整份配方或日志。
4. 输入帧和浏览器资源就近处理，优先复用单次读取。涉及业务结果的浏览器试算只可用同源 Rust/WASM。没有能力就显示不可用，禁止在 TS 复刻公式。试算不得消耗正式随机流、预算或冷却。

### 自动检查与迁移边界

`pnpm check:architecture` 解析 Git 已跟踪文件的 TypeScript 语法树并对照原生命令。存量清单锁定在 c280766 的调用位置、协议字段和数量上限，两个旧动态命令入口已显式展开。心理计算存量仅供合成对照，界面不得导入。新命令需登记在 [IPC 契约](../scripts/ipc-contracts.json)，只允许一个客户端、静态命令名和明确的顶层输入键。必填字段为 `client`、`input`、`caller`、`output`、`bounds` 和 `cancel`。检查会核对新增命令的 Rust 参数与注册，并拒绝跨层私有依赖、未登记的业务存储和新增心理决策入口。

迁移已有命令时，直接在 IPC 契约中登记原名和客户端文件。该客户端调用此命令时一律按契约检查，不再使用旧签名例外。若其他文件仍有同名命令的存量调用，例如衣柜的 `export_pack`，必须继续遵守冻结的文件、参数与次数上限。保持冻结清单和校验摘要不变。

该检查只验证静态边界。嵌套载荷的类型与范围、授权、窗口归属、时钟、取消、任务清理和真实回执须有原生测试。类型声明、测试替身及纯视觉效果分别处理。评审仍须检查函数语义与间接调用。迁移例外写明原因、范围和退出条件，不扩大冻结清单。

[#575](https://github.com/Yui100901/ai-fairy/issues/575) 跟踪心理与行为迁移。#558 的配置协议与存储可沿用，配置已保存不代表运行时已经切换。额度与日历由 #533 的两个原生执行器负责派发、时钟和签收。工作订阅、互动包、媒体读取、语音和聊天的后续迁移分别记录测量结果，不能把静态操作数当作帧率。

## 组件和数据归属

| 位置 | 职责 | 约束 |
| --- | --- | --- |
| [src/appearance](../src/appearance) | 内置形象绘制、形象包渲染、视频播放与帧率采样 | 只放代码与测试。用户形象、图片、音视频和模型留在仓库外 |
| [src/wardrobe](../src/wardrobe) | 本地衣柜、导入预览、选择与删除界面 | 调用原生导入校验，不直接使用用户指定路径播放资源 |
| [src/pet](../src/pet) 与 [src/play](../src/play) | 桌面浮窗、热区、手势、右键菜单、动作和多宠互动 | 桌面浮窗仅接收本只精灵的显示数据，不独立查询厂商 |
| [src/profiles](../src/profiles) | 按精灵编辑昵称、外观、动作与关联启动 | 改形象、跟随程序或额度来源均不切换聊天账号 |
| [src/panels](../src/panels) | 小屋的聊天和额度界面、来源设置、向浮窗投递简化读数 | 每只精灵单独选择显示来源。隐藏单只的读数与全局停用来源相互独立 |
| [src/quota](../src/quota) | 查询协议、界面刷新、只读历史与读数格式 | 按来源共用监视器，无效读数不可当作 0% |
| [src/adapters/quota.ts](../src/adapters/quota.ts) | 封装桌面额度命令和通知 | 所有来源使用同一个查询入口，不向界面提供自定义命令 |
| [src-tauri/src/adapters/quota](../src-tauri/src/adapters/quota) | 原生额度适配器、并发控制、快照协议及独立套餐查询 | 只允许主窗口访问。套餐查询不赋予聊天能力 |
| [src-tauri/src/adapters/runtimes](../src-tauri/src/adapters/runtimes) | Codex、Antigravity、DeepSeek Harness 各自的运行时协议 | 复用官方运行时及已有权限。只允许固定操作 |
| [src-tauri/src/adapters](../src-tauri/src/adapters) | 安装识别、程序选择、能力检测、桥接和子进程管理 | 不接受前端提交的任意可执行文件、参数或服务端点 |
| [integrations/deepseek-harness/balance-plugin](../integrations/deepseek-harness/balance-plugin) | 供用户选装到 DSH 的 Cordis 插件，在 DSH 进程内调用账户余额服务 | 单独安装授权。只需复制入口文件，既有安装无需调整 |
| [src-tauri/src/core](../src-tauri/src/core) 与 [session.rs](../src-tauri/src/session.rs) | 精灵档案、同版恢复、会话归属与任务取消 | 配置校验与会话权限分开处理 |
| [src-tauri/src/desktop](../src-tauri/src/desktop) 与 [follow](../src-tauri/src/follow) | 窗口、托盘、登录启动、应用识别和跟随策略 | 只匹配选定的桌面程序，查额子进程不触发跟随 |
| [packs](../src-tauri/src/packs) | [各格式导入器](../src-tauri/src/packs/importers) → PackSpec → 统一处理及安装 → [动作计划和媒体读取](pack-format.md) | 旧版副本只读适配，浮窗只能读取绑定形象的画面 |
| [voice](../src-tauri/src/voice) | 麦克风与可选离线语音 | 用户数据存放于本机 |

新接入额度来源时，先确定官方提供的是订阅窗口、余额还是会话用量。前两种进入[统一额度适配器](integrations.md#统一额度适配器)，会话用量不能充当剩余配额。跨模块行为在 [tests](../tests) 回归，协议与渲染用例就近存放。

**身份和资源。** [实例集合](../src-tauri/src/core/roster.rs)允许为空，顺序只控制展示。新 ID 为本机随机生成的 128 位值，名单修订用于创建、复制、排序、启停、删除，单只修订防止把旧设置覆盖到新状态。档案上限为序列化后的 16 MiB。内置外观、已安装包、作品、跟随软件、官方运行时和模型服务分别寻址。只有导入转换处理旧格式，预览、安装、运行及导出使用[主清单](pack-format.md)及验证后的模块。

**删除与恢复。** 提交前校验档案、核对原字节并暂存文件。私库在同一 SQLite 事务内清除所属事实和身份行，并记录已删除 ID。私库失败则保留档案。若档案发布中断，启动及恢复同版备份时先排除已删除 ID 再启用窗口。私库无法确认删除记录时档案不可用。聊天、授权、代次和私人空间归原件所有，独立复制只复制可复用的表现设置。

**窗口策略。** [动态桌面窗口](dynamic-desktop.md)按实例注册，只有窗口所属精灵可读取自己的浮窗投影。 首版每只精灵用贴合角色边界的透明小窗，聊天和设置按需创建。首批测试两只同屏，不硬编码只能有两只。以逻辑像素保存工作区内相对坐标，恢复时根据当前显示器缩放和可见区域重新限位。透明像素的命中测试与整窗穿透分开做。录音、拖动和选择菜单期间不进入穿透。若双窗内存不达标，先评估每屏共用画布，再决定是否调整。

**同组副本。** 一个稳定的 `petId` 对应一个窗口。原件为编号 0，副本只有组内序号和大小。[运行期组配置](../src-tauri/src/core/groups.rs)随快照传给小屋，浮窗只读取自己的组。持久化层仅写原件，批量大小调整一次提交。窗口按工作区重新排布，命中区域取所有成员的不透明像素并集。组内相同动作复用播放器和画面，自由模式按成员记录下次活动时间。收回会销毁窗口及定时器，保留进程内的组配置。

**状态分层。** 生命周期负责显示、隐藏、退出宽限和销毁。交互层负责拖动、录音、思考、朗读、玩耍和待机。提醒是单独一层。低额度不能打断录音，摸头不能取消正在生成的消息。所有异步事件带 `petId` 及绑定代次，旧代次的回调直接丢弃。

**持久化。** 用带 `schemaVersion` 的本机 JSON 保存精灵设置，额度显示偏好、限时 Codex 历史、日历和去重账本由原生宿主保存在本机。写临时文件并原子替换，备份上一份可用配置。只读写当前 v7 目录，启动时验证格式和唯一 ID，损坏时提供同版备份恢复，旧目录保持不动。会话正文、录音、访问令牌不写入应用日志或配置。卸载时区分应用缓存和用户导入的原件。

## 工程约定

前端采用 pnpm、TypeScript、Vitest 和 Testing Library。Rust 使用 Tokio 管理异步任务，Serde 校验协议与配置，使用 cargo test、rustfmt 和 Clippy。桌宠只调用按职责划分的 [Tauri capabilities](https://v2.tauri.app/security/capabilities/)，不对页面开放任意外部命令和任意文件路径。

开发、构建和测试命令见 [README](../README.md)。窗口协调由 Rust 处理，前端的模拟额度和动作只存在于预览卡片中。原生窗口验收独立于前端单元测试。提交记录应附任务编号、验证环境、通过项、失败项与未测项。详细门槛见[验收手册](acceptance.md)。

## 形象显示边界

见[统一显示契约](rendering.md)，包括动作、显示权限、资源所有权与失效回退。

### 日历旧版导入例外

#533 的 `src/calendar/migration.ts` 只读旧版日历，在原生宿主明确确认完整导入并持久化、原文仍匹配后才删除该键。无权限、文件已有、导入失败或内容已变化时保留旧副本。CI 冻结此适配器摘要，不允许另建浏览器账本。停止支持 v1 导入时一并删除此文件、摘要例外与迁移参数。
