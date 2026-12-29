# 工作状态联动

在「我的精灵」打开一只精灵的「设置 → 互动 → 工作联动」，选择状态来源并勾选「启用联动」。开关立即生效，切换标签或关闭设置后继续联动。每个绑定默认关闭，换绑、账号重新核对、重启后要重新开启。桌面版的「本地状态桥」等待用户配置的事件源主动投递，收到有效事件后才会显示「已收到本地状态」。目前不自动订阅已运行的官方客户端，也无法证明是谁投递了本机标记。

## 模拟工作状态

1. 在参与精灵各自的「设置 → 互动 → 工作联动」里选择「模拟事件」并勾选「启用联动」。切换来源前先关闭这只精灵的联动。
2. 关闭设置，在小屋打开「动作演示」，选中一至三只精灵。全部已选精灵都开启模拟联动后，才能操作「工作状态模拟」。模拟不会向本地状态桥投递消息。
3. 选择「任务一」或「任务二」，点击思考、忙碌、等待、完成或失败，同时更新所选精灵。两项任务独立计时。例如让任务一忙碌、任务二等待，再将任务二标记为完成，精灵会继续展示任务一的忙碌状态。

## 手动接入

可选脚本 [work-signal.mts](../scripts/work-signal.mts) 供已有的事件源运行，需 Node.js 24.2 或更高的 24.x 版本。应用不修改官方客户端配置，不启动 AI CLI，不读取工作目录、对话记录或账号。脚本只使用三个预先设置的常量，忽略整个标准输入，始终输出空对象。请不要把提示词、工具参数、会话标识或其他动态字段插入命令。

在已绑定官方程序的精灵上选择「本地状态桥」，启用联动后，将示例中的 `CODE` 换成本次的 22 位接入码。脚本与应用应在同一台电脑、同一系统用户的临时目录下运行。第二个参数是由接入方自行分配的匿名任务编号，取值 1 到 9999。并发任务需分配不同编号，同一编号表示同一条状态流。如果官方钩子只能提供静态配置，同一个配置并行触发的工作会合并显示。要区分不同工作区，可给它们分别设置编号。

先在仓库目录验证标记传递。下面的命令只产生模拟状态，不启动 AI。

```sh
node scripts/work-signal.mts CODE 1 thinking
node scripts/work-signal.mts CODE 2 waiting
node scripts/work-signal.mts CODE 1 done
```

完整参数表如下。专用事件只对相应的运行时生效。

| 来源 | 第三个参数 | 显示效果 |
| --- | --- | --- |
| 通用 | `thinking`、`busy`、`waiting`、`done`、`failed` | 思考、忙碌、等待、完成、失败 |
| Codex | `codex:UserPromptSubmit`、`codex:active`、`codex:waitingOnApproval`、`codex:systemError` | 开始思考、忙碌、等待、失败 |
| Antigravity | `agy:PreInvocation`、`agy:PreToolUse` | 开始思考、忙碌 |
| 中性结束 | `codex:idle`、`codex:Stop`、`agy:Stop` | 移除当前活动，不推断成功 |

## 官方事件示例

以下片段用于手动合并到已有配置。替换脚本绝对路径和接入码，保留原有定义，按官方应用的流程检查并启用钩子。关闭本次联动后，可从来源配置中移除对应命令。重新启用会生成新的接入码，旧码不能继续投递。

### Codex

