# AI Fairy · AI精灵

开一个 AI，桌面就多一只小精灵。

AI Fairy（AI精灵）是一款开发中的跨平台桌宠。计划让小白跟着 Codex 出现，让星星跟着 Antigravity 出现。用户可以给每只精灵换装、与它玩耍，或通过官方运行时对话和查看额度。

**当前为 v0.0 离线原型。** 主界面可以分别摸头、打盹、模拟低额和恢复。桌面版提供两只独立小窗的召唤与收起。角色和图标由代码绘制。两款软件名只是演示绑定，程序不会读取账号、启动 CLI、调用模型或打开麦克风。跟随软件、托盘、穿透、外观导入和实际对话仍在[开发清单](docs/roadmap.md)中。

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

点击两张卡片上的“召唤到桌面”。点击精灵可摸头，按住小窗名牌可拖动，名牌右侧可收起单只。关闭主窗口将退出所有小窗。小屋里的打盹与额度演示只影响预览卡片。窗口拖动、透明度与焦点仍需各系统实测。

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
| Windows | `pnpm tauri build --ci --bundles nsis -- --locked` |
| macOS | `pnpm tauri build --ci --bundles dmg -- --locked` |
| Linux | `pnpm tauri build --ci --bundles deb -- --locked` |

[验证记录](docs/prototype.md)区分模拟测试、实际构建和需要真机复核的行为。打包不会创建 GitHub Release。

## 从这里开始

| 文档 | 读完能决定什么 |
| --- | --- |
| [产品需求](docs/product.md) | 多只如何出现、如何选中、如何提醒、何时退场 |
| [开发顺序](docs/roadmap.md) | 先做什么、各项依赖、哪些工作能并行、每个阶段如何交付 |
| [技术决策](docs/architecture.md) | Tauri 2、Rust、React 和 TypeScript 如何分工，包体怎样控制 |
| [本机 AI 接入](docs/integrations.md) | 如何复用官方运行时，如何将聊天与工作区隔离 |
| [资源与角色包](docs/resources.md) | 本地导入、动作映射、失败回退、素材仓库边界 |
| [验收手册](docs/acceptance.md) | 自动化用例、三端实测、安装包和内存测量、验收记录 |

先完成 v0.0 的窗口、包体和运行时可行性验证。v0.1 做离线双宠，v0.2 接入文字和额度，v0.3 完成语音与三端验收。v0.4 再扩展 DSH、语音点名和更多动作格式。

## 仓库边界

只提交核心逻辑、必要工程配置、测试逻辑和文本开发文档。角色图片、动作、音视频、字体、语音模型、素材包、截图和构建产物均留在仓库外。首次启动没有素材时，用程序绘制的简单占位精灵提供基础互动。正常构建不下载任何角色包。

提交前在 Git 工作区运行以下命令。当前检查脚本使用 Node.js 内置模块，无需安装项目依赖。

```sh
node scripts/check-core.mjs
```

脚本检查 Git 索引中的已跟踪及已暂存文件。未暂存的工作区改动不会参与本次检查。
