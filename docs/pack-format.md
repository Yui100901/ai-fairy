# AI Fairy 角色包作者指南

一个角色包是一个普通文件夹。根目录只用一份主清单 `manifest.json` 描述公开资源。安装后可以给多只独立精灵使用，角色包本身没有精灵身份、私人资料、对话服务配置或联网授权。

抓点、道具和可选的提起分层见[局部热区与分层示例](layered-interactions.md)。

## 从一张图开始

准备一张自己有权使用的透明图 `portrait.png`。在同一目录保存以下两份 UTF-8 JSON。主清单 `manifest.json` 写成

```json
{
  "format": "ai-fairy",
  "schemaVersion": 3,
  "name": "泡泡",
  "appearance": "appearance.json"
}
```

形象文件 `appearance.json` 写成

```json
{
  "assets": { "rest": { "type": "image", "src": "portrait.png" } },
  "actions": { "idle": ["rest"] }
}
```

在桌面版的“本地形象”点击“选择 manifest.json”或“选择文件夹”。预览待机和常用动作，检查名称、素材、热区、台词数量、模板和容量。动作音轨要主动勾选才试听。选择“仅安装”会保留本地副本，当前精灵不变。“导入并选用”还会选中副本，保存设置后才换装。预览后修改了引用文件，需要取消并重新预览。同名副本可并存，请用编号区分。

无需自行准备媒体时，可在仓库根目录用 Node.js 24 运行以下命令。每次会在系统临时目录创建一个独立文件夹，输出路径。也可以在末尾指定已有的仓库外目录。示例使用本地合成图片和静音 PCM，无需账号或联网。

```sh
node scripts/generate-test-pack.mjs --minimal
node scripts/generate-test-pack.mjs --full
node scripts/generate-test-pack.mjs --behavior
```

不带选项会生成一个带静图、12 帧动画、热区和海报的当前版示例。`--lines`、`--persona`、`--behavior` 可独立组合，搭配 `--minimal` 使用单图，`--full` 在混合动作基础上添加全部模块。

## 扩充为完整包

沿用上面的单图和形象文件。主清单可改成

```json
{
  "format": "ai-fairy",
  "schemaVersion": 3,
  "name": "泡泡",
  "author": "云朵",
  "description": "一起看云的伙伴",
  "appearance": "appearance.json",
  "lines": "lines.json",
  "persona": "persona.json",
  "behavior": "behavior.json"
}
```

再将下文的三个示例分别保存为对应文件即可。可单独省略任何可选模块，只有行为指定 `lineIds` 时才必须提供台词。省略台词后若保留行为，请一并删除 `lineIds`。即使同一目录已有同名文件，未声明的模块也不会生效。

### v3 自定义动作

在上面的主清单中按需加上 `"actionLibrary": "actions.json"` 和 `"actionBindings": "bindings.json"`。两个模块都可以省略，路径相对于主清单。动作库按[动作协议](action-protocol.md)编写。绑定用原子动作的完整 ID 作键。只在绑定中引用的精灵图也会随角色安装和导出。

#### 试装野餐伙伴

在空文件夹放入[主清单](../schemas/picnic/manifest.json)与[动作库](../schemas/picnic/actions.json)，再从下表任选一行，将该行的两个 JSON 文件和所需媒体放入同一文件夹。四份 JSON 应直接并排放置。每个形象各用一个文件夹。

| 形象 | appearance.json | bindings.json | 需准备的本地素材 |
| --- | --- | --- | --- |
| 精灵图 | [二维形象](../schemas/picnic/2d/appearance.json) | [帧与坐标](../schemas/picnic/2d/bindings.json) | 在仓库根目录运行 `node scripts/generate-test-pack.mjs`，只从输出目录复制 `portrait.png` 和 `sheet.png`。示例用 4 列 3 行、每帧 256 像素见方、每秒 12 帧的弹跳图验证动作切换 |
| GLB | [模型声明](../schemas/picnic/glb/appearance.json) | [片段与节点](../schemas/picnic/glb/bindings.json) | 自制或获准使用的 `actor.glb`，片段 0 至少 1.3 秒，当前场景中只有一个叫 `hand` 的节点 |
| VRM | [模型声明](../schemas/picnic/vrm/appearance.json) | [片段与骨骼](../schemas/picnic/vrm/bindings.json) | 自制或获准使用的 `actor.vrm`，VRM 1.0，含至少 1.3 秒的片段 0 和 `rightHand` 人形骨骼 |

