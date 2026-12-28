# 资源与角色包

## 当前导入范围

桌面设置通过系统文件选择器导入 PNG、WebP、CrossPet 目录、AboutMe 单角色目录和 [dsh-pet 本地视频包](video-packs.md)。多角色目录请直接选择其中一个角色。动作覆盖与热区信息可在预览查看。预览时完成本地解析，确认后仅保存同一批处理后的图片、分离的视频与音轨和元数据，所在目录为应用数据目录下的 `packs-v1`。同名导入会生成独立编号。卸下或删除应用副本不会修改来源文件。

单张图片和 CrossPet 按姿态切换静帧。AboutMe 按动作清单读取精灵图，每个动作接受 1 至 4,096 帧和 1 至 60 FPS。串行解码、逐帧裁切，每帧最长边不超过 384 像素。每 6 帧以内组成一张横向分片，末片可以更短。每个窗口仅保留当前分片和下一片，隐藏或离屏即停止。缺少分片或开启减少动态效果时显示该姿态的首帧。旧版静态副本仍可使用，重新导入才会生成连续帧。

单源图压缩文件上限 32 MiB，单边不超过 16,384 像素，展开预算 384 MiB。最多存放 256 个已导入形象，处理后的图片与音视频总量上限 256 MiB。达到上限会要求用户主动清理，不会自动删除已导入形象。若清理未绑定的上一套形象，设置页也不再提供该副本的撤销入口。

下文描述完整交付目标。分片目前是已导入形象的一部分。独立的可回收缓存和手动调整热区尚未完成。测试仅在临时目录生成样本。仓库不含第三方角色。

## 零素材仓库

核心仓库只维护代码、逻辑、必要配置、开发文档和测试生成器。角色、动作、封面、字体、音效、演示截图、录音、模型、压缩包、安装包及其缓存全部留在仓库外。Git LFS 指针和把图片编码进源码同样不接受。文档使用文字和来源链接。

- **空仓构建**　开发与测试时用代码生成几何图形作为样例，打包需要的系统图标在构建目录生成。空资源目录能启动、玩耍和绑定 AI。构建不访问角色素材站。
- **用户导入**　起步只允许本地单图和文件夹。用户明确选择文件后才读取，预览通过后复制到独立应用数据目录，不在原目录写入。移除角色包只清理应用副本，确认后将关联精灵切回占位外观。
- **外置分发**　首版不需要另建素材仓库或云端商店。若后续提供精选包，放在独立资源服务，提供版本、作者、来源、许可、文件大小和摘要。用户主动下载，禁止后台拉全库。语音组件、角色包和应用更新分开管理。
- **提交检查**　先由 `.gitignore` 忽略常见目录与后缀。暂存后运行 `node scripts/check-core.mjs`，检查索引中的文件类型、二进制内容、内嵌媒体和 LFS 指针。脚本只识别常见形式，不能代替提交前审查。规划在 v0.0 接入 PR 检查。

## 导入体验

在“设置 → 精灵 → 换形象”选择文件或包，显示名称、授权说明、占用空间和动作覆盖情况。至少要有待机图。用户可以预览待机、摸头、低额度提醒，调整头部和身体热区，确认后立即生效。保留上一次有效绑定供撤销。导入失败不覆盖已有角色，不改运行时、账号、会话和音色。

| 输入 | 读取与映射 | 范围 |
| --- | --- | --- |
| 透明 PNG / WebP | 单张静态图直接作为待机姿态。用本机绘制的表情和气泡补足反馈 | v0.1 |
| [CrossPet](https://github.com/lokicorvus/crosspet/blob/main/docs/自定义角色.md) | 读取 `character.json` 和 `idle.webp`，把 `thinking`、`happy`、`tired` 等映射为姿态。忽略包内软件绑定和脚本 | v0.1 |
| [AboutMe](https://github.com/hunmer/aboutme-pets) | 按 `pets.json` 的路径选择角色，或直接打开含 `manifest.json` 的目录。读取待机、移动和热区，合并 `actions.json` 扩展动作 | v0.1 支持本地 WebP |
| [dsh-pet](https://github.com/PC2005-cloud/dsh-pet/blob/main/CONFIG.md) | 同前缀 `*-config.json` 与 `*-animation/` 配对，映射透明 WebM 动作池。逐端验证首帧和透明通道，失败时退回静态图 | v0.4 |
| [AI 娘设定图集](https://github.com/lmy414/ai-chan-sheets) | 仅供设计表情、服装和道具参考。整张设定板没有逐帧时序，不能直接当作动作包 | 美术参考 |

## 内部格式与资源限制

统一为 `packId + version + displayName + attribution + idle + actions + regions`。本地 ID 独立于作者提供的 ID，导入同名包须提示更新或保留副本。路径统一相对包目录解析。同一包内按动作 ID 归并，初始清单优先，冲突提示而非静默覆盖。示例中 AboutMe 的 GPT 外部目录项名称与内部 ID 有差异，不能仅靠字符串拼接寻找路径。

- **动作**　至少识别待机、触摸、拖动、思考、聆听、说话、完成、低额度、耗尽、恢复和玩耍。先用专属动作，再用同类动作，最终回退到待机加气泡。例如“思考冒泡”对应思考，“雀跃庆祝”对应恢复。动作池中缺少某项不影响其他项。
- **安全**　解析包内实际路径，拒绝绝对路径、目录逃逸、符号链接和远程 URL。不执行脚本、不加载插件、不接收可执行参数。解码前检查文件头、尺寸、帧数、列数、帧率和整图边界。损坏时返回可定位到具体动作的错误。
- **缓存**　读取帧尺寸、列数、帧数和帧率。640 × 360 × 120 帧按每像素 4 字节展开约 105.5 MiB。导入队列串行解码大图，按显示尺寸缩小并分片，生成完成后释放原图，播放时只保留当前和下一片。初始限制单图展开不超过 384 MiB，超过则提示预处理。持久缓存按最近使用情况清理，默认上限 256 MiB，不删原件。多窗口共享处理后的磁盘缓存，分别统计各自的解码内存。

## 五个仓库的复用范围

[CrossPet 的多宠逻辑](https://github.com/lokicorvus/crosspet/blob/main/app/web/companions.js)和[跟随策略](https://github.com/lokicorvus/crosspet/blob/main/app/web/follow-policy.js)用于设计生命周期。[dsh-pet 的动画交互](https://github.com/PC2005-cloud/dsh-pet/tree/main/dsh-pet/src/client)用于设计拖放与动作选择。[dsh-pet-indesktop](https://github.com/MerZlin/dsh-pet-indesktop)用于参考混合缩放和[状态事件归一化](https://github.com/MerZlin/dsh-pet-indesktop/blob/main/docs/AGENT_LINK_PROTOCOL.md)。沿用统一的 Rust 外壳，无需再打包 Electron 或 Python。

另外两个仓库用于验证外部资源格式。参考 [AboutMe 初始清单](https://github.com/hunmer/aboutme-pets/blob/main/pets/gpt/manifest.json)、[扩展动作](https://github.com/hunmer/aboutme-pets/blob/main/pets/gpt/actions.json)和[设定图授权记录](https://github.com/lmy414/ai-chan-sheets/blob/main/版权与授权.md)。三个程序项目均标注代码 MIT，复用代码时须保留相应声明。角色、动作、音频和原作分别核对授权，例如 [CrossPet 立绘](https://github.com/lokicorvus/crosspet/blob/main/characters/LICENSE.md)标注 CC BY-NC-SA 4.0。未经逐项核实的素材不随产品分发。
