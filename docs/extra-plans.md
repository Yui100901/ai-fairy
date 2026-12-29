# 更多智能体的额度来源

桌宠形象、关联启动和额度来源各自独立。请按订阅的实际提供方核对额度。同一款编程工具可以连接不同服务，工具名称无法说明正在用哪个套餐。

| 额度来源 | 本机需要具备的条件 | 显示内容 |
| --- | --- | --- |
| Claude Code | 主动配置官方 `statusLine`，且当前会话下发 `rate_limits` | 5 小时、7 天、网关支出上限中的可用窗口 |
| 智谱 GLM Coding Plan | 为 AI精灵单独授权国内站编程套餐密钥 | 5 小时、周、MCP 月度中有数据的窗口 |
| Z.ai Coding Plan | 为 AI精灵单独授权国际站编程套餐密钥 | 同上，按国际站独立查询 |
| 千问 · 百炼 | 可运行已取得百炼控制台授权的 `bl`，并有对应套餐 | 百炼 Token Plan 及 Coding Plan 的各自剩余比例 |
| 千问个人订阅 | 本轮未接入 chat.qwen.ai 的个人订阅查询 | 不用百炼数据或本地 token 统计代替 |
| Grok Build | 官方交互式 `/usage` 可查看用量 | 暂无已核实的非交互查询，自动额度栏隐藏 |

这些查询不会提交提示词、切换模型或调用推理接口。查询失败、空套餐和未知格式没有可用读数。成功返回的 0% 仍是有效额度。

## Claude Code

