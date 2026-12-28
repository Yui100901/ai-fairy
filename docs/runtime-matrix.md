# F03 · 官方运行时能力记录

[工单 #3](https://github.com/Yui100901/ai-fairy/issues/3) · [接入约定](integrations.md) · [验收 A03](acceptance.md)

## 怎么检测

打开桌面版主窗口的“本机 AI 检测”。桌面程序是否运行、命令行程序是否存在、协议能否握手、登录、查额和对话分别展示。只有将精灵设为跟随对应软件才会检查桌面进程，未启用或暂时无法判断时显示“未检测”。浏览器预览没有本机权限，隐藏此入口。

1. 点击某一行的“检测版本”。只在系统 PATH 的绝对目录里寻找对应 CLI 并执行 `--version`。Windows 目前只接受原生 exe，只有 cmd 或 PowerShell 启动脚本的环境可能显示未找到。安装桌面程序不代表 CLI 一定在 PATH 上。
2. 用户再次点击“检测登录与额度”才启动官方程序进行协议探测。此步可能通过官方 CLI 联网。先复核版本和 `--help` 中的子命令，避免旧版 CLI 把未知参数当作提示词。仅展示可用性，不能用来判断真实剩余次数。
3. 登录失效时在官方程序登录，再重新检测。CLI 登录与桌面登录不保证相同。检测结果仅保存在当前界面，重测丢弃旧值。官方应用自身的数据处理仍依其设置。
4. 对话保持关闭。检测不创建工作线程、会话或模型请求，不处理工具请求。显示协议可用只表示握手格式已确认。

## 2026-12-28 真实环境

| OS 和架构 | CLI | 桌面进程 | 登录类型 | 协议 | 查额 | 主会话工具隔离 | 正式对话 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Debian 13 x86_64 | Codex 0.172.0-alpha.2，版本通过 | 未测 | 未测 | 未测 | 未测 | 未测 | 禁用 |
| Debian 13 x86_64 | agy 在 PATH 未找到 | 未测 | 未测 | 阻塞 | 阻塞 | 未测 | 禁用 |
| Windows x64 | Codex / agy 未测 | 未测 | 未测 | 未测 | 未测 | 未测 | 禁用 |
| macOS arm64 | Codex / agy 暂缓 | 未测 | 未测 | 未测 | 未测 | 未测 | 禁用 |

本轮仅在开发容器执行 `codex --version`、查看其帮助中的子命令及检查 agy 是否存在。未读取任何真实账号或会话。未安装与版本命令在原生主窗口中的交互仍待有图形会话的环境复核。

## 协议与模拟验收

| 运行时 | 用户选择元数据检测后的动作 | 合成测试的判定 |
| --- | --- | --- |
| [Codex App Server](https://learn.chatgpt.com/docs/app-server) | stdio 初始化，发送 initialized 通知和 account/read，不强制刷新。只有 ChatGPT 登录类型才继续 account/rateLimits/read | 未登录与 API Key 均不查订阅额度。多项视图或单项视图中至少一个窗口具有有效 usedPercent 才标记可用 |
| [Antigravity ACP](https://antigravity.google/docs/ide/extensions/acp/) | 只协商 [ACP 初始化](https://agentclientprotocol.com/protocol/initialization)，不提供终端和文件操作能力 | 协议版本须为 1，必须返回能力对象。客户端不提供工具不能证明代理内部无工具 |
| [Antigravity usage](https://antigravity.google/docs/cli/commands/usage/) | 使用 `agy usage --json`，独立于 ACP 成功与否 | 暂按[公开样例](https://ai.win10.support/antigravity-desktop-2-37-0-cli-1-5-22-updates/)识别分组和额度窗。比例和次数均有合成样本，未知格式返回未识别，待真实版本核实 |

在仓库根运行 `pnpm exec vitest run src/diagnostics` 和 `cargo test --manifest-path src-tauri/Cargo.toml --locked adapters::`。前端替身分别演示仅聊天、仅额度、两者均不可用。生产程序没有开放聊天的入口。Rust 合成回放校验协议顺序、请求编号、无用户资料透传、异常回复和拒绝入站请求。每个运行时只允许一个检测在途，总超时 10 秒，单个子进程标准输出最多读取 256 KiB。探测进程从临时空目录启动，标准错误丢弃，无法识别的失败原因统一报错。

## 何时可以开放聊天

目前已验证可用的聊天版本清单为空。每次增加系统、CLI 版本、登录方式或代理配置，需分别记录真实握手和查额状态。在官方运行时能明确禁用文件、命令、电脑操作、外部 MCP、未选择的搜索和自动授权后，再由获准的测试账号在专用环境执行 A11，记录两轮短问答、中断和零工具调用的结果。不能确认隔离时维持关闭，不发送真实问题。验收材料不包含令牌、原始返回、用户路径或对话内容。
