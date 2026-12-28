# AI Fairy · AI精灵

开一个 AI，桌面就多一只小精灵。

AI Fairy（AI精灵）是一款开发中的跨平台桌宠。小白可以跟着 Codex 出现，星星可以跟着 Antigravity 出现。用户可以给每只精灵换装、与它玩耍，或通过官方运行时对话和查看额度。

**当前为桌面预览版。** 可以召唤、移动、找回两只精灵，为每只设置昵称、形象、大小与软件偏好。精灵身份独立于外观，两只可以用同一形象。内置角色与图标通过代码绘制，桌面版支持本地导入形象。在开发版的“官方额度”中可分别启用 Codex 和 Antigravity 查询，卡片与详情共用真实结果。只有网页预览使用模拟值。已发布的 v0.2.0 卡片仍为模拟值。

桌面端的“本机 AI 检测”按软件分别启用。Windows 优先查找 [Codex 桌面版附带的运行时](docs/windows-codex.md)。找到兼容程序且它能识别本机 ChatGPT 登录时，无需额外安装 CLI 或重复登录。也会尝试识别 [Antigravity IDE 配套程序和 DeepSeek Harness 桌面入口](docs/provider-discovery.md)。先检查版本与来源，再由用户选择是否查询当前登录与额度能力。第二步可能联网，不会发送对话。未验证隔离能力时保持聊天关闭。见[运行时验证矩阵](docs/runtime-matrix.md)。

