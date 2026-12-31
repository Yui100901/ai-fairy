# 本机 AI 与语音接入

## 独立模型服务

[直连接入与删除指南](direct-chat.md)适用于 OpenAI 兼容的 Chat Completions 文本服务。直连使用独立凭据、目标修订和每只精灵的授权。Rust 在调用任何官方 CLI 前先解析绑定。回环免密服务同样可以保留最近六轮。连接测试只发送固定短句。应用不支持工具调用，也不会向模型提供工作会话。

## 官方运行时

- `src-tauri/src/session.rs` 负责按精灵持有请求、绑定校验、取消、超时和内存上下文。每一轮使用独立连接和递增编号。点击停止可立即撤销接收权，等待驱动中断和关闭各有 2 秒上限。已确认同账号才可复用最近 6 轮，跨账号和未知账号一律不复用。
- `src-tauri/src/adapters/transport.rs` 仅允许启动版本、帮助、诊断和官方协议所需的固定子命令。独立所有者线程回收自建进程，退出时等待所有者结束。工作目录为空的临时目录，标准错误不转发给界面。
- 预览版中未验证的客户端继续禁发。协议替身通过代表路由和失败处理符合约定。真实聊天能力以[实测表](runtime-matrix.md)为准。

## 三个互不依赖的状态

每个绑定分别报告目标应用是否运行、能否用专属闲聊会话发消息、能否取得当前账号额度。检测到桌面程序只决定出场。CLI 未安装、认证过期、额度不可查和网络离线要有不同的提示。可用来源默认尝试查询，用户可在“提醒设置 → 全局额度来源”停用。卡片“设置 → 基础设置”决定本只展示的来源，DSH 钱包另需在“模型”页单独授权。UI 不读取登录文件，不接管工作会话，不让用户粘贴 Cookie 或访问令牌。

