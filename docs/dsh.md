# 为精灵启用 DSH

**状态**　协议、可选余额插件和进程回收已通过合成测试。未登录真实账号，未进行真实推理。认证清单为空，目前禁止向 DSH 发送聊天内容。安装插件不会解除这一限制。

## 启用前

开发版优先尝试 Windows 官方桌面版与 npm 的[已知 DSH 安装布局](provider-discovery.md)，也支持 PATH 中的原生程序和手动选择。仅手动指定已知的可信安装。要求支持 `--profile`、`--patch`、`sdk-preset` 和加载本地 Cordis 模块。使用可信的 DSH 配置。某些封装版运行时不允许加载外部插件，此时保留未验证或不支持状态。请在官方应用中处理登录，AI Fairy 不接收密钥、令牌或登录文件。

初始模板小鲸默认停用。可在「新建与管理精灵」中启用小鲸，也可使用其他精灵。仅选择蓝鲸形象不会自动关联 DSH。使用直连聊天无需开启 DSH。

打开目标精灵卡片的「设置 → 模型」，同名时先核对本机标识。把对话程序设为「DSH」，勾选「启用 DSH 精灵」，再点窗口底部「保存」。各只的官方程序开关和余额查询授权分别生效。旧版桌面端的「钱包设置」也会直接打开当前精灵的「模型」页。

版本检测调用 `--version`。多个安装并存时还会通过 `--help` 确认预设和补丁参数。主动检查能力或授权后查询余额才启动独立的 SDK 进程。首次启动时 DSH 自身可能初始化配置目录、加载已安装的插件或联网检查模型目录。能力检查不调用余额、用户资料或模型推理。未安装余额插件不影响单独核验聊天能力。

## 可选余额插件

1. 先在 DSH 官方流程中初始化 `sdk-preset`。关闭相关实例后，备份该配置的 `cordis.patch.yml`。使用本机设置确定实际的 `$DSH_HOME/profiles/sdk-preset/` 目录。
2. 将 [index.mjs](../integrations/deepseek-harness/balance-plugin/index.mjs) 复制为该目录下的 `ai-fairy-balance.mjs`。只需要这个文件，无额外 npm 依赖。它是可执行代码，请先审核。
3. 在该配置的 `cordis.patch.yml` 顶层补丁列表中添加下方一项。保留已有条目，不要重复插入相同 ID。家目录的全局配置可能覆盖单个配置文件。

```yaml
- insert:
    - id: ai-fairy-balance
      name: './ai-fairy-balance.mjs'
```

重新启动后，在该精灵的「设置 → 模型」勾选「允许使用 DeepSeek 余额插件」，点底部「保存」。只安装插件不会发起查询。

要在卡片和悬浮栏显示钱包，请在「设置 → 基础设置」把额度来源设为「跟随聊天绑定」并保存。小屋或对应精灵可见时按全局设置自动读取，查不到时隐藏。可在「提醒与状态 → 全局额度来源」停用或重新检测。仅支持手动查询的旧版桌面端可在保存后重新进入「模型」页，点「查询当前钱包」。

每次专用查询进程最多读取一次当前 DSH DeepSeek 账户余额。所用官方账户供应商标识为 `deepseek-account`。不会改用 API Key 路由 `deepseek-official`、其他模型提供方或直连 HTTP 查询。

| 结果 | 意义和处理 |
| --- | --- |
| 组件缺失 | 先确认 CLI 已就绪，再检查该配置是否加载了可选插件 |
| 不支持 | 账户供应商不匹配、没有可用钱包或运行时协议不兼容 |
| 未登录 | 当前登录不可用或取数期间凭证发生变化，在 DSH 中确认后手动重试 |
| 刷新失败、超时、数据无效 | 本次没有可信余额，不能用零替代，也不改变聊天权限 |
| 成功 | 充值、赠送钱包各自按 CNY 或 USD 显示。完全相同的重复行只保留一次，同类同币有冲突则拒绝整批 |

