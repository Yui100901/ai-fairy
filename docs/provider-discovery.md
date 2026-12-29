# Antigravity 和 DSH 的本机运行时

AI Fairy 只调用本机产品提供的命令。请使用可信的安装目录和配置。路径、文件布局和可执行文件头只能用于辨认入口，无法证明发行者身份。内置诊断只返回来源类别、版本和能力状态。AI Fairy 不复制登录资料、不读取桌面客户端会话、不直接请求供应商内部接口。查询额度或余额不会发起模型回合。

## Antigravity

优先尝试 IDE 配套程序，Windows 使用 `%USERPROFILE%\.gemini\bin\agy.exe`，Linux 和 macOS 使用 `~/.gemini/bin/agy`。参考 [Google 部署说明](https://docs.cloud.google.com/docs/security/compliance/deploy-antigravity-us-public-sector)和[开发者论坛的安装记录](https://discuss.ai.google.dev/t/bug-docs-ide-extension-fails-to-recognize-project-agents-skills-until-first-chat-with-active-document-plus-undocumented-disable-model-invocation/213213)。这里只检查指定的可执行文件，不读取该目录中的登录资料。

[独立安装的 CLI](https://antigravity.google/docs/getting-started/?tab=cli) 在 Windows 尝试 `%LOCALAPPDATA%\agy\bin\agy.exe`，macOS 和 Linux 尝试 `~/.local/bin/agy`，同时支持手选及 PATH。Windows 要求控制台程序。仅检测到 Antigravity App 或 IDE，无法确认本机存在可用的 `agy`，也无法保证命令看得到桌面账号。请在官方客户端内检查当前账号和登录方式。

[1.5.22 发行说明](https://antigravity.google/docs/changelog/?tab=cli&version=1.5.22)引入了 `agy usage`。实际以 `--help` 中可用的子命令为准。查额只使用 [`agy usage --json`](https://antigravity.google/docs/cli/commands/usage/)，与聊天的 ACP 检查独立。没有该能力时停止，不发送 `/usage` 提示词。

| 现象 | 处理 |
| --- | --- |
| 运行时缺失或不支持 `usage` | 检查本机安装、路径和版本 |
| 命令报告未登录 | 在官方客户端确认本次命令使用的账号 |
| Gemini API Key 或 Agent Platform | 此命令不提供账号额度 |
| 组织限制或只返回说明 | 标记受限或不支持，不把空窗口转换成零余额 |
| 格式改变、解析失败 | 返回数据无效，保留其他有效分组的独立数据 |

[公开的 Windows 样例](https://github.com/ersinkoc/phonebox/issues/1683)展示了 `command.data.groups[].buckets[]`。[Workspace 样例](https://github.com/pingdotgg/t3code/issues/57424)包含空窗口。按模型组和周期保留 `remaining_fraction` 对应的百分比、有效的 `remaining_amount` 次数（兼容 `remaining_count`）以及可解析的重置时间。保留真实零值。根据 [1.5.28 修复记录](https://www.devagentradar.com/assistants/google-antigravity/releases/1.5.28)，旧版可能把缺失次数报告为零，因此早于 1.5.28 的 `remaining_amount: 0` 视为未知。跳过明确禁用的窗口，缺失或越界的单项显示未知。所有窗口均无有效值时，诊断和刷新都不会报告可用额度。响应中的说明、账号字段与原始错误不会传给界面。

## DeepSeek Harness

启用第三只精灵后才检测 DSH。Windows 可手选受支持的 `dsh.cmd`，自定义安装路径也可使用官方「管理 dsh 命令」功能加入 PATH。保留原生 `dsh.exe` 和 Unix 上可执行的 `dsh`。以下布局依据 DeepSeek Harness 源码版本 `a27af8b`，上游升级后需重新核验。

| Windows 安装 | 发现条件 | 固定启动方式 |
| --- | --- | --- |
| [Desktop 内置命令](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/apps/desktop/README.zh.md#L142-L149) | 检查 `%LOCALAPPDATA%\Programs\DeepSeek Harness` 或手选、PATH 对应的安装目录。要求 `resources/runtime/cli/bin/dsh.cmd` 符合[官方脚本](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/apps/desktop/cli/dsh.cmd)，同时具备 GUI 宿主和 `resources/app.asar` | 用该安装的 `DeepSeek Harness.exe`、`ELECTRON_RUN_AS_NODE=1`、`--expose-internals` 和归档内固定 `dsh-desktop-host/lib/cli.js` 入口 |
| [npm 安装](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/apps/cli/package.json) | 检查 `%APPDATA%\npm`、手选或 PATH 的标准 npm 启动标记。校验同目录下 `node_modules/@deepseek-ai/dsh` 的包名、bin 映射及入口文件 | 仅接受同目录或 `%ProgramFiles%\nodejs` 的控制台版 `node.exe` 和固定 `lib/bin.js`。Node 版本需满足该包的 engines 要求 |

所有 Windows 启动标记都只读不执行，传给原生进程的参数由 AI Fairy 固定生成。不会调用 cmd、PowerShell 或运行安装脚本。仅接受本地磁盘的文件，拒绝文件链接和远程目录。诊断、查询和聊天各自沿用独立临时目录和进程回收规则。

余额查询另需按[插件说明](dsh.md)在 `sdk-preset` 安装可选插件，单独允许使用余额插件后自动查询。AI Fairy 不自动安装插件，不启动保留的 `desktop` profile。登录状态由 [DSH 账号服务](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/account/deepseek-account/README.md)在当前配置下提供，不保证所有桌面安装与 npm 版本共享账号。检测登录记录不发起余额请求。缺插件、供应商不匹配、未登录和过期结果分别提示。按充值或赠送钱包、币种分行，真实零余额仍显示零。切换账号后请重新查询。撤销余额许可或关闭第三只精灵会清除展示并回收 AI Fairy 的相关进程。

## 待实机验收

- Windows 标准安装和自定义路径分别验证发现、手选、PATH、升级或卸载，核对命令来源，确认不会启动额外 GUI 或交互登录。
- 在 Antigravity 个人账号、不可见额度账号和旧版本上核对模型组、周期、重置时间与官方查询结果。确认查询不创建聊天回合。
- 在 DSH Desktop 和 npm 安装上分别核对命令版本、sdk-preset、账号可见性、缺插件与开启插件状态。对照官方钱包核验零值、多币种和切换账号，查询过程中撤销权限并确认无迟到结果。
- 自动测试使用临时目录、合成 PE 文件头、原生 agy 进程替身、模拟协议和插件响应。真实设备及账号结果单独记录，macOS CI 暂缓。