在「本地形象」选这个目录的 `manifest.json`，确认安装，给精灵保存新形象。在小屋选对应来源的「单宠点心」试演。每份安装副本有自己的来源编号，精灵设置和快捷入口按编号区分。想让三种形象共用同一来源，可[单独导入动作库](action-catalog.md#用同一份配置核对小屋和桌面)。

示例的 `picnic:bite` 时长 1200 毫秒。动作标记 `release` 和 `catch` 位于第 400 和 800 毫秒。二维绑定把它们对齐到原图的第 333、667 毫秒，模型绑定则从原片段第 100 毫秒开始，两个接点位于第 500、900 毫秒。替换图片或模型后，请按实际尺寸、片段长度和可用节点一起改绑定。没有动画的模型无法使用片段 0。

每个动作可选 1 至 16 个候选。每项二选一，`asset` 引用声明的二维素材键，`clip` 是本模型从 0 开始的动画索引。权重为 1 至 1000 的整数，默认 1。模式可用 `once`、`loop`、`hold`，默认 `once`。帧范围包括首尾帧，视频和模型按 `inMs` 含起点、`outMs` 不含终点裁剪。标记以原素材毫秒计时，最多 64 个且时间严格递增。精灵图的接点坐标均为 0 到 1，模型使用 `node` 或 VRM 的 `bone`。静图和视频没有精确接点。

形象库、工作台、第三方转换和单宠封装统一写出 v3。已有 v2 包导入时在内存中转换，保留源目录、已安装角色 ID 和绑定。请求其他版本时会停止导出并提示使用 v3。无动作扩展时省略相应字段。含模型的整包仍受既有分享限制。

### 主清单和路径

| 字段 | 约束 |
| --- | --- |
| `format`、`schemaVersion` | 固定为字符串 `"ai-fairy"` 和整数 `3`。历史来源兼容读取整数 `2`。安装索引、实例档案、独立动作库及台词库各自维护版本号 |
| `name` | 必填，1–96 个有效字符 |
| `appearance` | 必填，指向形象 JSON |
| `lines`、`persona`、`behavior` | 可选，分别指向台词库、公开人设、行为 JSON |
| `actionLibrary`、`actionBindings` | 仅 v3 可选，分别指向动作库、素材绑定 JSON。v2 拒绝这两个字段 |
| `author`、`license`、`attribution` | 作者、许可、补充署名，分别可省略，提供时为 1–96 个字符 |
| `description` | 可选说明文字，1–500 个字符，可换行 |

模块文件名由作者选择，使用 `.json` 后缀。每个路径以**声明它的文件所在目录**为起点。例如 `appearance` 写 `art/look.json`，其资产 `src` 写 `idle.webp`，实际文件是 `art/idle.webp`。台词库 `text/dialogue.json` 写 `audio` 为 `voices/hello.wav`，实际文件是 `text/voices/hello.wav`。禁止路径回退、重复引用同一模块、循环引用或在模块中包含其他模块。

编辑器可分别关联 [主清单](manifest.schema.json)、[形象](appearance.schema.json)、[台词库](lines.schema.json)、[公开人设](persona.schema.json)、[行为](behavior.schema.json) 的 JSON Schema。文件本身不写 `$schema`。Schema 检查单文件结构、类型、枚举和范围。导入器还会核对重复键、整数写法、UTF-8 字节数、模块之间的引用、素材与帧几何、区域边界、文件内容和总容量。

## 形象模块

单个模型不需要清单。[从 GLB 或 VRM 开始](model-guide.md)包含可直接复用的混合包示例。各字段见 [GLB 与 VRM 约定](model-format.md)。只提供模型时可以同时省略 assets 和 actions。

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `model` | 有三维形象时 | 一个自包含的 GLB 或 VRM 1.0 模型，文件上限 64 MiB，另有[解析预算](model-validation.md) |
| `preferred` | 否 | 作者首选 `2d` 或 `3d`，不可用时跳过。模型封面不算独立二维形象 |
| `poster` | 否 | 整包静态备选图的相对路径。视频为唯一待机时建议提供 |
| `regions` | 否 | 最多两个矩形，`head`、`body` 各一次。以左上角为原点，用 0 至 1 的比例坐标。宽高为正，右边和底边不得越界。省略时使用默认交互区 |
| `assets` | 有二维形象时 | 1 至 256 个媒体定义。编号匹配 `^[A-Za-z0-9_-]{1,64}$`，区分大小写。保留字见 Schema 的 `assetId` |
| `actions` | 有二维形象时 | 至少定义 `idle`。每个动作列出 1 至 256 个已声明编号，单项也使用数组。不得填写文件路径 |

所有对象只接受约定字段。可选字段不用时直接省略。未知动作、悬空引用、空数组和重复对象键会阻止导入。重复候选保留首次出现的顺序。未引用的定义仍要通过结构、路径和大小检查，预览给出提示，安装时跳过。

### 媒体定义

每项都要有 `type` 和 `src`。所有路径相对于形象模块所在目录，子目录用 `/` 分隔。

| type | 必填参数 | 可选参数 |
| --- | --- | --- |
| `image` | PNG 或 WebP 图片 | `audio` 指向只含 Opus 或 Vorbis 音轨的 WebM |
| `spritesheet` | PNG 或 WebP 规则网格，正整数 `frameWidth`、`frameHeight`、`columns`、`rows`、`frameCount` 以及数值 `fps` | 同上 |
| `video` | 单路透明 VP8 或 VP9 WebM，可内含 Opus 或 Vorbis 音轨 | `poster` 指向专属 PNG 或 WebP 备选图 |

精灵图须满足整图宽度等于单帧宽度乘列数，高度等于单帧高度乘行数。按从左到右、从上到下的顺序取前 `frameCount` 格。允许末行留空。总帧数不能超过格数或 4096。帧率从 1 到 60，可使用小数。先裁切再按比例缩至最长边 384 像素以内，每 6 帧组成一张横向分片，单独保存首帧。

### 双宠专属动作

二维形象可以在 `appearance.actions` 添加 [双宠动作表](../src/appearance/duetActions.json) 中的编号。每一项仍指向本包的资产编号数组。图中同一动作有多个候选时，可在形象预览的「预览动作 → 双宠动作」逐个查看。三维动画映射、台词和行为预设仍限于原有 15 种标准动作。

```json
{
  "idle": ["rest"],
  "playing": ["ball"],
  "duet-give": ["parcel"],
  "duet-wave": ["waveLeft", "waveRight"]
}
```

这里列出的是动作字段的内容，需要先在 `assets` 声明所引用的媒体。常用搭配有递包裹和拆礼物（`duet-give`、`duet-open`）、拍照和挥手（`duet-photo`、`duet-wave`）、淋雨和撑伞（`duet-rain`、`duet-umbrella`）、偷吃和惊讶（`duet-snack`、`duet-startle`）。请使用支持双宠动作的版本重新导入，旧版会拒绝不认识的动作名。

AboutMe 用动画 ID 精确匹配动作表里的中文别名，可带 `点击回应-` 前缀。「吃喝」和「玩耍」下的「偷吃零食被抓住」均可用于偷吃。分类或部分字相同不会被认作同一剧情。标准动作仍按原规则独立选择，可共用同一资产。主清单优先，遇到同包重复 ID 时只用第一次声明。未能命中任何动作的条目跳过并提示数量，所有原始媒体依旧要通过路径、容量和帧参数检查。

开发时使用 `exactDuet(packId, action, settings)` 查询当前形象是否有专属二维素材。明确选择三维、未配对应动作或候选为空时，使用该精灵的普通姿势。不能只看原生计划有无候选，因为缺少专属动作时可能返回待机图。

### 动作与回退

优先使用同名动作。未定义时按下表从左到右找第一个**已定义**的动作，不递归查找。均缺失就播放 `idle`。

| 请求动作 | 依次尝试 |
| --- | --- |
| `idle` 待机 | 必填 |
| `touched` 触摸、`playing` 玩耍、`done` 完成、`restored` 额度恢复 | `happy` → `playing` → `touched` |
| `happy` 开心 | `touched` → `playing` |
| `dragging` 拖动 | `moving` → `touched` |
| `moving` 移动 | `dragging` |
| `sleep` 睡眠、`low` 低额度、`empty` 额度耗尽 | `tired` → `sleep` |
| `tired` 疲惫 | `sleep` |
| `thinking` 思考 | `listening` → `talking` |
| `listening` 聆听、`talking` 说话 | `thinking` |

每只精灵分别记住上次选择。进入动作时随机选一个候选循环播放，有其他候选时避开上次选中的那一项。缩放或暂时隐藏保持当前选择。预览可手选具体项。

- 视频逐帧检查透明度，最多绘制 24 FPS。减少动态效果、解码失败、画面不透明、完全透明或超时时，依次尝试专属海报、整包海报、待机池首个非视频候选的静态图、内置形象。
- 动画只缓冲当前与下一分片。缺片或减少动态效果时回到首帧。图片本身损坏时还可尝试整包海报、待机图和内置形象。
- 小屋主动勾选试听才加载音轨。音轨播放失败保留画面。浮窗只能读取本只精灵绑定的画面。离屏、隐藏或卸载时停止播放并释放解码资源。

## 台词库格式

`lines.json` 可以随包分享，也可以从工作台单独导入和导出。共享文件里只有库名和台词数组。最小可用例子包含一句摸头台词。

```json
{
  "name": "泡泡的问候",
  "lines": [{
    "id": "hello",
    "scene": "head",
    "text": "再摸一下！",
    "priority": 10,
    "weight": 1,
    "cooldown": 15,
    "voice": "silent"
  }]
}
```

| 字段 | 约束 |
| --- | --- |
| `name`、`lines` | 1–48 字符的库名、1–256 句台词 |
| `id` | 库内唯一，1–64 个 ASCII 字母、数字、下划线或连字符 |
| `scene` | `summon` 召唤、`head` 摸头、`idle` 空闲、`play` 玩耍、`land` 落地 |
| `stage` | 可选的[互动阶段编号](studio.md#互动台词)，需与场景匹配 |
| `hotspot` | 可选的触摸热区编号，格式与 `id` 相同。限摸头、身体触摸与情绪互动 |
| `text` | 1–200 字符的可见正文，支持换行 |
| `action` | 可省略。支持 15 个标准动作键，或 `来源ID/命名空间:动作` 引用，如 `picnic/picnic:bite`。运行时仅接受开放 `rule` 入口的单宠身体原子。引用失效时保留编号，句子使用场景默认表现 |
| `priority`、`weight`、`cooldown` | 分别为 0–100、1–100、0–3600 的整数。先排除冷却中的句子，在匹配条件最具体的候选中取最高优先级，再按同级权重随机。冷却单位为秒 |
| `voice` | `silent` 仅文字、`audio` 仅原音、`tts` 仅 TTS、`preferAudio` 优先原音、`preferTts` 优先 TTS |
| `audio` | 可省略。相对库目录的 WAV 或 MP3 文件，最多 8 MiB、600 秒。与形象动作关联的 WebM 音轨分开管理 |

仅允许表中字段。可选字段不用时直接省略，不填空值或 `null`。拒绝外部链接、路径越界、符号链接、脚本与未声明的配置。单份 JSON 上限 1 MiB。形象与台词素材合用角色包容量。独立库存储另限 256 个库、共 256 MiB，临时音频限 256 段、共 256 MiB。安装或另存时只复制被引用的媒体，同一库内重复内容只保存一次。

要携带原音，给该句添加 `audio` 路径并选择 `audio` 或 `preferAudio` 等模式。语音文件中的媒体标签也可能被带出，分享前请自行核对。TTS 使用接收方的本机配置与授权，不会自动授予联网权限。

## 公开人设

`persona.json` 中至少填写一个有效文本字段。所有字段分别可选，空白、`null`、未知字段和超长值会阻止导入。

```json
{
  "address": "朋友",
  "relationship": "一起看云的伙伴",
  "personality": "好奇",
  "style": "简短自然",
  "boundaries": "不用命令语气",
  "instructions": "喜欢观察天气",
  "examples": "窗外有朵云像棉花糖。"
}
```

称呼 `address` 最长 64 字，关系 `relationship` 最长 128 字。性格 `personality`、表达风格 `style`、边界 `boundaries` 各 500 字。指令 `instructions`、示例 `examples` 各 1000 字。仅放适合公开分享的文字。导入和换装不会覆盖精灵已有的私人人设或记忆。

## 声明式行为

`behavior.json` 至少提供一项有效预设。这个例子只指定摸头响应和空闲间隔。最小形象没有专属触摸素材，按上表回退到待机。

```json
{
  "idleSeconds": 90,
  "events": {
    "head": { "enabled": true, "action": "touched", "lineIds": ["hello"], "cooldown": 10 }
  }
}
```

| 字段 | 缺省与范围 |
| --- | --- |
| `idleSeconds` | 空闲间隔，默认 90 秒，整数 10–3600 秒，0 关闭 |
| `events` | 场景规则表，键可选 `summon`、`head`、`idle`、`play`、`land`，至少一个非空规则 |
| `enabled` | 布尔值，默认开启。关闭仅停止该场景的自定义响应 |
| `action` | 15 个标准动作之一。指定后优先使用，否则依次取台词动作、场景默认动作 |
| `cooldown` | 事件级冷却，默认 0，整数 0–3600 秒，和句子冷却分别计算 |
| `lineIds` | 1–256 个不同的台词 ID，必须在同一包的台词库中存在且场景相同。省略时按场景选句，无可用库时可仅播放动作 |

预设只描述响应，不执行脚本、授予权限或发起模型请求。实例设置逐项优先于包内预设，包内未设的项目沿用应用默认值。

## 可选心理配方附件

原生 v2 和 v3 角色包可在 `manifest.json` 同目录附带一个 `psychology.json`。主清单格式保持原样，不要向清单添加 `psychology` 键。附件上限为 128 KiB，采用[公开配方协议](psychology.schema.json)，可从[慢热样例](../schemas/psychology/slow-warmup.json)开始。版本不支持、引用无效或带本地设置时，整个新包的预检失败，已安装版本不受影响。

换装预览显示配方编号、修订和声明的动作来源与主版本。安装和换装仅保留附件，不会修改精灵性格或授予互动权限。导出角色作品时，只有显式选择的公开配方才会写入附件。默认导出和独立程序均跳过该附件。个人微调、伙伴关系、心理状态、跟踪记录与授权不属于公开配方。

## 文件与容量边界

- 清单采用严格 UTF-8 JSON，单文件不超过 1 MiB。拒绝注释、尾逗号、外链、可执行配置和远程资源。目录扫描上限为 16,384 个条目，包内不要放脚本、可执行文件或链接。
- 媒体相对路径最多 1024 个 UTF-8 字节。逐级检查并拒绝空路径段、盘符、反斜杠、上级目录、设备名、控制字符、符号链接和 Windows 重解析点。
- 图片核对扩展名与文件头，单文件最多 32 MiB，单边最多 16,384 像素，展开预算 384 MiB。
- WebM 单文件及分轨后每轨最多 16 MiB，视频最长边 1920 像素，总像素不超过 1920 × 1080，时长上限 120 秒，每轨最多 7200 个数据块。详见[视频兼容说明](video-packs.md)。
- 整包引用的主清单、模块、源媒体与语音按路径去重后合计最多 256 MiB。安装副本按处理后的媒体计费，所有副本合计最多 256 MiB、256 份。容量不足时保留预览，由用户决定清理哪一份。

## 安装、重命名和导出

- [导入器](../src-tauri/src/packs/importers)把输入转成统一的 [PackSpec](../src-tauri/src/packs/spec.rs)。[归一化](../src-tauri/src/packs/normalize.rs)在临时目录生成图片、动画分片、分离的 WebM 轨道与引用的语音。按内容、类型、帧参数、附加音轨和海报去重。确认时复核已读取的源文件并发布独立安装副本，取消不发布。
- [安装库](../src-tauri/src/packs/store.rs)使用当前档案下的 `packs-v2/pack-<随机编号>/`。`installation.json` 是内部索引。编辑和播放只读取当前安装格式，不提供旧档案或旧安装缓存的迁移。安装成功后可以移走源目录。
- “本地形象”中选择副本后可重命名。输入 1–96 字，保存后立即更新所有引用该副本的地方。精灵昵称和原始文件保持不变。当前、上次形象和作品、台词等引用会影响清理，详见[资源管理](resources.md)。
- 含三维模型的形象不支持直接导出角色包，混合包也受此限制。可以单独导出获准分享的台词库。
- 其他已安装形象在“导出角色包”前查看分享清单。可选择原配、另设的默认库或不含台词，也可分别去掉公开人设和行为。移除被引用的台词时请修改规则或取消分享行为。需要另选台词或制作模板，可在[精灵工作台](studio.md)组合。内置绘制形象没有可分发媒体，先导入自己的图片或角色包。
- [导出器](../src-tauri/src/packs/export.rs)只取已安装的形象与选定的公开内容。图片保留安装后的分辨率，动画按播放顺序拼回精灵图，视频和对应音轨重新封装为 WebM。输出不读取私库，不附带本机路径、身份、模型、授权、凭据或记忆。先在临时目录复核，再发布为新目录 `AI-Fairy-…`。请将整个文件夹一起分发，保留原始高分辨率素材并核对分发权限。

## 导入转换

停止导入旧原生 `fairy.json` v1。请选择 `manifest.json`，或请作者提供新版角色包。不会自动读取相邻的 `fairy.lines.json`，仍可从独立台词库入口选取该文件。已安装的形象、绑定与台词不受影响。其他输入进入同一安装流程，导出均使用本指南的主清单。源文件不会被改写。

| 输入 | 适合的场景 | AI Fairy 的处理 |
| --- | --- | --- |
| 单个 PNG / WebP | 快速换装 | 把一张图绑定到待机。只读取所选文件 |
| [CrossPet](https://github.com/lokicorvus/crosspet/blob/main/docs/自定义角色.md) | 已按姿态命名的图片集 | 读取 `character.json` 和最多 14 个固定 WebP 文件名。保留姿态，忽略软件绑定、脚本声明与复杂变体策略 |
| [AboutMe](https://github.com/hunmer/aboutme-pets) | 已有分帧参数、分类和热区的精灵图 | 读取 `manifest.json`，合并可选 `actions.json`。优先匹配待机与移动字段，再按名称和分类映射。同一动作按清单顺序保留候选，重复动画编号取首次出现 |
| [dsh-pet](https://github.com/PC2005-cloud/dsh-pet/blob/main/CONFIG.md) | 透明视频，按状态或事件切换候选 | 导入同前缀的配置和动画目录，保留多个视频候选和可用海报。[事件映射表](video-packs.md)列出具体档位 |

目录优先检查 `manifest.json`。带原生标记时严格按当前格式读取，错误会阻止导入。没有原生标记、含 `animations` 的同名清单按 AboutMe 解析。目录没有主清单才依次尝试 `character.json`、`pets.json` 和单一 `*-config.json`。直接选取旧主清单会提示更换文件，不会自动导入相邻角色。AboutMe 单角色索引自动定位子目录，多角色索引会提示选择具体子目录。多个视频配置共存时通过“选择视频配置”指定。运行 `node scripts/generate-test-pack.mjs --aboutme` 可生成 AboutMe 样本。

## 常见错误与验证

- `manifest.json · appearance` 通常表示漏写指针、模块不存在、路径越界或文件内容有误。逐级检查声明处和目标文件。
- `appearance.actions.idle` 需要一个非空数组。`appearance.assets` 报错时检查资产编号、文件头和帧参数。
- `behavior.events.head.lineIds[0]` 表示第一个摸头候选失效。检查拼写、场景与实际选择的台词库，或移除候选限制。
- `persona`、`petId` 或服务字段报错时，请只保留表内的公开字段。未使用的可选模块直接省略，不写空字符串或空对象。
- 提示源文件变化时取消并重新预览。目标目录不可写或空间不足时，选择可写目录或先清理无引用的副本。

在仓库根目录可运行 `cargo test --locked --manifest-path src-tauri/Cargo.toml --all-targets packs::` 和 `pnpm exec vitest run src/appearance src/wardrobe`。自动化覆盖合成输入、可选模块组合和导出重导。真实文件选择器、系统 WebView 的透明视频及音轨仍需各平台桌面实测。
