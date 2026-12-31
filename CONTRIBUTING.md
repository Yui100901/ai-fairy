# 贡献指南

先在对应工单记录当前基线、会改动的功能和已经在审的依赖。实现方向改变、出现阻塞、提交 PR 和验证完成时更新同一工单，说明剩余限制。不要把未经验证的功能标记为已交付。

## 变更边界

遵守[架构约定](docs/architecture.md#执行权与回执)。先说明谁可以写入这项业务事实，再设计界面与 IPC。每个事件只由原生宿主决定一次。浏览器和浮窗提交输入、显示计划、报告实际结果。界面演示用合成数据，正式试算复用 Rust，缺少能力时说明原因。

- 给新命令选择唯一的类型化客户端。同步登记 [IPC 契约](scripts/ipc-contracts.json) 的调用模块、字段、调用方、返回投影、上限和取消方式。对照原生注册、窗口检查和自动化测试复核。
- [历史例外](scripts/architecture-legacy.json) 只记录迁移起点，禁止用重新生成清单的方式放过新增调用。要变更旧协议，请为新签名登记契约。架构例外需在工单中明确原因、影响范围、负责人和撤销条件。
- 输入、账号、私人记录、运行日志、真实素材和生成的二进制文件不得提交。复现只用一到三只合成原件、可控时钟、显式随机源、临时目录和服务替身。
- 性能改动附上[同口径复测](docs/performance.md#变更前后对照)。明确哪些数字来自代码路径计数，哪些来自运行时测量。

## 提交前

在仓库根目录用 Node.js 24、pnpm 11 和仓库固定的 Rust 工具链执行。桌面依赖和平台说明见 [README](README.md#检查与构建)。

```sh
pnpm install --frozen-lockfile
pnpm check
node --test scripts/installer-tests.mjs scripts/performance-tests.mjs integrations/deepseek-harness/balance-plugin/tests.mjs
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets
```

将新文件显式加入 Git 后再检查。可用 `pnpm check:architecture` 仅复查依赖和协议。按 [PR 模板](.github/pull_request_template.md) 记录实际验证及未测项。Windows 和 Linux 的构建、独立版与安装包检查需在合入前通过。涉及其他平台的改动另列实机验证。