[Claude Code 的状态栏](https://code.claude.com/docs/en/statusline)会在正常会话首次收到 API 响应后向状态栏命令提供 `rate_limits`。这适用于 claude.ai Pro、Max、Ultra 或配置了支出上限的 Claude apps 网关。网关的 `spend_limit` 需要 Claude Code 2.1.251 或更高版本。窗口可以分别缺失，上下文占用率和会话成本不能代替订阅额度。

在本机 Claude Code 用户设置 `~/.claude/settings.json` 中手动合并以下配置。请按实际安装位置替换可执行文件的绝对路径。AI精灵不会自行编辑 Claude 的设置。若已配置自定义状态栏，直接替换 `statusLine` 会改变原有显示。想保留自定义状态栏时，请在已有的受信任脚本中将同一份标准输入再传给下面的命令，并丢弃 AI精灵的输出，避免将原始输入写入日志或临时文件。

**Windows** 安装了 Git Bash 时请使用正斜杠，保留路径两端的单引号。

```json
{
  "statusLine": {
    "type": "command",
    "command": "'C:/Users/Alice/AppData/Local/AI Fairy/ai-fairy.exe' --claude-quota-statusline"
  }
}
```

未安装 Git Bash 时，Claude Code 使用 PowerShell。此时将上面的 `command` 值改为 `"& 'C:/Users/Alice/AppData/Local/AI Fairy/ai-fairy.exe' --claude-quota-statusline"`。详见[官方 Windows 配置说明](https://code.claude.com/docs/en/statusline#windows-configuration)。

**macOS** 可使用应用包内的可执行文件。

```json
{
  "statusLine": {
    "type": "command",
    "command": "'/Applications/AI Fairy.app/Contents/MacOS/ai-fairy' --claude-quota-statusline"
  }
}
```

**Linux** 以 deb 包安装位置为例。

```json
{
  "statusLine": {
    "type": "command",
    "command": "/usr/bin/ai-fairy --claude-quota-statusline"
  }
}
```

配置后，在正常使用 Claude Code 时检查状态栏是否显示类似 `Claude remaining 5h 76.5% 7d 100.0%` 的剩余比例。命令只读一次标准输入，最多接收 64 KiB，在初始化桌面窗口前退出。它按 `100 - used_percentage` 计算剩余量，网关超支时显示 0%，并将 `resets_at` 从秒换算为毫秒。

AI精灵仅在当前系统用户的 `~/.ai-fairy/claude-quota-v1.json` 原子替换一份不超过 1 KiB 的快照，保存接收时间、剩余百分比及重置时间。快照不含账号、项目路径、会话、支出金额或原始输入。**同一系统用户的多个 Claude 会话共用该快照**，以最后一次状态栏输入为准，无法区分账号。

接收时间代表本机状态栏更新时间，服务端数据可能来自 Claude Code 上一次响应。某窗口到达重置时间后立即失效。没有新输入时，整份快照在 5 分钟后失效。收到缺少额度的输入（包括刚开始新会话时）或无效输入会清除旧快照。若退出登录后状态栏没有再次运行，旧快照将按上述时限失效。要彻底关闭，请先还原 `statusLine` 设置，再删除该快照文件。

## 智谱和 Z.ai

在启动 AI精灵时，通过受信任的进程环境为需要查询的站点提供对应的 **Coding Plan API Key**。修改后彻底退出并重新启动应用。不要将密钥写入项目、命令行参数、截图、工单或共享日志。如果使用系统级持久环境变量，其他应用也可能继承它，优先把授权限制在本次启动的进程内。

| 站点 | 专用环境变量 | 固定 HTTPS 主机 |
| --- | --- | --- |
| 国内 | `AI_FAIRY_GLM_API_KEY` | `open.bigmodel.cn` |
| 国际 | `AI_FAIRY_ZAI_API_KEY` | `api.z.ai` |

两站的密钥独立使用。无专用授权时不会从 Claude Code、ZCode 或其他程序中寻找凭据。使用官方 [ZCode 额度契约](https://github.com/zai-org/zcode/blob/main/docs/coding-plan-quota-remaining-api.md)和[官方插件列出的站点](https://github.com/zai-org/zai-coding-plugins/blob/main/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs)，只向对应站点发送 `GET /api/monitor/usage/quota/limit`。不跟随重定向，连接超时 4 秒，请求总时限 8 秒，最多接收 64 KiB。

对 `data.limits` 中已识别的 `TOKENS_LIMIT` 窗口与月度 `TIME_LIMIT` 使用 `100 - percentage` 计算剩余比例。另兼容[公开 V3 响应样例](https://github.com/robinebers/openusage/issues/1104)中的 `CREDIT_LIMIT`。不同周期不合计，冲突值不展示。官方插件自带的[对话命令](https://github.com/zai-org/zai-coding-plugins/blob/main/plugins/glm-plan-usage/README.md)还会启动 Agent，AI精灵不会运行该命令。

## 千问与百炼

使用 Qwen Code 时，先确认所用套餐。若为阿里云百炼，可按[安装与鉴权](https://help.aliyun.com/zh/model-studio/cli/installation)在官方工具中完成控制台授权，并核对以下[只读命令](https://help.aliyun.com/zh/model-studio/cli/usage-quota)能否返回数据。AI精灵不启动登录或安装流程。只有模型调用权限的 API Key 未必能查询控制台额度。

```sh
bl usage token-plan --output json
bl usage coding-plan --output json
```

- [Token Plan](https://github.com/modelstudioai/cli/blob/v2.30.0/packages/commands/src/commands/usage/token-plan.ts) 根据命令实际返回的小时、日、周和月度字段识别周期，最多接收 32 个窗口。若 `hasQuotaData` 为假则没有可用数据。
- [Coding Plan](https://github.com/modelstudioai/cli/blob/v2.30.0/packages/commands/src/commands/usage/coding-plan.ts) 识别 5 小时、周及账单月。没有有效套餐时命令可返回空对象。
- 两种命令的使用比例范围均为 0 到 1。AI精灵按各窗口转换成剩余百分比。每个命令最多等待 4 秒，一种套餐为空不影响另一种有效结果。重置时间按官方返回的毫秒时间戳解析。

Qwen Code 的[个人订阅](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/)与上述套餐不同。核对 v0.34.0 的[交互订阅用量实现](https://github.com/QwenLM/qwen-code/blob/v0.34.0/packages/cli/src/ui/hooks/use-subscription-usage.ts)、[统计命令](https://github.com/QwenLM/qwen-code/blob/v0.34.0/packages/cli/src/ui/commands/statsCommand.ts)和[状态栏字段](https://qwenlm.github.io/qwen-code-docs/en/users/features/status-line/)后，未找到可独立运行且不发起对话的个人订阅额度导出命令。AI精灵不会读取本地登录文件或将历史 token 用量换算为订阅剩余。

## Grok Build

[命令列表](https://docs.grok.com/build/modes-and-commands)提供会话内的 `/usage`。用户也可以在[官方用量页面](https://docs.grok.com/build/agents-window/help/models-and-usage/usage-limits)查看。核对 [CLI 参考](https://docs.grok.com/build/cli/reference)、[非交互运行文档](https://docs.grok.com/build/cli/headless-scripting)和[状态栏示例](https://docs.grok.com/build/features/status-line)后，未找到可直接导出订阅剩余的独立命令。AI精灵不会把 `/usage` 当成提示词提交，也不会探测私有接口。

## 如何验收

自动测试使用合成窗口数据，覆盖缺测、真实零值、多周期、重复项、格式异常和拒绝授权。实机核对需分别使用自己已获授权的套餐，对比官方界面的百分比与重置时间。取消专用授权或在官方程序退出登录后，确认刷新不再显示先前账号的数据。只记录版本、来源、窗口和差异，保留密钥、账号及原始响应在本机。
