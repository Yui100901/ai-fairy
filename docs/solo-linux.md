# Linux 单宠 AppImage

首批构建目标为 Ubuntu 24.04 桌面版 x86_64。其他发行版、旧版共享库和 ARM 设备尚未验证。实际桌面检查分别记录在 [Linux 单宠验收单](https://github.com/Yui100901/ai-fairy/issues/283) 和 [Linux 小屋验收单](https://github.com/Yui100901/ai-fairy/issues/264)。

## 在小屋导出

安装带 Linux 单宠模板的 deb，按[导出向导](solo-host.md#在小屋导出)选择一个已保存作品或当前精灵。预检时核对版本、署名、素材许可、动作和依赖，确认目标为 Linux x64。只需把生成的一个 `.AppImage` 文件发给接收者。文件未签名，请通过可信渠道传递并另行核对文件摘要。

导出不需要联网、编译器、AppImage 工具或 FUSE。目录必须允许新建文件和设置执行权限。同名文件或链接不会被覆盖，请修改程序名或位置。取消或出错时自动清理暂存目录。导出只使用公开快照，接收方自行配置本只服务。

## 接收和启动

示例文件名是 `测试小白.AppImage`。文件名中有空格时请保留引号。将文件放在允许执行的本地目录，确认来源后操作。

```sh
chmod u+x "./测试小白.AppImage"
"./测试小白.AppImage" --solo-dependencies
"./测试小白.AppImage" --solo-diagnose
"./测试小白.AppImage" --solo-self-check
"./测试小白.AppImage"
```

直接运行需要允许挂载的 `/dev/fuse`。系统禁止挂载时，可以用官方运行时的[解包启动方式](https://docs.appimage.org/user-guide/troubleshooting/fuse.html)。临时目录需可写、可执行，并有足够空间。请勿用管理员身份启动。

```sh
"./测试小白.AppImage" --appimage-extract-and-run --solo-self-check
"./测试小白.AppImage" --appimage-extract-and-run
```

通过解包方式启动后，在本只设置中选择「退出并前往清除确认」，程序会沿用解包方式重开确认窗。旧成品未自动打开确认窗时，用相同的 `--appimage-extract-and-run` 命令重开原成品。只有在确认窗里选择「确认清除本只私人资料」才会开始清理。

自检成功时退出码为 0。退出码 2 表示程序内容或快照校验失败，请索取完整成品。启动器退出码 69 表示宿主、共享库或图形环境缺失。若提示缺少系统库或必要版本，请核对输出中的依赖名。若 `ldd` 检查成功且只提示宿主的 glibc 弱版本缺失（`weak version`），启动器会保留警告并继续。仍需运行自检并在目标桌面验证。使用 `--solo-dependencies` 可查看构建时记录的完整直接依赖，使用 `--solo-diagnose` 可再检查当前机器的共享库、部分媒体插件和图形会话变量。缺少可选编解码器时先检查系统插件，2D 静态显示不需要视频解码。

## 文件和系统依赖

| 类型 | 提供的内容或要求 |
| --- | --- |
| 随包 | 独立宿主及其静态链接代码、内嵌前端、公开快照、图标、署名和固定版本的静态 AppImage 运行时。没有附带小屋、开发工具或系统共享库 |
| 系统 | Ubuntu 24.04 x86_64、glibc、`libc-bin`、[WebKitGTK 4.1](https://packages.ubuntu.com/noble/libwebkit2gtk-4.1-0) 和 GTK 3。对应软件包包括 `libwebkit2gtk-4.1-0` 和 `libgtk-3-0t64`。动态依赖由发行版包管理器解析 |
| 桌面 | X11 或 Wayland 图形会话。GLB 和 VRM 还需要支持 WebGL 2 的驱动及桌面环境 |
| 媒体 | 按素材安装 GStreamer 插件、可用音频输出和系统语音服务。可用 `gstreamer1.0-tools` 的 `gst-inspect-1.0` 检查播放、VP8 和 Vorbis 支持，其他编码按素材分别核对 |
| 存储 | 程序和挂载点可只读。本只设置保存到用户数据目录 `$XDG_DATA_HOME` 下的独立标识目录，未指定时通常为 `~/.local/share`。同一发行标识改名或移动后仍复用原档案。临时播放素材从校验过的快照重新生成 |

## 桌面行为

- 有合成、RGBA 视觉和输入形状支持的 X11 可使用透明浮窗。支持定位时按当前显示器范围校准位置。缺少透明能力时退回可拖动的普通窗口。必要时可尝试 `--compat`。
- Wayland 由合成器管理窗口位置。可用窗口拖动，启动时不会强制覆盖系统位置。XWayland 按实际 GTK 连接判断。
- Linux 独立宿主保留任务栏入口并禁用整窗穿透。收起前先打开设置，关闭设置会重新显示已收起的精灵。可从菜单找回或退出。若无法创建恢复入口，会保留精灵窗口。

## 构建者检查

`pnpm package:deb` 先编译独立宿主并生成固定摘要的模板，再把模板嵌入小屋。只有构建模板时会获取 [AppImage type 2 运行时 20251108](https://github.com/AppImage/type2-runtime/releases/tag/20251108) 和[对应许可](https://raw.githubusercontent.com/AppImage/type2-runtime/20251108/LICENSE)。构建脚本先验证固定大小、SHA-256、ELF 类型、架构和文件系统偏移。脚本从宿主 ELF 读取直接依赖，拒绝构建机私有的库搜索路径。

导出器按 [AppDir 规范](https://docs.appimage.org/reference/appdir.html) 用 [backhand](https://docs.rs/backhand/0.25.5) 写入压缩文件系统。根目录包含 `AppRun`、桌面条目、图标和 `.DirIcon`。宿主位于 `usr/bin/fairy-solo`，资源、署名、依赖和运行时许可位于 `usr/share/fairy-solo`。生成后逐个回读文件和权限，核对成功后再发布。

模板生成器先把宿主副本的 Tauri 包类型设为 AppImage，再计算模板摘要。打包小屋时，Tauri 会把第一个未指定的包类型改为 deb。构建完成后运行 `node scripts/check-installer.mjs deb`，从安装包解出实际的 `usr/bin/ai-fairy`，确认 deb 标记在模板之外，且恰好包含一份逐字节一致的模板。构建目录中的小屋程序在打包后会恢复原状，单独检查该文件无法发现安装包里的改写。

Linux 小屋和单宠都由 GTK 处理 X11 与 Wayland 窗口。Tao 的可选 `x11` 特性会启动额外的全局 XInput 监听线程，退出时仍可能读取已开始释放的 Xlib 状态（#804、#805）。Linux 构建关闭该特性，`check-solo-linux.mjs` 检查两个发布目标解析后的 Cargo 特性，防止依赖重新启用监听。小屋选择文件时在 GTK 主线程检查窗口可见性，X11 使用实际窗口 ID 绑定父窗，Wayland 保留原生句柄。

完成构建后，在同一工作树运行 `node scripts/check-solo-linux.mjs`。检查机还需 `squashfs-tools`、`desktop-file-utils` 和 `patchelf`。脚本只在临时目录生成自制样例并在验证后清理。CI 会移动成品、删除生成目录、在隔离 XDG 和只读目录中自检，并注入损坏资源与缺失共享库。打包流程只发布原有小屋安装包。解包自检不能证明 FUSE 实际挂载、拖动、透明、穿透、音频或多屏表现。

## WebKitGTK 无托盘回归

在 Linux 开发机安装项目依赖、Xvfb、xauth 和 dbus-run-session，从仓库根目录执行以下命令。

```sh
pnpm build:solo
bash scripts/check-solo-webkit.sh
```

脚本编译独立宿主测试程序，在新的 Xvfb 显示和会话总线上打开内嵌的离线样例。测试进程使用临时 HOME 和 XDG 目录，退出后清理。通过页面内的键盘和菜单事件打开本只设置，添加两个临时分身，从第三只收起整组，再关闭设置。检查原生窗口是否恢复，且只剩一扇精灵窗口。再次收起整组时，核对程序会自动创建可见的设置窗口、整窗穿透保持禁用，点击「唤出本只」后两只分身仍在。

这条回归使用 WebKitGTK 和实际的单宠命令，未挂载 AppImage，未使用真实鼠标、桌面合成器或用户账户。原生 Wayland、透明穿透、音频设备及实际成品的测试继续由 [#283](https://github.com/Yui100901/ai-fairy/issues/283) 单独记录。