插件只返回状态、钱包类型、币种、十进制余额字符串和采样毫秒数。原生层检查字段及时间，超过 30 秒拒收。面板展示最近一次本机接收时间。账户服务的余额投影不提供稳定身份，因此不把余额归属到某个聊天账号，不关联历史，不跨钱包或币种合计，不换算成百分比。

关闭余额查询仅回收专用查询进程。要卸载插件，先关闭查询，停止相关 DSH 实例，移除上述一项及复制的插件文件。不要删除其它配置。关闭本只的 DSH 开关仍可保留本只精灵。最后一只关闭 DSH 时，AI Fairy 回收自身管理的 DSH 连接，其他精灵与自行启动的 DSH 进程保持独立。

## 协议与安全边界

实现参照上游 master 的 [a27af8b](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc)。此提交是协议参考，尚未获得桌面版实测认证。

- [SDK 预设](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/bundle/sdk-preset/README.md) 默认选择 standard。原生 chat 也允许网页搜索和抓取。每次操作创建私有临时目录，使用固定命令 `dsh --profile sdk-preset --patch ./ai-fairy.patch.yml` 覆盖本次进程的预设。临时补丁只为 chat 保留人设和 `allow: []` 的原生工具注册表，关闭对应的热重载、MCP 管理器和计划任务。避免将工作目录、已打开的会话或用户指定路径传入。
- [本地检测模块](../src-tauri/src/adapters/runtimes/dsh/guard.mjs) 等待 Loader 就绪，检查默认 chat 组合，取得 [预设作用域](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/preset/agent-preset-registry/src/index.ts)，读取有效工具列表后释放。以自定义 JSON-RPC 通知 `ai-fairy.capabilities` 汇报。官方 SDK 本身没有余额方法，此通知属于 AI Fairy 的扩展。有登录记录不等于服务端已验证。用户安装的其它 Host 插件可能改变实际行为，检测结果不能独立解锁聊天。
- [SDK 线协议](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/sdk/protocol/README.md) 使用逐行 JSON-RPC 2.0。握手固定请求账户路由与 `deepseek-v4-flash`，不向其它路由降级。仅当平台、精确 CLI 版本和运行时检查全部通过时，才以全新会话通过 `session/prompt` 传单个纯文本块。永不使用可执行斜杠命令的 `session/query` 或 `session/resume`。校验会话号、用户消息回执、助手文本、成功结束事件和 `session/wait` 后才返回最终文本。拒绝授权与交互请求。取消使用 `shutdown` 并回收这一轮的自建进程，无自动重发。DSH 自身的会话留存策略需要随具体安装版本复核。
- [账户接口](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/docs/subsystems/account.md) 只使用安全状态和 `getBalance`。后者通过用户安装的插件调用，发送调用方版本、语言和时区偏移。所有访问均由 DSH 现有账户服务处理。

## 验证

在项目根目录运行 `node --test integrations/deepseek-harness/balance-plugin/tests.mjs` 和 `cargo test --manifest-path src-tauri/Cargo.toml --locked --all-targets dsh`。前者使用虚拟 Cordis 服务，后者使用合成协议及独立自建进程。测试不会启动真实 DSH 或发出推理请求。

其中 [A21 并发回放](../src-tauri/src/adapters/transport_replay.rs) 为三路会话和余额查询分别启动本地测试子进程。先关闭余额查询，第三路应能继续接收片段。再撤销第三路目标和进程，前两路应各自完成回答，下一轮仅携带各自的模拟历史。此测试使用本地协议替身，真实账号和模型仍需独立验证。

按[验收手册 A21](acceptance.md)分开记录无插件、错误供应商、未登录、刷新失败、三只并发、关闭余额、关闭 DSH 和卸载结果。另核对新会话、有效工具、网页访问、用户配置变化、会话留存和阻止执行斜杠命令。未验证时只能记录降级表现，不能宣称真实聊天通过。
