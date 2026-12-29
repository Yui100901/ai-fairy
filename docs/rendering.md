# 形象显示契约

一个实例可以同时有多个互不影响的显示目标。一个目标对应一个 `RenderSurface`，持有一份 `createRenderer` 控制器。实例 ID、目标、用途、包 ID、资源修订任一变化都切断旧历史。改名或排序不改变身份。内置外观只允许 codex、antigravity、dsh，包内资产是经原生播放计划授权的数字编号。

## 输入与能力

| 输入 | 含义和权限 |
| --- | --- |
| action | idle、happy、tired、sleep、listening、thinking、talking、touched、moving、dragging、playing、low、empty、done、restored。未知动作使用当前姿态。包的别名和实际命中动作由 Rust 解析 |
| pose | idle、happy、tired、sleep、listening。由互动层传入内置绘图使用的姿态，保留外部动作和内置姿态的差别 |
| preview | 小屋、名册、设置、引导、工作台、聊天只接收画面，不申请音轨 |
| wardrobe | 主窗口可传已获批的计划及固定候选。只有显式试听且适配器支持 audition 才启用音轨 |
| desktop / group | 需要 hit。分身组另需 share。仅使用本窗口获准的视觉资源，无音轨。权限仍由原生 IPC 按窗口身份检查 |
| motion | 可选。无此能力或系统减动时使用静帧。音轨、动画缺失不阻断基础动作 |

注册表由应用代码构造，只选择 pack 或 builtin。不能从包提供模块、脚本、路径或网络入口。适配器接收精简的视觉字段，无档案、对话、令牌、行为执行或模型调用接口。候选历史按实际解析动作维护，动作切换清除当前选择，尺寸、减动、隐藏及试听切换保留选择。

## 生命周期和回退

| 操作或状态 | 处理与责任 |
| --- | --- |
| 挂载、update | DOM 层订阅窗口与元素可见性、缩放、跨屏像素比和减动。尺寸为逻辑像素。任一必要输入变化时停止上一代，启动新的播放器 |
| 未就绪 | 宿主撤下旧帧及命中数据。适配器调用 publish，宿主先核对代次再执行绘制。第一次产生 ready，每帧产生 frame，首帧和强制刷新立即通知命中层 |
| 一帧 | rect 相对于整个目标归一化，热区相对于内容矩形归一化。alphaAt 和可选批量 RGBA 遮罩使用整个目标；copyTo 只向调用方提供的目标复制当前画面。帧引用仅在有效期内使用 |
| 异步完成 | 每次 await 后由适配器检查 current 或 signal。过期结果仅释放，不再读新资源。宿主再次过滤旧绘制、音轨就绪、提示与失败回调 |
| 可恢复失败 | notice 报告局部失败。音轨失败保持画面，媒体可依次尝试经批准的专属海报、包海报、非视频待机图，分片可回首帧 |
| 缺少必需能力、启动失败或资源失效 | fail 终止本代。包最多转入内置一次。内置也失败则 terminal，等待外部有效输入变化，不递归重试 |
| 隐藏、pause、替换与 dispose | 宿主先中止代次，再调用播放器 dispose。播放器同步交还停止入口，负责时钟、解码器、位图、音轨和对象 URL。仅在重新可见且已 resume 时重建。最终销毁幂等，DOM 层卸载全部订阅 |

接口回归可运行 `pnpm exec vitest run src/appearance/renderer.test.ts`。测试使用不提供图形上下文的本地替身。

## 入口迁移与复跑

[迁移前基线](rendering-baseline.md)固定在 f984b44。新入口位于 `src/appearance/Fairy.tsx`，由同一个注册表和 `RenderSurface` 显示。浏览器演示只画内置形象。下表各路径以 `src/` 为起点，`tests/` 以仓库根目录为起点。

