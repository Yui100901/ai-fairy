# 单宠独立程序清单 v1

[最小样例](solo.sample.json)可以在没有小屋、素材、账号和图形桌面的环境中校验。[JSON Schema](solo.schema.json) 约束外形。[共享样例](solo.cases.json)在最小样例上逐字段覆盖，对象递归合并，数组整组替换。两端还会校验预算、媒体引用、版本和能力交集。

## 四个版本与唯一主角

`format=ai-fairy-solo`、`version=1` 标识独立外层。内嵌的角色包和动作库继续用各自格式。程序名用 `program`，作品版本 `edition` 采用三个 0–65535 的十进制数。昵称 `pet.name` 最多十二字。每次新发布的 `release` 是 16 个随机字节的小写十六进制串，与作者档案无关。

`runtime.build` 标识打包模板，`min` 和 `max` 是包含端点的兼容构建号。当前读取器支持第 1 版清单和构建号 1。模板和读取器均须落入兼容范围。目标用 `os` 和 `arch` 记录，平台打包器与宿主还须核对实际二进制。遇到高版本返回 `upgrade`，保留原件，不创建替代档案。

`pet` 只能有一个。内置键为 `codex`、`antigravity`、`dsh`。大小、快捷动作、空闲周期和语音策略沿用小屋约束，保留空快捷列表与禁用空闲的 0。二维形象同时声明 v2 的 `pack` 与 `appearance`。纯三维只需 `model`，混合形象同时声明，`modelSettings` 只随模型存在。动作、台词、公开人设和行为分别用 `actions`、`lines`、`persona`、`behavior` 引用数据模块，`assets` 只列媒体。省略或空值表示没有对应模块。图标可选，署名和许可说明仅供展示，禁止将其用作加载地址。

## 三档能力

| 预设 | 可声明能力 |
| --- | --- |
| 纯桌宠 offline | play、audio、systemVoice |
| AI 桌宠 ai | 纯桌宠加 chat、memory、networkVoice |
| 完整独立版 full | AI 桌宠加 follow、autoStart、quota、work |

`required` 必含 play。模板缺必需能力则阻断，缺 `optional` 中的能力需确认降级。两组不得重复。运行时还要与接收者授权取交集，只有本地玩耍与原音无需额外授权，静音仍生效。任何预设均不授予小屋管理权限。

## 校验和回读

1. `read` 与 `readSolo` 先识别外层格式，限制清单 1 MiB，拒绝重复字段和未知字段。文件表最多 1024 行，扁平 ASCII 键忽略大小写后唯一。不得引用系统路径、设备名、上级目录或网址。
2. 每行声明键、类型、从负载起算的连续字节偏移、长度和 SHA-256。JSON、PNG、WebM、WAV/MP3、GLB/VRM 分别限 1、32、16、8、64 MiB，总负载限 256 MiB。先检查引用、总量和各区间，再分配或解码。不得留空洞或追加未声明字节。
3. `preflight` 输入公开内容、来源修订与模板能力，返回修订、规范化清单摘要、字节数和降级项。作者确认时传回修订、摘要和接受的降级项。打包器必须重新读取来源，调用 `confirm` 核对，成功后才写入候选成品。
4. `verify` 与 `verifySolo` 检查实际负载大小和逐项摘要。回执记录清单摘要和字节数。摘要仅用于一致性检查，发布者身份另查最终平台签名。外层校验不解码媒体。打包器和宿主在使用模块前还须运行角色包、台词、模型和动作的原生校验，包括展开预算与授权检查。共享用例中的三个字节是校验占位数据，不能作为可播放素材。

错误提供 `code` 和 `path`。解析失败可使用行列坐标。格式或目标不匹配为 `format`、`target`，非法字段或重复为 `invalid`、`duplicate`，能力、容量、区间、引用、孤立资源与摘要错误分别为 `capability`、`size`、`bounds`、`reference`、`undeclared`、`digest`。以上错误均阻断。确认过期为 `stale`，未同意降级为 `confirmation`，需重新预检或确认。

本地运行 `pnpm exec vitest run src/solo/manifest.test.ts` 与 `cargo test --manifest-path src-tauri/Cargo.toml --lib solo::tests`。
