# 在 Mac 上导出一只精灵

适用于 macOS 13 及以上版本的 Apple 芯片 Mac。小屋安装包仍是 DMG。导出的单宠是一个使用系统 WKWebView 的完整 `.app`。每次预检生成独立身份，即使两个程序同名也各自保留接收者设置。详细字段见[公开快照](solo-snapshot.md)和[单宠数据目录](solo-scope.md)。

## 从小屋到 Finder

1. 在精灵卡片或工作台的「应用与导出」中选择「导出独立程序」。工作台使用已保存的版本。
2. 填写名称、精灵昵称和三段版本号。名称无需加 `.app`。选择默认图标、精灵头像或本地 PNG 后核对预览。
3. 只开启当前模板提供的能力。检查公开人设、台词、原音、动作、素材署名和模型许可。接收者的账号、凭据、私有记忆及使用授权由接收者另行配置。
4. 确认签名提示，选择本地文件夹。与已有文件或应用重名时可改名或换目录。目标卷若不支持安全移动，请先在本机的其他目录生成。取消或失败会清理临时应用。
5. 选择「打开所在目录」，在 Finder 中双击整份应用。移动或重命名时保留 `.app` 后缀和完整包内容。无需保留小屋或素材源目录。单独复制 `Contents/MacOS` 里的文件无法启动。

程序使用该份内容专属的标识创建用户数据目录。程序包所在磁盘只读时，接收者仍需要自己的用户数据目录可写。关闭设置会保留精灵。再次点 Dock 图标可唤出精灵，若启用了穿透则解除穿透并找回。菜单栏还提供设置、唤出、找回和退出。真实 Finder、Dock、菜单栏、系统权限与跨机分发体验由 [#282](https://github.com/Yui100901/ai-fairy/issues/282) 单独记录。

## 权限与分发

独立宿主只接收自己的浮窗和设置窗事件。首启无需麦克风、摄像头或屏幕录制权限。当前模板不含小屋按住说话的录音入口，也不继承小屋的麦克风用途说明。启用 AI 预设后，聊天与联网语音仍由接收者在本只设置中配置。

小屋组装完毕后用系统 `codesign` 做本地临时签名，再严格检查整个应用并回读内容。导出过程不请求开发者证书，不提交公证，不上传用户内容。签名验证只能说明当前包通过对应检查。另一台 Mac 的系统保护可能阻止打开，遇到拦截时请联系作者获得可分发的版本。开发者面向其他设备交付时须另行处理身份、签名、公证和实机验证。[Apple 的 macOS 签名说明](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)及[公证与分发说明](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution/)介绍了这些环节。

开发者可在项目根目录显式检查自己的成品。加 `--ticket` 时才调用 Xcode 的 `stapler validate` 检查装订的公证票据。导出和接收者启动均不会自动进行这项检查。

```sh
cargo run --manifest-path src-tauri/Cargo.toml --locked --example solo_macos -- "/完整路径/光之精灵.app"
cargo run --manifest-path src-tauri/Cargo.toml --locked --example solo_macos -- "/完整路径/光之精灵.app" --ticket
```

| 检查结果 | 可据此判断的状态 |
| --- | --- |
| `adHoc` | 已核对本地临时签名。无开发者身份，未公证。 |
| `developer` | 已核对 Apple 信任锚与开发团队标识。未确认装订的公证票据，可能未主动检查、缺少工具或验证未通过。 |
| `notarized` | 在开发者签名验证通过后，另行核对了装订的公证票据。 |
| 检查失败 | 结构、内容、应用标识或签名无法核对。请取回完整原件或联系作者重新导出。 |

## 在构建机复现

需要原生 arm64 的 macOS 13+ 环境、Xcode 开发工具、项目指定的 Node、pnpm 和 Rust。在项目根目录执行以下命令。GitHub 的 Desktop 手动 macOS 构建也运行同一组专项检查。

```sh
pnpm install --frozen-lockfile
pnpm package:dmg
pnpm check:solo-macos
node scripts/check-installer.mjs dmg
```

`package:dmg` 先用独立前端和 `solo-host` 编译原生宿主，核对架构、最低系统、动态依赖和 SHA-256，再用 `embed-solo` 将本机模板编入小屋。日常开发构建若缺少模板会提示无法导出。接收者无需安装开发工具。

| 成品内的位置 | 用途 |
| --- | --- |
| `Contents/MacOS/fairy-solo` | 独立的 arm64 可执行文件 |
| `Contents/Info.plist` | 应用标识、入口、名称、公开版本、运行时构建号及最低系统 |
| `Contents/Resources/Pet.icns` | 从已确认的公开图标生成 |
| `Contents/Resources/manifest.json`、`Credits.txt` | 可读清单和署名 |
| `Contents/Resources/Pet.fairy` | 由公开清单和媒体组成的只读资源，按摘要和边界校验 |
| `Contents/_CodeSignature` | 组装后生成的代码签名资源封印 |

自动化在临时目录从内置精灵及已保存的换装作品各导出一次，移除原目录，移动并重命名到中文路径，在只读包上执行离线自检。它还覆盖取消、最终提交时出现同名项、身份隔离、设置回读、清单篡改和资源缺失。测试前后比较小屋 DMG 和模板摘要。单宠样例不会加入安装包上传目录。此流程不打开桌面窗口，未覆盖真实开发者身份、公证服务或另一台 Mac 的启动体验。
