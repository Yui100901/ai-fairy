# 旧动作与新入口对照

以 `feb4731b` 为基线，按七种用途分别计数。相同短键可出现在不同层级。例如 `sleep` 既是标准动作和内置姿态，也是一个独立的快捷玩法。行为事件 `pet.*` 是触发条件，不能直接当作动作播放。

[标准动作 15](#标准动作) · [内置姿态 5](#内置姿态) · [快捷玩法 9](#快捷玩法) · [行为事件 5](#行为事件) · [社交场景 15](#社交场景) · [双宠专属键 26](#双宠专属键) · [双宠剧目 16](#双宠剧目)

## 如何读表

- 标准动作列出原有的关联片段查找顺序和最终内置姿态。角色包可能先显示静态图、模型静态姿态或海报。是否允许替代仍由当前授权和预检决定。
- 人数按一次执行的角色槽计算。允许广播时，1 至 3 只精灵分别执行同一单宠计划。分身不额外参与社交结算。专属键只负责剧目中的一角。传纸团可以接力，每棒仍由两只完成。
- 演示默认在小屋静音预演，不移动桌面浮窗或写入关系。用户明确选择桌面联动后仍要核对参与者。精确交接缺少标记或接点时停止，改为普通预演须再次确认。
- 偷吃场景在桌面收到被发现的事件后，双方会改用惊讶对白。小屋预演不接收真实事件，默认播放分享零食的结局。
- 桌面移动只在出发前因路线受阻时尝试表中的替代。撤权、拖动、换装或起飞后失去接点均中断，不补演、不奖励。剧目保留取景、换位和手动校准。
- 剧名后的编号从 0 开始，左右两个专属键按原顺序拼成旧收藏键。例如 `host/story-duet-give-duet-open` 对应 `host/story:give-open`。快捷玩法 `host/toy-ball` 对应 `host/shortcut:ball`。这类收藏键由小屋解释，动作库只使用表内的规范标识。

## 标准动作

共 15 项。旧清单见 [src/appearance/actions.ts](https://github.com/Yui100901/ai-fairy/blob/feb4731b6108e03e9390e84771134d7dc2a5c6eb/src/appearance/actions.ts)，当前定义见 [src/appearance/builtinActions.json](../src/appearance/builtinActions.json)。

| 旧键或剧名 | 规范标识 | 人数 | 入口 | 替代或跳过条件 | 保留控制器 | 回归用例 |
| --- | --- | --- | --- | --- | --- | --- |
| `idle` 待机 | `core:idle` | 1 | 演示、快捷、规则 | 内置 `idle` | [形象解析] | [旧包兼容] |
| `happy` 开心 | `core:happy` | 1 | 演示、快捷、规则 | `touched` → `playing` → `idle`。内置 `happy` | [形象解析] | [旧包兼容] |
| `tired` 疲惫 | `core:tired` | 1 | 演示、快捷、规则 | `sleep` → `idle`。内置 `tired` | [形象解析] | [旧包兼容] |
| `sleep` 打盹 | `core:sleep` | 1 | 演示、快捷、规则 | `tired` → `idle`。内置 `sleep` | [形象解析] | [旧包兼容] |
| `listening` 聆听 | `core:listening` | 1 | 演示、快捷、规则 | `thinking` → `idle`。内置 `listening` | [形象解析] | [旧包兼容] |
| `thinking` 思考 | `core:thinking` | 1 | 演示、快捷、规则 | `listening` → `talking` → `idle`。内置 `idle` | [形象解析] | [旧包兼容] |
| `talking` 说话 | `core:talking` | 1 | 演示、快捷、规则 | `thinking` → `idle`。内置 `listening` | [形象解析] | [旧包兼容] |
| `touched` 摸头 | `core:touched` | 1 | 演示、快捷、规则 | `happy` → `playing` → `idle`。内置 `happy` | [形象解析] | [旧包兼容] |
| `moving` 移动 | `core:moving` | 1 | 演示、快捷、规则 | `dragging` → `idle`。内置 `idle` | [形象解析] | [旧包兼容] |
| `dragging` 拖动 | `core:dragging` | 1 | 演示、快捷、规则 | `moving` → `touched` → `idle`。内置 `happy` | [形象解析] | [旧包兼容] |
| `playing` 玩耍 | `core:playing` | 1 | 演示、快捷、规则 | `happy` → `touched` → `idle`。内置 `happy` | [形象解析] | [旧包兼容] |
| `low` 低额 | `core:low` | 1 | 演示、快捷、规则 | `tired` → `sleep` → `idle`。内置 `tired` | [形象解析] | [旧包兼容] |
| `empty` 额度用尽 | `core:empty` | 1 | 演示、快捷、规则 | `tired` → `sleep` → `idle`。内置 `sleep` | [形象解析] | [旧包兼容] |
| `done` 完成 | `core:done` | 1 | 演示、快捷、规则 | `happy` → `playing` → `touched` → `idle`。内置 `happy` | [形象解析] | [旧包兼容] |
| `restored` 额度恢复 | `core:restored` | 1 | 演示、快捷、规则 | `happy` → `playing` → `touched` → `idle`。内置 `happy` | [形象解析] | [旧包兼容] |

## 内置姿态

共 5 项。旧清单见 [src/appearance/actions.ts](https://github.com/Yui100901/ai-fairy/blob/feb4731b6108e03e9390e84771134d7dc2a5c6eb/src/appearance/actions.ts)，当前定义见 [src/appearance/actions.ts](../src/appearance/actions.ts)。

| 旧键或剧名 | 规范标识 | 人数 | 入口 | 替代或跳过条件 | 保留控制器 | 回归用例 |
| --- | --- | --- | --- | --- | --- | --- |
| `idle` 待机 | `core:idle` | 1 | 内置形象绘制 | 本地绘制，替代链在此结束 | [内置绘制] | [基础姿态] |
| `happy` 开心 | `core:happy` | 1 | 内置形象绘制 | 本地绘制，替代链在此结束 | [内置绘制] | [基础姿态] |
| `sleep` 打盹 | `core:sleep` | 1 | 内置形象绘制 | 本地绘制，替代链在此结束 | [内置绘制] | [基础姿态] |
| `listening` 聆听 | `core:listening` | 1 | 内置形象绘制 | 本地绘制，替代链在此结束 | [内置绘制] | [基础姿态] |
| `tired` 疲惫 | `core:tired` | 1 | 内置形象绘制 | 本地绘制，替代链在此结束 | [内置绘制] | [基础姿态] |

## 快捷玩法

共 9 项。旧清单见 [src/pet/Play.tsx](https://github.com/Yui100901/ai-fairy/blob/feb4731b6108e03e9390e84771134d7dc2a5c6eb/src/pet/Play.tsx)，当前定义见 [src/pet/shortcuts.json](../src/pet/shortcuts.json)。

| 旧键或剧名 | 规范标识 | 人数 | 入口 | 替代或跳过条件 | 保留控制器 | 回归用例 |
| --- | --- | --- | --- | --- | --- | --- |
| `ball` 抛球 | `shortcut:ball` | 1 | 右键菜单、演示（可广播） | `core:playing` → 内置 `happy` | [窗口交互] | [菜单]、[编组] |
| `snack` 吃零食 | `shortcut:snack` | 1 | 右键菜单、演示（可广播） | `core:playing` → 内置 `happy` | [窗口交互] | [菜单]、[编组] |
| `sleep` 打个盹 | `shortcut:sleep` | 1 | 右键菜单、演示（可广播） | `core:sleep` → 内置 `sleep` | [窗口交互] | [菜单]、[编组] |
| `head` 摸摸头 | `shortcut:head` | 1 | 右键菜单、演示（可广播） | `core:touched` → 内置 `happy` | [窗口交互] | [菜单]、[编组] |
| `spin` 转风车 | `shortcut:spin` | 1 | 右键菜单、演示（可广播） | `core:playing` → 内置 `happy` | [窗口交互] | [菜单]、[编组] |
| `jump` 蹦蹦跳 | `shortcut:jump` | 1 | 右键菜单、演示（可广播） | `core:playing` → 内置 `happy` | [窗口交互] | [菜单]、[编组] |
| `heart` 比个心 | `shortcut:heart` | 1 | 右键菜单、演示（可广播） | `core:happy` → 内置 `happy` | [窗口交互] | [菜单]、[编组] |
| `bubble` 吹泡泡 | `shortcut:bubble` | 1 | 右键菜单、演示（可广播） | `core:talking` → 内置 `listening` | [窗口交互] | [菜单]、[编组] |
| `star` 摘星星 | `shortcut:star` | 1 | 右键菜单、演示（可广播） | `core:done` → 内置 `happy` | [窗口交互] | [菜单]、[编组] |

## 行为事件

共 5 项。旧清单见 [src/studio/scenes.ts](https://github.com/Yui100901/ai-fairy/blob/feb4731b6108e03e9390e84771134d7dc2a5c6eb/src/studio/scenes.ts)，当前定义见 [src/runtime/opportunity.ts](../src/runtime/opportunity.ts)。

| 旧键或剧名 | 规范标识 | 人数 | 入口 | 替代或跳过条件 | 保留控制器 | 回归用例 |
| --- | --- | --- | --- | --- | --- | --- |
| `summon` | `pet.summon` | 1 | 行为规则 · 召唤 | 有回应但未指定动作时用 `core:happy` | [行为选择] | [行为触发] |
| `head` | `pet.head` | 1 | 行为规则 · 摸头 | 有回应但未指定动作时用 `core:touched` | [行为选择] | [行为触发] |
| `idle` | `pet.idle` | 1 | 行为规则 · 空闲时钟 | 有回应但未指定动作时用 `core:idle` | [行为选择] | [行为触发] |
| `play` | `pet.play` | 1 | 行为规则 · 玩耍 | 有回应但未指定动作时用 `core:playing` | [行为选择] | [行为触发] |
| `land` | `pet.land` | 1 | 行为规则 · 落地 | 有回应但未指定动作时用 `core:happy` | [行为选择] | [行为触发] |

## 社交场景

共 15 项。旧清单见 [src/social/scene.ts](https://github.com/Yui100901/ai-fairy/blob/feb4731b6108e03e9390e84771134d7dc2a5c6eb/src/social/scene.ts)，当前定义见 [src/social/library.json](../src/social/library.json)。

| 旧键或剧名 | 规范标识 | 人数 | 入口 | 替代或跳过条件 | 保留控制器 | 回归用例 |
| --- | --- | --- | --- | --- | --- | --- |
| `snack` | `social:snack` | 2 | 桌面相遇、演示 | 无专属片段时用玩耍或摸头，保留被发现的结局 | [社交时序] | [双窗节拍]、[场次结算] |
| `greet` | `social:greet` | 2 | 桌面相遇、演示 | 减动时短暂聆听 | [社交时序] | [双窗节拍]、[场次结算] |
| `welcome` | `social:welcome` | 2 | 桌面相遇、演示 | 减动时短暂聆听 | [社交时序] | [双窗节拍]、[场次结算] |
| `watch` | `social:watch` | 2 | 桌面相遇、演示 | 保留原件的摸头动作，伙伴短暂回应 | [社交时序] | [双窗节拍]、[场次结算] |
| `mimic` | `social:mimic` | 2 | 桌面相遇、演示 | 忙碌或减动时跳过 | [社交时序] | [双窗节拍]、[场次结算] |
| `rest` | `social:rest` | 2 | 桌面相遇、演示 | 忙碌或减动时跳过 | [社交时序] | [双窗节拍]、[场次结算] |
| `paper` | `social:paper` | 2 或 3 | 桌面相遇、演示 | 接力后段退出只保留已完成的一棒 | [社交时序] | [双窗节拍]、[场次结算] |
| `snuggle` | `social:snuggle` | 2 | 桌面相遇、演示 | 起步受阻改为问候 | [原生路线] | [双窗节拍]、[沿途范围] |
| `threat` | `social:threat` | 2 | 桌面相遇、演示 | 任一方不允许威吓时跳过 | [社交时序] | [双窗节拍]、[场次结算] |
| `retreat` | `social:retreat` | 2 | 桌面相遇、演示 | 起步受阻改为原地警示 | [原生路线] | [双窗节拍]、[沿途范围] |
| `counter` | `social:counter` | 2 | 桌面相遇、演示 | 起步受阻改为原地警示 | [原生路线] | [双窗节拍]、[沿途范围] |
| `tease` | `social:tease` | 2 | 桌面相遇、演示 | 不熟悉时跳过 | [社交时序] | [双窗节拍]、[场次结算] |
| `chase` | `social:chase` | 2 | 桌面相遇、演示 | 起步受阻改为问候 | [原生路线] | [双窗节拍]、[沿途范围] |
| `fly` | `social:fly` | 2 | 桌面相遇、演示 | 起飞受阻改为问候 | [原生路线] | [双窗节拍]、[沿途范围] |
| `carry` | `social:carry` | 2 | 桌面相遇、演示 | 起飞受阻先复核伴飞，再改为问候 | [原生路线] | [双窗节拍]、[沿途范围] |

## 双宠专属键

共 26 项。旧清单见 [src/appearance/duetActions.json](https://github.com/Yui100901/ai-fairy/blob/feb4731b6108e03e9390e84771134d7dc2a5c6eb/src/appearance/duetActions.json)，当前定义见 [src/appearance/builtinActions.json](../src/appearance/builtinActions.json)。

| 旧键或剧名 | 规范标识 | 人数 | 入口 | 替代或跳过条件 | 保留控制器 | 回归用例 |
| --- | --- | --- | --- | --- | --- | --- |
| `duet-give` 递包裹 | `duet:give` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-open` 拆礼物 | `duet:open` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-photo` 拍照 | `duet:photo` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-wave` 挥手 | `duet:wave` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-rain` 被雨淋 | `duet:rain` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-umbrella` 撑伞 | `duet:umbrella` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-snack` 偷吃零食被抓住 | `duet:snack` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-startle` 被吓一跳 | `duet:startle` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-fold` 折纸飞机 | `duet:fold` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-launch` 放飞纸飞机 | `duet:launch` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-grind` 手摇磨咖啡 | `duet:grind` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-smell` 闻咖啡豆 | `duet:smell` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-light` 摄影师打光 | `duet:light` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-yawn` 哈欠连天 | `duet:yawn` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-doze` 原地小憩沉眠 | `duet:doze` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-bubbles` 吹泡泡 | `duet:bubbles` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-cube` 转魔方 | `duet:cube` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-violin` 拉小提琴 | `duet:violin` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-beat` 拍手鼓 | `duet:beat` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-dinner` 涮火锅 | `duet:dinner` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-flower` 凭空生花 | `duet:flower` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-shy` 害羞惊讶 | `duet:shy` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-work` 写代码 | `duet:work` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-stretch` 超大伸懒腰 | `duet:stretch` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-party` 放礼花筒 | `duet:party` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |
| `duet-lantern` 提灯照路 | `duet:lantern` | 1 角 | 演示、剧目选角 | 缺片段时不可确认为专属动作 | [剧目选角] | [专属片段] |

## 双宠剧目

共 16 项。旧清单见 [src/play/duets.ts](https://github.com/Yui100901/ai-fairy/blob/feb4731b6108e03e9390e84771134d7dc2a5c6eb/src/play/duets.ts)，当前定义见 [src/play/stories.json](../src/play/stories.json)。

| 旧键或剧名 | 规范标识 | 人数 | 入口 | 替代或跳过条件 | 保留控制器 | 回归用例 |
| --- | --- | --- | --- | --- | --- | --- |
| 包裹到了（0）`duet-give`、`duet-open` | `story:give-open` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 快看镜头（1）`duet-photo`、`duet-wave` | `story:photo-wave` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 挤一把小伞（2）`duet-rain`、`duet-umbrella` | `story:rain-umbrella` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 偷吃被发现（3）`duet-snack`、`duet-startle` | `story:snack-startle` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 你折，我来飞（4）`duet-fold`、`duet-launch` | `story:fold-launch` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 闻香而来（5）`duet-grind`、`duet-smell` | `story:grind-smell` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 搭个小影棚（6）`duet-light`、`duet-photo` | `story:light-photo` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 哈欠传过去了（7）`duet-yawn`、`duet-doze` | `story:yawn-doze` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 谁的泡泡更大（8）`duet-bubbles`、`duet-bubbles` | `story:bubbles-bubbles` | 2 | 双宠剧场、演示 | 通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 魔方竞速（9）`duet-cube`、`duet-cube` | `story:cube-cube` | 2 | 双宠剧场、演示 | 通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 桌边搭档（10）`duet-violin`、`duet-beat` | `story:violin-beat` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 一起吃火锅（11）`duet-dinner`、`duet-dinner` | `story:dinner-dinner` | 2 | 双宠剧场、演示 | 通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 藏着一朵花（12）`duet-flower`、`duet-shy` | `story:flower-shy` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 忙完伸个懒腰（13）`duet-work`、`duet-stretch` | `story:work-stretch` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 开箱礼花（14）`duet-party`、`duet-open` | `story:party-open` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |
| 提灯照路（15）`duet-lantern`、`duet-doze` | `story:lantern-doze` | 2 | 双宠剧场、演示 | 可换位时先换位，再用通用姿态与对白排练 | [取景校准] | [双宠剧场] |

## 如何复核

运行 `pnpm exec vitest run tests/action-migration.test.ts` 对照相同输入下的新结果。测试读[基线数据](../tests/support/action-baseline.json)，不启动旧控制器。标准动作的关联顺序和社交时长还分别取自基线的模型解析器和社交测试。

运行 `pnpm check:actions` 检查本文和当前目录。命令验证规范标识、入口、替代、角色槽位、分段和节拍。快捷玩法及剧目既能读取迁移前的字面量清单，也能读取迁移后的 JSON 目录。`pnpm check` 会在前端测试前运行该命令。

运行 `node scripts/action-migration-check.mjs --write` 重新生成本文。含原始提交的完整仓库可运行 `node scripts/read-action-baseline.mts` 逐项核对归档。仅在重建测试数据时追加 `--write`。浅克隆只需已提交的数据即可测试。

## 回滚演练

参考[野餐点心示例](action-catalog.md#用同一份配置核对小屋和桌面)及[三种档案的原生用例](../src-tauri/src/packs/catalog/shelf/patch/tests/picnic.rs)，分别准备干净档案和已有 v1、v2 测试档案。每轮只用 1 至 3 只精灵。记录候选提交、通过数、检查链接、跳过项和原因，手动 macOS 打包单列。

1. 导入自制角色包。比对原目录摘要，确认旧素材和旧键可读。记录实例位置、服务授权和伙伴关系。
2. 绑定单宠动作和双宠组合，发布前检查依赖。记录来源、动作 ID、修订号、绑定、角色和替代原因，保留上一份已验证的快照。
3. 在小屋静音预演，然后仅为指定实例启用规则。触发同一事件，确认只抽取一次并只结算一次。停用后重启，核对规则保持关闭。
4. 下架一个可移除的依赖，核对诊断中的来源和动作 ID。在「已下架的动作库」中恢复原来源的兼容版本，用原引用重新预演。同名副本可能有不同的来源编号。
5. 在「历史版本」选择上一份已验证的快照并确认切换，按相同条件检索并预演。确认旧引用仍可用，实例位置、服务授权和伙伴关系没有重置。
6. 演出中换装、切走窗口或让第三只退出。逐项检查窗口、道具、延迟语音与状态锁是否释放。

自动核对覆盖清单、角色、动作节拍和替代条件。真实屏幕、声音和资源恢复记录见 [Windows 验收工单](https://github.com/Yui100901/ai-fairy/issues/124)。

[形象解析]: ../src/appearance/packAdapter.ts
[内置绘制]: ../src/appearance/Fairy.tsx
[窗口交互]: ../src/pet/FloatingPet.tsx
[行为选择]: ../src/runtime/presenter.ts
[社交时序]: ../src/social/useLife.ts
[原生路线]: ../src-tauri/src/desktop/motion/native.rs
[剧目选角]: ../src/play/duets.ts
[取景校准]: ../src/play/DuetStage.tsx
[旧包兼容]: ../tests/pack-fixtures.test.ts
[基础姿态]: ../src/appearance/Fairy.test.tsx
[菜单]: ../src/pet/menu.test.tsx
[编组]: ../tests/groups.test.tsx
[行为触发]: ../src/studio/runtime.test.tsx
[双窗节拍]: ../src/social/scene.test.ts
[场次结算]: ../src-tauri/src/social/tests.rs
[沿途范围]: ../src-tauri/src/desktop/motion/path.rs
[专属片段]: ../src/appearance/duetCatalog.test.ts
[双宠剧场]: ../src/play/DuetStage.test.tsx
