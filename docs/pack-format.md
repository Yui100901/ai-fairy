# AI Fairy 原生角色包 v1

一个角色用一个普通文件夹分发。根目录放 `fairy.json`，其余文件按作者习惯命名。只做一张图时直接用“选择图片”即可。想把静图、精灵图和视频放到同一只精灵上，或让一次摸头有多种回应时，使用本规范。

## 从一张图开始

将下面的清单保存为 UTF-8 文本 `fairy.json`，把有权使用的透明背景图片 `idle.webp` 放在同一目录。

```json
{
  "schemaVersion": 1,
  "name": "云朵",
  "assets": {
    "rest": { "type": "image", "src": "idle.webp" }
  },
  "actions": { "idle": ["rest"] }
}
```

1. 在精灵小屋打开目标精灵的设置，进入“本地形象”。选择 `fairy.json` 或整个角色文件夹。压缩包先在仓库外解压。
2. 预览待机和想检查的动作。下拉列表标出原生候选数或“自动回退”。有多个候选时可逐项切换，可叠加已声明的热区。音轨默认静音。
3. 选择“导入并选用”，再保存设置。新版和旧版可以同时保留。要更新某一只精灵，重新导入并只保存这只精灵的选择。

在源码仓库根目录运行 `node scripts/generate-test-pack.mjs --fairy` 可直接试用自带示例。它在系统临时目录创建一个独立文件夹并打印路径，内含两种素材、三个动作和两个热区。也可在命令末尾指定已存在的仓库外输出目录。去掉 `--fairy` 仍生成 AboutMe 样本。

## 重命名和导出本地形象

1. 在桌面版精灵设置中展开“本地形象”，从“已导入”选择要管理的副本。内置的代码绘制形象不在这份列表中。
2. 点击“重命名”，输入 1 至 96 个字符，按回车或点击“保存名称”。改名立即生效，所有使用这份副本的精灵都会看到新形象名。精灵昵称、账号、已选形象、撤销记录和原文件保持不变。允许同名，请用编号区分。
3. 点击“导出角色包”，在系统目录选择器中选一个父目录。系统会新建带随机后缀的 `AI-Fairy-…` 文件夹，重复导出不覆盖已有文件。取消选择不会写入。复制或分享时请带上整个目录，并确认有权分发其中的媒体。
4. 在目标设备上选择该目录或其中的 `fairy.json` 即可预览并重新导入。导出相同形象再导入会得到独立副本。

导出的数据来自已安装副本。支持单图、CrossPet、AboutMe、dsh-pet 和原生包。导出时将分片按播放顺序拼回精灵图，保留帧数、帧率和多个动作候选，将视频与对应音轨重新封装为 WebM，保留静图和精灵图的独立音轨、海报、热区和署名。不会附带账号、对话、语音偏好、绑定、原文件路径或其他目录内容。普通导出优先选择本机为此形象设置的默认库，未设置时附带原配库。在[精灵工作台](studio.md)中导出可改用其他库或关闭自定义台词。

图片保留导入后每帧最长边 384 像素以内的分辨率。早期副本中已被合并的署名会写到 `attribution`，无法从合并文本推断作者与许可证。旧署名超过 96 个字符时请用原始角色包重新导入。若本地媒体已损坏、缺失，或重新生成的文件超过下文的 v1 容量限制，导出会提示原因并清理临时文件夹。请保留原始素材用于高分辨率编辑。

## 选择格式

