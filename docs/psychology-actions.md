# 从意图到表现

完整配方可以用这两个动作表达“休息”。

```json
{
  "format": "ai-fairy-psychology",
  "version": 1,
  "id": "nap",
  "revision": 1,
  "dependencies": [{"sourceId":"builtin","major":1,"actions":["core:tired","core:sleep"]}],
  "intents": [{"id":"rest","on":"pet.idle","weight":1,"expression":"rest"}],
  "expressions": [{
    "id":"rest",
    "variants":[
      {"sourceId":"builtin","actionId":"core:tired","weight":1,"allowFallback":false},
      {"sourceId":"builtin","actionId":"core:sleep","weight":2,"allowFallback":true,"interrupt":"whenIdle"}
    ]
  }]
}
```

`prepareExpressions` 在小屋内查询开放 `rule`、槽位为一的已发布动作。目录全局修订、来源修订和依赖主版本分别核验。使用工作台或独立库时，依赖列表须包含该来源的动作编号。更名、下架或换装时，未执行的计划作废。对于同一意图，多个变体落到相同目标后只保留第一份。可选的 `intensityMin` 与 `intensityMax` 使用 0–100，`lineTag` 只引用现有台词编号。默认 `yield` 让位给正在占用身体的交互，`whenIdle` 还要求没有旧表现。

检查结果包括请求、最终来源与动作、替代链和失败码。常见失败包括 `entry-unavailable`（入口停用或未发布）、`dependency-version`（依赖版本变化）、`fallback-denied`（未授权替代）、`missing-marker`（缺少必要接点）和 `catalog-revision`（素材已变更）。使用统一的素材解析器和单宠时间线。只有展示器确认起播才开始动作冷却，只有正常完播才结算收益。组合内已有台词时跳过外部台词与语音。

多人表达需写明 `slots` 和按顺序的 `roles`，例如 `["initiator","responder"]`。旁观者用 `observer`，接力第三位用 `relay`。传纸团对应内置 `social:paper`。原生协调器掌握移动、角色和交接票据，单宠入口始终拒绝多人目标。自定义组合可以在舞台演示。只有明确绑定受支持的节目并通过本地校验，才可替换相应角色的表现。角色、许可或交接记录缺失时保持安静。详见[伙伴互动与可编辑示例](psychology-social.md)。

## 空闲机会和回执

基础空闲秒数为 0 时所有空闲机会关闭。启用心理模块后，秒数与已发布规则的毫秒等待时间分别除以同一个活跃倍率，再限制到 10 秒至 1 小时。原始值保留在档案里。默认倍率由活泼和外向按 8 比 2 计算，固定倍率直接使用。90 秒按 0.75 和 1.5 倍分别等待 120 和 60 秒。

已有单宠规则继续限制同一场景的候选范围，条件、等待和优先级先筛选，再用一次随机数决定是否安静以及具体表现。分身自由模式每次只轮到一员，同步模式共用一个时钟。启用心理系统后，原有的分身随机动作计时器暂停。窗口收到动作不计成功，画布首次确认非占位画面才回报起播。失焦、换装、隐藏、用户交互等导致本次表现被取消时不结算完整收益。