开发分支已增加[离线中文转写和本地朗读](docs/voice.md)，识别引擎和模型需手动下载。以下扩展可以分别使用，已发布的 [v0.2.0 预览版](https://github.com/Yui100901/ai-fairy/releases/tag/v0.2.0) 不包含这些新功能。

- 在小屋展开[第三只精灵 · DSH](docs/dsh.md)，开启后可召唤小鲸。DeepSeek 钱包插件需单独安装和启用，按币种展示，不折算百分比。聊天只开放本地演示。
- 在聊天面板启用[语音点名](docs/voice-address.md)，先说名字，确认头像和草稿后再发送。没有明确对象时先选头像。单宠按住说话的发送目标保持不变。
- 从衣柜导入[dsh-pet 动作包](docs/video-packs.md)。透明 WebM 需当前 WebView 能正确解码，失败自动退回静态图或内置精灵。
- 在小屋启用[工作状态联动](docs/work-status.md)并选择模拟事件或手动配置本地状态桥。默认不接收任何工作事件，不代为批准或回复。

## 运行原型

前端使用 Node.js 24 和 pnpm 11.25.0。浏览器预览不要求 Rust 或桌面环境。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开 [localhost:1420](http://localhost:1420) 试试让星星打盹，再让小白演示低额。浏览器只能预览小屋。桌面版请先准备 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/) 和 rustup，在项目根目录运行下列命令。命令会自行启动前端，若已单独启用开发服务器，请先停止它。

```sh
pnpm tauri dev
```

首次打开可为两只精灵分别选择跟随、常驻或手动召唤，也可以直接跳过。登录启动默认不开启。开发版的小屋顶部可跳转到精灵、对话、提醒和通用设置。在“通用”中可以查看窗口定位和托盘支持情况。

- 小屋里两只精灵空闲时点“传纸团”，看它们接住再传回。可以中途取消，接收方打盹或被收起也会结束本轮。支持同源窗口通信的桌面环境会同步显示接球反应，飞行轨迹留在小屋内。
- 点击卡片上的“召唤到桌面”。点精灵头部、右键打开玩耍菜单，或用名牌上的“•••”点播抛球、吃零食和打盹。双击身体打开聊天面板。可切换精灵、体验离线演示、重新检测或打开原应用。当前没有通过工具隔离验收的 CLI 版本，真实发送保持关闭。
- 按住角色拖动至少 6 个逻辑像素或直接拖动名牌可移动。关闭名牌只收起对应精灵，主窗口可找回已经出场的精灵。Windows 和 macOS 增加托盘入口。Wayland 采用有边框的兼容窗，Linux 无托盘时通过主窗口管理。关闭主窗口退出应用。

桌面版在系统应用配置目录保存设置和最近一次有效备份。损坏时先选择恢复备份或默认设置，保留原文件。遇到更高版本配置时暂停写入。网页预览仅在当前页面内保存修改。

## 跟随与换装

- 在单只精灵的设置里选择手动召唤、常驻或跟随软件。初始为手动模式，登录启动单独开启。启用跟随后每 5 秒检查选择的应用，最后一个实例退出后等待 15 秒再收起。手动收起会保持到下次真正启动该软件或主动召唤。关闭 AI精灵后跟随停止。
- 默认按常见安装目录和文件名识别。开发版可在跟随设置中为 Codex 或 Antigravity 选择非标准位置的桌面主程序，单独保存路径指纹，仅用于匹配，不启动所选文件。托盘支持单独收起精灵，并与小屋同步本次勿扰。软件出场与 CLI 登录各自独立。Windows 增加全屏临时收起，小屋的诊断面板只显示已启用跟随的运行状态。
- 从“设置 → 本地形象”选择 PNG / WebP、CrossPet 或 AboutMe 单角色目录。先预览再导入副本，保存设置后更换外观。开发版遇到同名形象时可以保留两份，或为当前精灵选用新版。当前和上次形象均受保护，连续保存两款不同的内置形象即可解除这只精灵的外部绑定。空间不足时按上次选用或导入时间列出可清理副本，逐份确认后才移除，原件保留。
- AboutMe 按精灵图帧率播放，已在此前版本导入的静态副本需要重新导入才能播放连续帧。单图和 CrossPet 按姿态切换静帧。流程和容量限制见[角色包导入说明](docs/resources.md)。浏览器预览不具备本机进程、文件或自启动权限。

## 检查与构建

```sh
pnpm check
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets
```

`pnpm check` 检查 Git 索引、运行 Vitest、检查 TypeScript 类型并构建前端。Rust 工具链由 `rust-toolchain.toml` 约束。选择对应平台的一条打包命令，产物默认位于 `src-tauri/target/release/bundle`，不要加入版本控制。

| 系统 | 本地构建 |
| --- | --- |
| Windows | `pnpm run package:nsis` |
| macOS | `pnpm run package:dmg` |
| Linux | `pnpm run package:deb` |

[验证记录](docs/prototype.md)区分模拟测试、实际构建和需要真机复核的行为。推送 main 和提交 PR 时检查 Web、Linux 和 Windows。macOS 暂缓自动构建，可在 GitHub Actions 的 Desktop checks 手动运行。

## 发布节奏

每个次版本只发一次，例如 `v0.2.0`、`v0.3.0`。开发批次分别提交 PR、回归和合并，不逐批打标签。阶段收尾时统一更新 package.json、Tauri 配置、Cargo.toml 和 Cargo.lock 的版本，并新增对应的 `.github/releases/vX.Y.0.md`。仅 main 的新增说明会触发发布，已有同次版本标签、开发版、补丁版、编辑旧说明或手动运行均不会触发。Windows 和 Linux 安装包均构建通过后，发布两个安装包和 SHA256SUMS。

## 从这里开始

| 文档 | 读完能决定什么 |
| --- | --- |
| [产品需求](docs/product.md) | 多只如何出现、如何选中、如何提醒、何时退场 |
| [开发顺序](docs/roadmap.md) | 先做什么、各项依赖、哪些工作能并行、每个阶段如何交付 |
| [技术决策](docs/architecture.md) | Tauri 2、Rust、React 和 TypeScript 如何分工，包体怎样控制 |
| [本机 AI 接入](docs/integrations.md) | 如何复用官方运行时，如何将聊天与工作区隔离 |
| [双运行时联调](docs/dual-runtime-checks.md) | 真实 CLI、模拟账号和故障恢复的验证范围及复现命令 |
| [平台兼容性](docs/desktop-compatibility.md) | 透明窗、兼容模式、找回入口与平台实测范围 |
| [资源与角色包](docs/resources.md) | 本地导入、动作映射、失败回退、素材仓库边界 |
| [验收手册](docs/acceptance.md) | 自动化用例、三端实测、安装包和内存测量、验收记录 |

[性能复测手册](docs/performance.md)提供安装包检查、三端记录方法和 Windows 采样脚本。v0.3 的语音与桌面实测尚未完成。路线图中 v0.4 的可选扩展独立验收，开发合入不代表对应次版本已经发布。

## 仓库边界

只提交核心逻辑、必要工程配置、测试逻辑和文本开发文档。角色图片、动作、音视频、字体、语音模型、素材包、截图和构建产物均留在仓库外。首次启动没有素材时，用程序绘制的简单占位精灵提供基础互动。正常构建不下载任何角色包。

提交前在 Git 工作区运行以下命令。当前检查脚本使用 Node.js 内置模块，无需安装项目依赖。

```sh
node scripts/check-core.mjs
```

脚本检查 Git 索引中的已跟踪及已暂存文件。未暂存的工作区改动不会参与本次检查。