| 入口 | 原路径 | 现在的路径 | 对照测试 |
| --- | --- | --- | --- |
| 小屋 | App → PackFairy | App → Fairy，按实例和 home 目标显示，保留原有动作优先级 | tests/preview.test.tsx、tests/play.test.tsx |
| 首启 | play/Welcome → 旧 Fairy | Welcome → Fairy，welcome 目标只展示内置待机 | tests/play.test.tsx |
| 名册 | profiles/Roster → PackFairy | Roster → Fairy，roster 目标承载新建或复制草稿 | tests/roster.test.tsx |
| 设置 | profiles/Editor → 旧 Fairy | Editor → Fairy，各内置选项为独立目标 | tests/profiles.test.tsx |
| 聊天头像 | panels/chat/ChatPanel → PackFairy | ChatPanel → Fairy，chat 目标跟随实例 | panels/chat/ChatPanel.test.tsx、tests/dual-runtime.test.tsx |
| 工作台 | studio/Workbench → PackFairy | Workbench → Fairy，按作品 ID 隔离预览 | studio/Workbench.test.tsx、appearance/rendererBaseline.test.tsx |
| 衣柜 | wardrobe/Preview → PackFrame | Preview → WardrobeFrame，固定候选、主动试听，叠加当前帧的热区 | wardrobe/Wardrobe.test.tsx、appearance/video.test.tsx |
| 浮窗 | pet/FloatingPet → groupFrames → PackFairy | groupFrames → Fairy，desktop 目标按原件 ID 和播放槽隔离 | pet/gesture.test.tsx、pet/groupSurface.test.tsx |
| 临时副本 | groupFrames → 直接读取来源画布 | 同一播放槽切换为 group，副本只复制已发布的帧 | pet/sharedFrames.test.tsx、appearance/rendererBaseline.test.tsx |

原生导入为每次暂存生成新包编号。包编号变化、实例或目标切换、绑定代次变化都会撤销旧播放。普通改名、排序和缩放不需要重选媒体。桌面档案 revision 还包含位置以外的普通设置，因此只用于重置过期互动和消息，不以它重建播放器。桌面在原件与分身间切换时，具备共享能力的同一播放槽可以沿用当前候选。原件停用、删除或窗口不再获准读取档案时，撤下画面并清除穿透图。窗口仍在但读取失败时，仅显示重试和收起入口，不保留上一只精灵的画面。

`desktop::pet_id` 按原生注册记录、窗口 URL 和存活状态核对身份。`packs::access` 对解析、静图、分片和媒体读取逐次检查 `Profiles::window_uses_pack`，以启用中的当前绑定为准。未安装的预览和动作音轨由原生播放层限定为主窗口。显示层不会从 URL 指定其他实例或传入本机文件路径。不更改命令、权限、依赖或 v2 包格式。

使用 `pnpm check` 和 `cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets` 复跑。跨入口用例在同一模拟环境中打开两个同包目标、工作台和衣柜，验证关闭工作台不提交、不召唤，衣柜只在主动试听时读取音轨。另用失效的窗口读取和迟到位图验证撤销。语音归属、聊天取消和行为冷却分别沿用 voice、panels/chat 和 studio 的调度测试。

首帧前不再复制空画布，参见[桌面命中和共享帧](group-rendering.md)。真实系统的跨屏移动、穿透、透明视频和音轨、长时驻留采样仍按[桌面验收清单](instance-acceptance.md)和[性能采集方法](performance.md)复核。

## 三维适配器边界

见[逐宠显示设置](model-display.md)与[双宠遮罩、兼容性和包体对照](model-acceptance.md)。浏览器可以核对帧与事件归属，系统穿透仍需独立的桌面测试。

[形象文件](model-format.md)的路径只在原生导入阶段使用。播放计划沿用 `resolve_pack_action`，`candidates` 仅代表独立 2D 候选。模型可用时另附 `model`，内含资源编号、类型、作者取景、片段序号映射、动画名称与时长（秒）、表情及署名信息。调用 `read_pack_model` 时只传 `packId` 和 `assetId`。主窗可读核准的临时预览，浮窗只读本实例已绑定的安装包。模型数据不得指定执行模块。

`RenderSurface` 按目标创建宿主。`createRenderer` 按包过滤 `modelSettings`，动作、可见性和代次仍由宿主管理。包适配器按 `displayOrder` 决定是否需要动态加载，首帧只能在当前代发布。三维引擎持有独立的 WebGL 2 画布，输出复用现有透明帧、内容矩形、命中和共享复制契约。原件各自持有姿态与时钟，同状态分身只复制帧。缺少可选的动画或表情能力时保留模型。隐藏、失去上下文和销毁时停止时钟，废弃迟到帧，释放图形资源和监听器。

[GLB 实时绘制](glb-rendering.md)说明离线几何与动作播放。[VRM 人形显示](vrm-rendering.md)说明人形姿态、表情、视线、MToon 和可选物理的兼容边界与软件 WebGL 复跑结果。

## 双宠动作与同步轨道

[双宠小剧场](duet-stage.md)复用小屋的受控二维候选和分片播放器。语义动作在打包时固定为白名单，三维与普通行为继续使用标准姿态。小剧场把两条分片轨道挂在同一个时钟上，分别将入场、关键、收尾帧映射到 0%、50% 和 100%。在双方解码就绪后共同发布，不重放迟到的旧帧。浮窗和临时分身不能传入固定候选或同步轨道。