按 [Codex Hooks](https://developers.openai.com/codex/hooks/) 的受信任项目配置，在 `.codex/hooks.json` 中绑定提交和停止两个事件。

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "node \"/absolute/path/work-signal.mts\" CODE 1 codex:UserPromptSubmit" }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "node \"/absolute/path/work-signal.mts\" CODE 1 codex:Stop" }] }
    ]
  }
}
```

这组钩子只表示开始和停止。已有 [Codex App Server](https://developers.openai.com/codex/app-server) 事件接收方若能单独提供 `thread/status/changed` 的状态，可把固定事件名映射为上表参数。例如已收到等待审批状态时调用 `node scripts/work-signal.mts CODE 1 codex:waitingOnApproval`。不要向脚本转发整个通知或原始线程编号。AI精灵不会主动恢复线程、接收审批请求或提交决定。

### Antigravity

按 [Antigravity Hooks](https://antigravity.google/docs/hooks/) 的工作区配置，在 `.agents/hooks.json` 中设置模型调用前与执行结束事件。

```json
{
  "ai-fairy-status": {
    "PreInvocation": [
      { "type": "command", "command": "node \"/absolute/path/work-signal.mts\" CODE 2 agy:PreInvocation" }
    ],
    "Stop": [
      { "type": "command", "command": "node \"/absolute/path/work-signal.mts\" CODE 2 agy:Stop" }
    ]
  }
}
```

## 调度与清理

- 每次开启单独分配临时目录。脚本只在现有目录中创建零字节标记，文件名仅含任务编号、事件产生的毫秒时间和固定状态码。主窗口约每秒读取一次目录，最多取 64 条有效记录，只检查文件名、类型和长度，移除已消费的空标记，不打开文件内容。无法接入时仍可选择模拟事件。
- 每个绑定至多同时跟踪 64 项。相同编号的重复、旧时间、开启前、未来及超过 60 秒的标记不更新姿态，也不延长过期时间。同毫秒冲突时失败优先于完成，终态优先于活动。终态后 60 秒内只有更晚的明确开始事件能复用编号。通用来源在此期间应改用新编号。
- 多任务并存时按等待、忙碌、思考、失败、完成依次展示。活动以发生时刻为准保留 60 秒，完成或失败最多展示 4.5 秒。长任务需要来源定期发送有效状态。录音、拖动、玩耍和聊天优先，恢复时仅展示仍有效的工作状态。小窗仅接收姿态和角色标记。
- 窗口重新可见、获得焦点、恢复显示或收到下一次轮询结果时，按当前时间重算已到期的状态，避免休眠期间暂停的计时器延长显示。
- 关闭联动、解绑或接入失败时清空状态、停止轮询并使旧码失效。正常关闭时先撤销空白的 `.active` 标记，再清理合法积压标记，无关文件仍留在原处。轮询时约每 20 秒刷新一次标记。标记超过 60 秒未刷新时，脚本停止投递，直到应用恢复轮询。进程异常退出可能留下目录和标记，下一次开启不会复用它们。

## A24 验证

运行 `pnpm exec vitest run src/work src/pet/reactions.test.tsx` 和 `cargo test --locked --manifest-path src-tauri/Cargo.toml --bin ai-fairy adapters::work::`。合成测试覆盖独立订阅、两项并发、过期、乱序、重复、禁用后的迟到结果、重绑、断开、前台互动与拖拽录音抢占。Rust 测试用 Node 运行上述接入脚本，核对空标记和空响应。未连接真实官方客户端，未测试真机钩子。

### 一位伙伴接话

在「动作演示」中勾选两只精灵，点「击掌」或「安慰」。第一只展示任务结果，第二只回应。演示只在小屋预览，不必接入任务。模拟任务也只发给已选择且启用了模拟联动的精灵，不邀请其他伙伴。

真实工作联动时，在桌面互动中开启社交，让两只独立精灵出场。为其中一只开启本地状态联动。在两只的「精灵间互动」中，分别允许发起方主动邀请、伙伴回应。任务完成后可以击掌，失败时可以得到安慰。伙伴只收到一个短暂的动作标记，不接收任务号、来源或文本。不会调用模型或朗读。

收到新的可展示结果后约 0.65 秒接话，每 90 秒最多一次。等待、忙碌、暂停、勿扰、收回或没找到可用伙伴时跳过，不补播。结束联动会撤回当前回应。此回应不改变熟悉度。
