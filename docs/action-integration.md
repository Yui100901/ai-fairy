# 逐只动作与提醒的跨模块验收

[总单 #525](https://github.com/Yui100901/ai-fairy/issues/525) 的入口是「我的精灵 → 选择一只 → 动作」。这里记录四组可在隔离环境复验的行为。所有签收、阈值、心理抽取和轨迹使用原生实现。测试仅提供临时档案、合成角色包、虚拟窗口、动作事实、读数和时钟。界面用例验证输入和展示。现场设备与录屏单独保留。

## 1. 同一角色包与模板，两个实例

`core::roster::tests::cross_525_same_pack_and_preset_keep_private_traits_and_touch_after_reopening` 用同一工作台作品创建两个同名原件，分别复制同一模板。甲把勇敢度从 90 调为 20，另设耐心 7、生气 0.85、安抚 1，并关闭可选表现的机会。乙保留模板值。甲换装并开启网速条，调整名单顺序后重新打开档案和心理数据库。

- 同一摇晃事件的恐惧值分别为 50.7 和 23.4。两份设置仍指向各自的实例 ID，公共模板不变。
- 连戳间隔 300 毫秒，前六次均未锁定。第七次只有甲进入结算，合成抽样 0.849 命中生气，摸头一次安抚。乙没有消耗抽样。触摸模块的边界用例另外验证 0.85 不命中。
- `src/pet/gesture.test.tsx` 覆盖拖动和双击聊天。`src/pet/reactions.test.tsx` 及 `src/calendar/runtime.test.tsx` 覆盖窗口接收、旧修订与签收。它们独立检查用户指令和提醒路径，不依赖可选表现的随机数。

## 2. 工作确认、空闲、相遇与超限同时发生

`cross_525_work_occupancy_blocks_idle_and_encounter_but_another_original_can_accept` 在相同时间线上送入两只相邻精灵、空闲机会及内存读数。对照组产生一次相遇机会。工作确认占用甲时，相遇让位，甲的空闲请求返回忙碌且不抽签，乙对同一次越线只签收一次。原生确认按窗口和票据号复核。

`cross_525_alternate_preserves_a_busy_reason_but_untried_candidates_are_merged` 检查小屋实际收到的状态。首选受阻或拒收时保留其自身原因，候补记作送达，双方可查同一播报者。若首选直接成功，尚未尝试的目标显示合并播报。重复答复不能生成第二次提示。`src/reminders/dispatch.test.ts` 验证页面收到晚到结果时保留甲的工作提示，乙显示资源读数，旧清除票据无效。`src/psychology/phases.test.ts` 验证可选姿势不能替换等待确认文字。

## 3. 网络、资源采样与托盘

`cross_525_two_originals_share_sampler_with_reminders_and_tray_reconnect_never_replays` 使用原生 Hub 和提醒信箱，在缓存发布点注入合成读数。两个原件各订阅双向速率，共一份网络采样任务。资源提醒再订阅下载和内存后，总共三个订阅、两个来源任务。同一下载读数由两条规则分别判断，只有一条送达。切到托盘、断网、回到小屋并恢复高位读数后无假恢复和重复提示。关掉显示仍有一份内部订阅，两项任务继续。取消最后的提醒订阅后两项任务均清除。

`metrics::tests::three_pets_and_two_house_views_share_one_source_until_last_close_or_revocation` 另用暂停的时钟核对探针调用次数。`src/pet/NetworkStrip.test.tsx` 的两个合成原件各带两个临时分身，合计两次订阅，两次取消。临时分身不额外申请订阅。

## 4. 侧碰、重抓与网速条

[试抛回归](toss-checks.md) 使用五组输入、左右方向和三种模式，共 30 份同源轨迹。原生测试核对正式抛掷和试抛的接触点、终态。`tests/toss-plans.test.ts` 按同一套回执核对插值节点和终态，探头与即停没有落地提示。`src/pet/NetworkStrip.test.tsx` 将 30 份终点用于带分身窗口，逐行比较显示前后的实际命中蒙版，检查网速条可见且没有额外原生蒙版写入。

`src/pet/gravity.test.tsx` 检查重抓后忽略迟到侧碰，`src/social/useLife.test.tsx` 检查重抓修订，`src/pet/dock.test.tsx` 检查探头恢复和迟到定位。受限平台仍须实际验证屏边坐标、混合缩放、托盘恢复和点透。

## 子单与交付索引

| 子单 | 可复核的提交与 PR | 相关说明 |
| --- | --- | --- |
| #526 | #585、#561 | 六类入口、逐项编辑与复制 |
| #527、#528、#529 | #599、#612、#603、#616、#635、#617、#629 | [心理配方](psychology.md)、[触摸](touch-ecology.md) |
| #530、#531、#532 | #598、#621、#608、#618、#631 | [伙伴](psychology-social.md)、[工作](work-status.md)、[诊断](psychology-engine.md) |
| #533、#534 | #562、#639 | [日历与提醒](calendar.md) |
| #535、#536 | #564、#640 | [共享采样](local-metrics.md)、[网速](network-strip.md) |
| #537、#538 | #646、#651 | [持续超限与设备能力](local-metrics.md) |
| #539、#540 | #563、#649 | [试抛与碰撞](toss-checks.md) |

## 复验与限制

从仓库根目录运行下列命令。首条检查 [#574 的归属与回执约定](architecture.md#执行权与回执)，新增用例沿用已有协议，测试注入点只在测试构建编译。

```sh
pnpm check:architecture
cargo test --locked --manifest-path src-tauri/Cargo.toml --bin ai-fairy -- cross_525 reminders::monitor metrics:: desktop::motion::toss
pnpm exec vitest run --maxWorkers=1 --testTimeout=30000 src/reminders src/metrics src/calendar src/pet/NetworkStrip.test.tsx src/pet/gesture.test.tsx src/pet/gravity.test.tsx src/pet/dock.test.tsx src/pet/reactions.test.tsx src/social/useLife.test.tsx src/psychology/phases.test.ts src/psychology/idle.test.ts tests/toss-plans.test.ts
```

上述次数是合成负载下的行为断言。耗时分布、内存峰值、系统被挂起时的实际回调、真实全屏或录音、系统音色、跨屏碰撞、硬件热插拔和渲染帧率需另测。Windows 和 macOS 的 GPU、显存、物理磁盘忙时仍按能力表显示不支持。现场计划沿用 #356、#193、#364、#365、#366，正式素材和演示不入库。
