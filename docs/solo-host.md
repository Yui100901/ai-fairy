# 单宠宿主

运行小屋仍用 `pnpm tauri dev`。单宠程序有自己的入口、前端产物、权限列表和原生窗口。开发样例使用单独的 `solo-example` 功能，内嵌 [最小样例](solo.sample.json)，使用当前编译目标的系统与架构。生产模板必须读到已验证的成品清单。模板本身不可直接使用，其他必需能力、未支持的文件或损坏清单均会阻止启动。不会从程序旁边、工作目录或网络补取文件。

## 本地验证

在已安装项目桌面开发依赖的工作区执行下列命令。修改单宠前端后先重新运行 `pnpm build:solo`。

```sh
pnpm build:solo
pnpm exec vitest run tests/soloHost.test.tsx
cargo test --manifest-path src-tauri/Cargo.toml --locked --features solo-host --bin fairy-solo
cargo run --manifest-path src-tauri/Cargo.toml --locked --features solo-example --bin fairy-solo
```

Windows 图形桌面可单独执行下面的集成测试。它在临时目录启动实际 WebView2，禁用托盘，依次打开本只设置、加入两只分身、收起整组、关闭设置并验证原窗口被唤回。该轮会短暂显示精灵和设置窗口。

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked --features solo-host --bin fairy-solo windows_offline_webview -- --ignored --nocapture
```

## 操作

- 拖住精灵即可移动。右键或按 Shift+F10 打开快捷动作、本只设置、收起和退出。样例双击身体也可调出本只设置。
- 从本只设置调整大小、静音和置顶。同步分身共享动作，自由分身可各自选择动作。选择“仅原件”取消分身。每次重新打开都只有原件。
- 托盘可唤出本只、重置位置、解除穿透、切换静音与退出。没有托盘时穿透不可用，收起前会自动打开设置，关闭设置会唤回精灵。再次启动同一份程序也会唤回原窗口。
- “关于与本机数据”显示版本、素材与本机存档标识。恢复默认值只影响本份程序。高版本和不可写存档不会被覆盖。

## 运行边界

只在内嵌清单验证通过后创建本份程序专用的用户目录与 WebView 数据目录。两个本地窗口只能监听事件。拖动、热区和交互锁仅授权给浮窗，偏好变更仅授权给设置窗口。原生端先检查窗口归属和本地地址。程序不注册小屋的档案、导入导出、账号、编辑或启动外部程序命令。关闭设置不会销毁精灵的动作与台词调度。退出时结束当前进程的窗口和计时器，释放单实例锁。

## Windows x64 单文件

Windows 构建机使用 MSVC。执行 `pnpm package:nsis` 时先单独编译 `fairy-solo`，再把已核对 SHA-256 的模板编入小屋。模板本身不含小屋或示例清单，不能嵌套构建。安装包下载大小仍受 15 MiB 上限约束。

`node scripts/check-installer.mjs nsis --solo` 先检查原有安装包，再在临时目录生成未签名的“测试小白.exe”。检查会读取系统显示的文件说明、程序名与版本，仅复制单个成品到有中文和空格的目录，禁止在该目录中新建文件并运行自检。结束后清理试验目录。构建摘要列出安装包、小屋、单宠运行时、内置模板与示例成品的字节数。模板和示例不加入发布资产。

- 导出器只使用当前小屋内置的本机模板，不接受外部 EXE。先在目标目录新建临时副本，写入 Windows 图标和版本资源，再写入只读清单、媒体和带摘要的尾部。使用与宿主相同的读取器重新打开，核对内容、架构、版本、资源和未签名状态后，无覆盖地落盘。
- 本地生成的文件没有数字签名。内容摘要仅用于一致性检查。当前格式拒绝原有签名和追加额外字节，不包含签名材料。
- 收件端需要 Windows x64 与系统 Microsoft Edge WebView2 Runtime。缺少运行时时显示官方安装说明，由用户决定安装。MSVC 版本静态链接加载器。GNU 调试构建额外依赖 WebView2Loader.dll，只用于本地开发。
- 受控参数 `--solo-self-check` 在读回内嵌数据并检查 WebView2 后退出，不创建精灵窗口、存档或后台服务。退出码 0 表示通过，2 表示文件无效，3 表示缺少系统 WebView2。正常双击遇到问题则使用原生提示。
