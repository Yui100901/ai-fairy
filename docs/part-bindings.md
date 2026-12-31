# 角色包 v3 的部位、位置和反馈

在 `manifest.json` 标明 `"schemaVersion": 3`。在它引用的形象文件中，`interactions` 与原有的 `hotspots` 并列，四组子项都可省略。旧角色包无需修改。v2 读取器仍拒绝这个新字段。

以下是可用于一张透明立绘的完整 `appearance.json`。将 `idle.png` 放在同一目录，根据角色调整坐标。耳朵按角色自己的左右命名。正面朝向观察者的左耳通常在画面右侧。

```json
{
  "assets": { "a": { "type": "image", "src": "idle.png" } },
  "actions": { "idle": ["a"] },
  "hotspots": [
    {
      "id": "ear-front", "action": "core:idle", "base": "head",
      "shape": "ellipse", "x": 0.65, "y": 0.09, "width": 0.18, "height": 0.20,
      "priority": 5, "accepts": ["touch"]
    }
  ],
  "interactions": {
    "zones": { "ear-front": "ear-left" },
    "rules": [
      {
        "id": "ear-greeting", "partId": "ear-left", "gesture": "tap",
        "line": "咦，你碰到我耳朵啦。", "emotion": "curiosity",
        "cooldownMs": 1800
      },
      { "id": "skip-hold", "partId": "ear-left", "gesture": "hold", "disabled": true }
    ]
  }
}
```

## 标定与动作的区别

- `hotspots[].action` 指定区域所在的原始姿势。帧段端点是原图集中的零基绝对帧号，需要同时填写。不能把待机图的位置直接用于其他动作。
- `interactions.zones` 把一个具体热区的编号映射到可复用的部位。多张图上的区域编号必须不同，部位编号可以相同。原编号保留给旧台词和抓点使用。
- `interactions.spatial` 将模型节点、骨骼或局部体积映射到相同的 `partId`。参见[三维标定](spatial-parts.md)。`index:0` 是所选场景中原始 glTF 节点 0，不是渲染器分配的对象编号。节点重名时可使用索引。根节点必须配体积。二维和三维各最多 64 个区域，区域编号在本形象内唯一。
- `interactions.rules[].action` 才是触摸后的回应。可填写 `core:happy` 等标准动作或作者通过 `actionBindings` 声明的本形象动作编号。二维和模型可以将同一个动作绑定到各自的素材。没有专属素材时可以只写文本。

## 自定义部位

内置 `head`、`crown`、`body`、`chest`、`tail`、`bag`、`prop`，以及成对的 `cheek`、`ear`、`horn`、`arm`、`hand`、`leg`、`foot`、`wing` 加 `-left` 或 `-right`。左右手的父级是同侧手臂，脚的父级是同侧腿。

特殊造型可以只使用自己的编号。需要中文名、父级或配对时，在 `interactions.parts` 中声明，最多 64 项。自定义部位不能替换标准编号。父级必须存在、同属头或身，不得成环。左右配对须互相引用。

```json
[
  { "id": "antenna-left", "name": "左触角", "base": "head", "parent": "head", "opposite": "antenna-right" },
  { "id": "antenna-right", "name": "右触角", "base": "head", "parent": "head", "opposite": "antenna-left" }
]
```

## 规则和隐私

每条规则由唯一的 `id`、`partId` 和 `gesture` 标识。支持 `tap`、`double`、`hold`、`stroke`、`tickle`、`repeat`、`grip`、`release`、`prop`。部位和区域编号使用 1–64 个英文字母、数字、短横线或下划线。

最多 128 条规则。`stage` 和 `whenEmotion` 是条件，`emotion` 是回应。`priority` 为 0–255，`weight` 为 1–1000，`cooldownMs` 为 0–3600000 毫秒。可用 `line` 提供 1–140 字短句，或 `lineId` 引用台词编号，不可同时使用。显式禁用的规则不应携带任何回应。完整字段见[形象格式](appearance.schema.json)。

这个模块只提供作者选择公开的声明。不要放入服务地址、凭证、授权、个人历史、关系分值、未确认建议或人工锁定状态。公开文字会随角色包分享。已有模型的再分发许可检查保持有效。