| 输入 | 适合的场景 | AI Fairy 的处理 |
| --- | --- | --- |
| 单个 PNG / WebP | 快速换装 | 把一张图绑定到待机。只读取所选文件 |
| [CrossPet](https://github.com/lokicorvus/crosspet/blob/main/docs/自定义角色.md) | 已按姿态命名的图片集 | 读取 `character.json` 和最多 14 个固定 WebP 文件名。保留姿态，忽略软件绑定、脚本声明与复杂变体策略 |
| [AboutMe](https://github.com/hunmer/aboutme-pets) | 已有分帧参数、分类和热区的精灵图 | 读取 `manifest.json`，合并可选 `actions.json`。优先匹配待机与移动字段，再按名称和分类映射。同一动作保留首次匹配 |
| [dsh-pet](https://github.com/PC2005-cloud/dsh-pet/blob/main/CONFIG.md) | 透明视频，按状态或事件切换候选 | 导入同前缀的配置和动画目录，保留多个视频候选和可用海报。[事件映射表](video-packs.md)列出具体档位 |
| AI Fairy v1 | 一个动作需要多个版本或不同媒体 | 动作用显式编号引用媒体，可跨动作复用，支持独立音轨、视频专属海报与统一热区 |

[dsh-pet-indesktop](https://github.com/MerZlin/dsh-pet-indesktop) 的媒体库与调度方式可供参考。其程序配置没有单独的导入入口。[AI 娘设定图集](https://github.com/lmy414/ai-chan-sheets) 可用于准备造型。要播放连续动作，须先整理为等尺寸网格并补上帧数与帧率。

**文件夹识别顺序**为 `fairy.json` → `character.json` → `manifest.json` → `pets.json` → 单一 `*-config.json`。命中的清单无效就显示错误，避免悄悄加载另一个角色。多角色 AboutMe 请选单个角色子目录。多个 dsh 配置并存时用“选择视频配置”指定角色。原来的包可以原样导入，无需另写清单。

## 一次摸头有三种回应

下面的例子将静图、精灵图与视频混在 `touched` 中。视频无法播放时先使用 `wink.png`。把例子中的路径换成自己的文件，并按实际尺寸填写精灵图参数。此处 `float.webp` 宽 1024、高 768 像素。

```json
{
  "schemaVersion": 1,
  "name": "云朵",
  "author": "示例作者",
  "license": "个人使用",
  "attribution": "原创示例",
  "poster": "media/rest.png",
  "regions": [
    { "id": "head", "x": 0.22, "y": 0.08, "width": 0.56, "height": 0.42 },
    { "id": "body", "x": 0.20, "y": 0.50, "width": 0.60, "height": 0.44 }
  ],
  "assets": {
    "rest": { "type": "image", "src": "media/rest.png" },
    "smile": { "type": "image", "src": "media/smile.webp", "audio": "media/chime.webm" },
    "float": {
      "type": "spritesheet", "src": "media/float.webp",
      "frameWidth": 256, "frameHeight": 256,
      "columns": 4, "rows": 3, "frameCount": 12, "fps": 12
    },
    "wink": { "type": "video", "src": "media/wink.webm", "poster": "media/wink.png" }
  },
  "actions": {
    "idle": ["float", "rest"],
    "touched": ["smile", "float", "wink"],
    "done": ["wink"],
    "low": ["rest"]
  }
}
```

## 清单契约

在编辑器中将文件名 `fairy.json` 关联到 [JSON Schema](fairy.schema.json)。清单本身不写 `$schema`。编辑器可检查字段和类型，导入器还会检查重复键、资源引用、路径、媒体内容、几何和容量。

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `schemaVersion` | 是 | 仅整数写法 `1`。未知版本拒绝导入 |
| `name` | 是 | 去除控制字符和两端空白后非空。每个文本字段最多 96 个非控制字符 |
| `author`、`license`、`attribution` | 否 | 作者、许可、补充署名。预览时按此顺序显示纯文本 |
| `poster` | 否 | 整包静态备选图的相对路径。视频为唯一待机时建议提供 |
| `regions` | 否 | 最多两个矩形，`head`、`body` 各一次。以左上角为原点，用 0 至 1 的比例坐标。宽高为正，右边和底边不得越界。省略时使用默认交互区 |
| `assets` | 是 | 1 至 256 个媒体定义。编号匹配 `^[A-Za-z0-9_-]{1,64}$`，区分大小写。保留字见 Schema 的 `assetId` |
| `actions` | 是 | 至少定义 `idle`。每个动作列出 1 至 256 个已声明编号，单项也使用数组。不得填写文件路径 |

所有对象只接受约定字段。可选字段不用时直接省略。未知动作、悬空引用、空数组和重复对象键会阻止导入。重复候选保留首次出现的顺序。未引用的定义仍要通过结构、路径和大小检查，预览给出提示，安装时跳过。

### 媒体定义

每项都要有 `type` 和 `src`。所有路径相对于 `fairy.json`，子目录用 `/` 分隔。

| type | 必填参数 | 可选参数 |
| --- | --- | --- |
| `image` | PNG 或 WebP 图片 | `audio` 指向只含 Opus 或 Vorbis 音轨的 WebM |
| `spritesheet` | PNG 或 WebP 规则网格，正整数 `frameWidth`、`frameHeight`、`columns`、`rows`、`frameCount` 以及数值 `fps` | 同上 |
| `video` | 单路透明 VP8 或 VP9 WebM，可内含 Opus 或 Vorbis 音轨 | `poster` 指向专属 PNG 或 WebP 备选图 |

精灵图须满足整图宽度等于单帧宽度乘列数，高度等于单帧高度乘行数。按从左到右、从上到下的顺序取前 `frameCount` 格。允许末行留空。总帧数不能超过格数或 4096。帧率从 1 到 60，可使用小数。先裁切再按比例缩至最长边 384 像素以内，每 6 帧组成一张横向分片，单独保存首帧。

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

## 文件与容量边界

- 清单采用严格 UTF-8 JSON，单文件不超过 1 MiB。拒绝注释、尾逗号、外链、可执行配置和远程资源。目录扫描上限为 16,384 个条目，包内不要放脚本、可执行文件或链接。
- 媒体相对路径最多 1024 个 UTF-8 字节。逐级检查并拒绝空路径段、盘符、反斜杠、上级目录、设备名、控制字符、符号链接和 Windows 重解析点。
- 图片核对扩展名与文件头，单文件最多 32 MiB，单边最多 16,384 像素，展开预算 384 MiB。
- WebM 单文件及分轨后每轨最多 16 MiB，视频最长边 1920 像素，总像素不超过 1920 × 1080，时长上限 120 秒，每轨最多 7200 个数据块。详见[视频兼容说明](video-packs.md)。
- 单包源媒体按路径合计最多 256 MiB。安装副本按处理后的媒体计费，所有副本合计最多 256 MiB、256 份。容量不足时保留预览，由用户决定清理哪一份。

## 开发与升级

1. [格式适配器](../src-tauri/src/packs/importers)将五种输入转换成 [PackSpec](../src-tauri/src/packs/spec.rs)。结构化媒体和动作映射共用后续流程。
2. [归一化](../src-tauri/src/packs/normalize.rs)在临时目录写入图片、分片和分离的 WebM 轨道。同一包内按媒体内容、类型、帧参数和附加音轨或海报去重。不同帧率或不同海报仍是独立候选。同名包独立安装。
3. [安装与清理](../src-tauri/src/packs/store.rs)只复制预览生成的文件，确认时原子发布。取消或退出丢弃预览。沿用应用数据目录下的 `packs-v1/pack-<随机编号>/`。新副本写入内部清单 `ai-fairy-v2.json`，包含数值资产表和动作索引。原始文件路径不进入清单。分发时可使用原始目录，或[从本地副本导出](../src-tauri/src/packs/export.rs)原生角色包。
4. 仅在 v2 清单不存在时，[旧版读取器](../src-tauri/src/packs/legacy.rs)才把 `ai-fairy-v1.json` 的静图、分片或视频映射为同样的结构。沿用原编号和绑定，不批量改写旧文件。损坏的 v2 不会被旧数据掩盖。已安装的静态副本若想播放当初未保存的动画，需要重新导入原包。
5. [播放接口](../src-tauri/src/packs/playback.rs)先用 `resolve_pack_action` 返回实际动作、候选、热区及备选图信息。[播放器](../src/appearance/PackFairy.tsx)再按编号调用 `read_pack_still`、`read_pack_strip` 或 `read_pack_media`。读音视频时核对 SHA-256。浮窗无法访问未确认的预览。
6. [当前和上次形象](resources.md)继续受保护。仅选用并保存会更新上次使用时间，预览或读取帧不会影响清理顺序。

本地复核可运行 `cargo test --locked --manifest-path src-tauri/Cargo.toml --all-targets packs::` 和 `pnpm exec vitest run src/appearance src/wardrobe`。原生文件选择器、系统 WebView 的透明 WebM 与音轨仍需在各平台用本机环境验证。

## 台词库格式

保持 `fairy.json` v1 不变。要携带台词，在它的同一目录增加可选的 `fairy.lines.json`。没有该文件的旧包仍然可用。独立库也用相同格式，导入时选择 `fairy.lines.json`。以下示例需放置 `voices/welcome.wav`，也可删除 `audio` 字段并改为 `"voice": "silent"` 来试用纯文本。

```json
{
  "schemaVersion": 1,
  "name": "泡泡的问候",
  "lines": [
    {
      "id": "welcome",
      "scene": "summon",
      "text": "我来啦，今天一起做什么？",
      "action": "happy",
      "priority": 50,
      "weight": 1,
      "cooldown": 0,
      "voice": "preferAudio",
      "audio": "voices/welcome.wav"
    },
    {
      "id": "pat",
      "scene": "head",
      "text": "再摸一下！",
      "action": "touched",
      "priority": 20,
      "weight": 3,
      "cooldown": 15,
      "voice": "tts"
    },
    {
      "id": "rest",
      "scene": "idle",
      "text": "窗外的云很像棉花糖。",
      "priority": 10,
      "weight": 1,
      "cooldown": 180,
      "voice": "silent"
    }
  ]
}
```

| 字段 | 约束 |
| --- | --- |
| `schemaVersion`、`name`、`lines` | 整数 1、1–48 字符的库名、1–256 句台词 |
| `id` | 库内唯一，1–64 个 ASCII 字母、数字、下划线或连字符 |
| `scene` | `summon` 召唤、`head` 摸头、`idle` 空闲、`play` 玩耍、`land` 落地 |
| `text` | 1–200 字符的可见正文，支持换行 |
| `action` | 可省略，指定时使用 15 个标准动作之一，缺少素材时沿用动作回退链 |
| `priority`、`weight`、`cooldown` | 分别为 0–100、1–100、0–3600 的整数。先排除冷却中的句子，取最高优先级，再按同级权重随机。冷却单位为秒 |
| `voice` | `silent` 仅文字、`audio` 仅原音、`tts` 仅 TTS、`preferAudio` 优先原音、`preferTts` 优先 TTS |
| `audio` | 可省略。相对库目录的 WAV 或 MP3 文件，最多 8 MiB、600 秒。与形象动作关联的 WebM 音轨分开管理 |

仅允许表中字段。可选字段不用时直接省略，不填空值或 `null`。拒绝外部链接、路径越界、符号链接、脚本与未声明的配置。单份 JSON 上限 1 MiB。形象与台词素材合用角色包容量。独立库存储另限 256 个库、共 256 MiB，临时音频限 256 段、共 256 MiB。安装或另存时只复制被引用的媒体，同一库内重复内容只保存一次。

导入预览显示原配台词数量与去重后的原音数量。库不携带服务地址、密钥、自动联网授权、账号或作品级设置。TTS 模式使用接收方配置，原音文件自身的媒体标签会保留。用 `node scripts/generate-test-pack.mjs --fairy --lines` 可生成一份含静音 WAV 的完整样例。
