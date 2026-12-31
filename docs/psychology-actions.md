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

多人表达需写明 `slots` 和按顺序的 `roles`，例如 `["initiator","responder"]`。旁观者用 `observer`，接力第三位用 `relay`。传纸团对应内置 `social:paper`。原生协调器掌握移动、角色和交接票据，单宠入口始终拒绝多人目标。自定义多人节目只供动作演示，角色、许可或交接记录缺失时保持安静。