| 接入 | 聊天路径 | 额度路径 |
| --- | --- | --- |
| Codex | [App Server](https://learn.chatgpt.com/docs/app-server) 默认 stdio，依次完成 `initialize` 和 `initialized`。以 `thread/start` 新建专用线程，`turn/start` 收发消息，支持中断 | `account/read` 核实登录。`account/rateLimits/read` 读快照并处理 `account/rateLimits/updated`。优先采用多额度项视图，兼容单项视图，不重复计算 |
| Antigravity | 启动官方 [agy acp](https://antigravity.google/docs/ide/extensions/acp/)，协商能力后创建专用会话。遵循[运行时使用边界](https://antigravity.google/docs/faq/)，不把个人订阅变成通用模型代理 | [agy usage --json](https://antigravity.google/docs/cli/commands/usage/) 按模型组及窗口分别展示。API Key 登录不支持该命令，部分组织账户只提供说明 |
| DSH，v0.4 | Rust 调用本机 [dsh --profile sdk-preset](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/sdk-preset/README.md) 的 [stdio 服务](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/sdk/server/README.md)，独立配置默认预设为 `chat`，使用全新会话和纯文本提示路径 | 用户选装的 DSH 插件在进程内调用[账号余额服务](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/account.md)的 `getBalance`。只传脱敏余额、币种和更新时间。没有插件或供应商不匹配时不显示余额 |

## 闲聊的边界与验证

1. 只从登记的运行时启动专用连接，固定可执行文件和参数列表。聊天文本作为协议数据传送，不拼接命令，不将语音或斜杠文本解释为管理指令。默认使用专用空目录，不传当前项目路径、工作对话或其他精灵的历史。
2. 禁止本地文件读写、命令执行、电脑操作和外部 MCP。禁止自动同意授权。只读沙箱、空目录或提示语均不能单独保证无本机工具。探测发现已有自动授权时也要验证实际限制。网页搜索须明确提示并单独选择，无法关闭时先禁用该模式。
3. Codex 优先验证[实验性隔离工具模式](https://github.com/openai/codex/blob/main/sdk/typescript/README.md)。仅允许一个无副作用、只返回预设表情标识的函数。必须等待隔离能力确认，临时线程按单次运行对待，不能假定可恢复。连续问答由同一精灵的内存短历史补足，最多最近 6 轮，超长时提示截断。
4. Antigravity 先验证当前 CLI 的受限自定义 Agent 在 ACP 主会话中实际生效。不要把子 Agent 设置直接当作主会话的隔离保证。DSH 的 Chat 预设仍有联网检索能力，额外插件也可能带入工具。分别检查可用能力和实测行为。
5. 没有验证过的版本或隔离失败时，明确显示“当前版本仅支持陪伴或查额”。提供重新检测与打开原应用的入口。该降级是正确的故障行为，但不能算该平台聊天验收通过。禁止静默改用模型 API。

## 消息与会话

按下发送或开始录音时生成唯一请求号，绑定精灵、运行时、账号引用、会话和绑定代次。发出前重新核对。账号标识不可得时显示“当前 CLI 登录”，每次重连新建会话，不推定与桌面账号相同。切换账号清空旧历史和提醒上下文，丢弃旧响应，草稿不得直接带往新账号。

同一精灵最多一条在途回复，不同精灵互不等待。聊天面板切换仅改变当前视图。流式消息按请求号归属，取消后忽略迟到片段。握手超时建议 10 秒，连续 90 秒无响应时提供取消与手动重试。断连不自动重发，避免二次计费。空闲 5 分钟收回本应用创建的连接和子进程，不结束用户手动启动的软件。

## 统一额度适配器

[原生额度宿主](quota-reminders.md)统一执行本机发现和授权查询。小屋通过 `quota_listen` 订阅读数，通过 `quota_preferences` 提交版本化规则或刷新请求。`read_quota` 只允许小屋为指定的已授权 DSH 实例手动读取钱包。第三方程序路径、密钥、网址和账号文件均不经过这条接口。

| 标识 | 实现 | 读取方式 |
| --- | --- | --- |
| `codex`、`antigravity`、`dsh` | [runtime.rs](../src-tauri/src/adapters/quota/runtime.rs) 和 [runtimes](../src-tauri/src/adapters/runtimes) | 共用现有安装选择和进程管理，执行各自官方协议。只有 Codex 可使用通知订阅编号 |
| `claude` | [claude.rs](../src-tauri/src/adapters/quota/claude.rs) | 由用户配置的状态行提供最小快照。重复读取不会延长有效期 |
| `qwen` | [bailian.rs](../src-tauri/src/adapters/quota/bailian.rs) | 百炼 CLI 的 Token Plan 和 Coding Plan 分开读取，不代表千问个人订阅 |
| `glm`、`zai` | [glm.rs](../src-tauri/src/adapters/quota/glm.rs) | 国内与国际站各用固定端点及独立授权 |

**新增来源**

1. 将只提供额度的接入放在 [quota](../src-tauri/src/adapters/quota)，在 `Plan` 和 `QuotaAdapter::ALL` 登记标识。需要完整运行时协议时，在 [runtimes](../src-tauri/src/adapters/runtimes) 中实现相应能力并单独验证聊天隔离。
2. 在 [QuotaAdapter](../src-tauri/src/adapters/quota/mod.rs) 实现本地发现、并发控制和查询分派。提供有界的只读调用和明确超时，复用运行时的查询应与程序重选共用锁。发现阶段只查本机，不发送推理请求。
3. 统一返回 [Snapshot](../src-tauri/src/adapters/quota/model.rs)。只传允许的窗口字段。没有稳定账号标识时使用空值，无法确认额度时返回失败或省略窗口。保留实际零值，重置时间使用 Unix 毫秒。
4. 更新 [前端来源名称与类型](../src/quota/api.ts)，复用 [统一桌面接口](../src/adapters/quota.ts)。补充注册表、异常输入、授权失效、多精灵共享和前后端契约测试。更新[用户配置说明](extra-plans.md)。

**DSH 插件的职责**

[余额插件](../integrations/deepseek-harness/balance-plugin/README.md)运行在用户的 DSH 中，用于访问其进程内的 `deepseekAccount.getBalance`。AI Fairy 的 [DSH 运行时适配](../src-tauri/src/adapters/runtimes/dsh)负责启动专用查询进程、检查授权和验证返回结果。只使用其他来源的用户无需安装插件。

## 额度快照

每项记录运行时、脱敏账号引用、额度标识、模型组、窗口长度、单位、剩余值、重置时间、取数时间和有效状态。百分比用 100 减已用比例，接口给出剩余值时直接使用。重置时间统一换算到本机时区。隐藏无效数值和已过期窗口。次数、比例和货币分别处理，未知窗口与缺失的次级额度允许为空。

- 同一来源同一时刻最多一个查询。启动、可见期间每 5 分钟和预计重置时间到达后触发，推送优先。手动刷新合并同一在途请求。小屋及对应精灵都不可见时停止轮询，恢复可见后重新查询。Claude Code 每 30 秒检查本地状态。失败后自动重试间隔按 5、10、20、30 分钟递增，成功后复位。
- 同一账号、模型组、额度项、窗口和重置周期下，每档只提醒一次。跨档只报最严重档，通知成功展示后再持久化。无周期信息时用连续低量事件，恢复到正常并再次变低后才开启新事件。未知账号的快照只在当前连接内复用。
- 过期、未登录或请求失败均不触发低量或恢复表演。DSH 按钱包和币种分列，不求和。有效读数随附最近成功时间。

## 语音

录音由一个全局互斥状态管理。按下前暂停朗读，取得麦克风授权后显示目标与计时，最长 60 秒。松开后本机转写，默认展示文字草稿。取消、锁屏、输入设备拔出或目标解绑时停止采集并清理音频。切换焦点不换收件人。

首次需要时由用户选择安装本地 [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 语音组件和中文模型，单独校验来源、版本、完整性与许可。转写不联网，确认发送后的文本才交给官方运行时。无语音包或无麦克风不影响打字。

### 朗读服务

“对话设置 → 语音模型与朗读 → 语音服务”支持系统本机音色、OpenAI 兼容的 `POST /audio/speech` 和自定义 HTTP POST JSON。详见[三种配置示例和排错](voice.md#选择朗读服务)。无需安装转写模型。默认使用系统离线音色，启用网络目标后，手动点朗读或确认试听才会将所选文字及合成参数提交给该目标。配置、凭据、权限与聊天、查额和工具调用分别管理。

前端 [tts.ts](../src/voice/tts.ts) 处理参数继承、能力和预览。[主窗口队列](../src/voice/speech.ts) 共用一个播放器。[配置与授权](../src-tauri/src/core/speech.rs) 在原生侧核对已保存的目标和修订，试听单独核对用户确认过的草稿。[HTTP 适配器](../src-tauri/src/tts) 处理请求、凭据、取消和限长。响应只接受指定格式的音频或含 Base64 音频的 JSON，禁止从响应地址追加下载。
