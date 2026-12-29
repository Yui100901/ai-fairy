# 多宠回归与桌面验收

适用于 [#108](https://github.com/Yui100901/ai-fairy/issues/108) 的角色包 v2 和实例档案 v7。测试用自己的临时目录、合成图和虚构资料。自动化只并用两只原件或一个原件加一两个分身。五只及十只的档案测试不打开浮窗。

## 干净检出后的命令

使用 [README](../README.md) 中的 Node.js、pnpm、Rust 和本平台 Tauri 依赖。测试不要求云端密钥或真实声卡。在仓库根目录执行

```sh
pnpm install --frozen-lockfile
pnpm check
node --test scripts/installer-tests.mjs scripts/performance-tests.mjs integrations/deepseek-harness/balance-plugin/tests.mjs
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets
```

| 排查方向 | 缩小范围的方法 | 断言 |
| --- | --- | --- |
| 转换与导出 | Rust 测试过滤 `packs::tests` | 真实临时目录、三种可选模块的八种组合、各导入入口、声明错误、源文件移除与重导 |
| 身份和故障 | `core::roster::tests`、`private_memory::tests` | 空列表与 1、3、5、10 档案，过期修订、文件并发、密钥保管锁定、事务回滚、同版恢复后排除已删除 ID |
| 同名与模型 | `same_pack_same_name_independent_settings_private_context_and_loopback_requests`、`adapters::chat::tests` | 安装单图、同一作品新建第四和第五只、各自行为和分身、两只使用同一回环端口、换模型与删除后核对 HTTP 请求体，另测流中断、晚到数据与重试 |
| 公开和私有资料 | `pnpm exec vitest run src/studio src/panels/chat/memory` | 勾选前不写入、切换目标撤销预览、修复候选、公开模板与私人人设分开、虚拟时钟与本地语音替身 |
| 召唤与互动 | `pnpm exec vitest run tests/roster.test.tsx src/voice src/pet`，Rust 过滤 `desktop::` | 名单操作、同名歧义、取消、分身归属、窗口注册与清理逻辑 |

单条 Rust 测试可运行 `cargo test --manifest-path src-tauri/Cargo.toml --locked --bin ai-fairy -- core::roster::tests`。若失败，先核对提交、平台、工具链和首个失败断言。不要上传真实配置、凭据、对话或私库。性能与进程回收单独按[性能记录](performance.md)实测。

## 桌面复核清单

三维与混合角色包使用[同版样例、双宠检查方法及设备记录表](model-acceptance.md)。按样例编号关联重启前后的取景、动画与显示偏好。原生安装测试和软件渲染结果与真机验收分列。

以下需要可交互的桌面环境，初始均为未测。使用与 PR 对应的同一提交，记录版本、操作系统与架构、设备、WebView、输入格式、测试模型或替身、步骤、观察结果。选择器、系统托盘和真实音频需提供脱敏证据。

- [ ] 按[作者指南](pack-format.md)手写单图最小包。分别执行 `node scripts/generate-test-pack.mjs --minimal` 和 `node scripts/generate-test-pack.mjs --minimal --lines --persona --behavior`，以输出目录做对照。通过原生文件和目录选择器导入各一次，另在[兼容导入入口](resources.md)转换一次旧格式。核对动作、台词、音频、人设及行为。
- [ ] 按[用户指南](instances.md)从空小屋创建五份永久档案。只召唤第四、第五只，给两只用同一包和昵称。核对托盘、重名点名消歧、位置恢复和独立收回。先收起其中一只，再给另一只加一个临时分身，核对同组共享会话。撤销分身后观察进程、窗口、空闲 CPU 和内存是否回落。
- [ ] 两只各自配置回环模型。给甲勾选模板称呼并确认一条虚构事实，乙另设。核对发送预览和替身收到的正文，换模型后重新授权。仅换装不影响已确认的事实。重启后短期聊天为空，已保存的资料分别保留。停用再启用，永久删除甲再同名新建，确认新身份无继承且乙正常。
- [ ] 从[工作台](studio.md)导出，检查分享清单与文件树。移走作者目录，在另一干净账户重导。仅公开模板与选定资源可见。记录选择器实际行为、文件路径类型、失败分支和窗口回收异常。

| 环境 | 证据和未测范围 |
| --- | --- |
| 本地及 GitHub Web、Windows NSIS、Linux deb | 具体提交、结果和运行链接见 [#123](https://github.com/Yui100901/ai-fairy/issues/123)。打包成功仅证明产物可构建 |
| Windows / Linux 真实桌面与本地替身 | 待 [#124](https://github.com/Yui100901/ai-fairy/issues/124) 留存选择器、托盘、跨屏与性能记录 |
| 真实本机模型、授权云端 | 待 [#101](https://github.com/Yui100901/ai-fairy/issues/101)，沿用[运行时矩阵](runtime-matrix.md)的独立记录，不发送未授权请求 |
| macOS | CI 暂缓，实机未测。平台与安装总体验收另见 [#20](https://github.com/Yui100901/ai-fairy/issues/20) |

2D 渲染迁移的[同组输入对照与未测项](rendering-2d-acceptance.md)单独记录，避免混用模拟计数和真机结果。
