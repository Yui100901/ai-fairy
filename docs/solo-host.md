# 单宠宿主

运行小屋仍用 `pnpm tauri dev`。单宠程序有自己的入口、前端产物、权限列表和原生窗口。开发时内嵌 [最小样例](solo.sample.json)，使用当前编译目标的系统与架构。这个入口只接受内置形象与离线玩法，其他必需能力、额外文件或损坏清单均会阻止启动。不会从程序旁边、工作目录或网络补取文件。

## 本地验证

在已安装项目桌面开发依赖的工作区执行下列命令。修改单宠前端后先重新运行 `pnpm build:solo`。

```sh
pnpm build:solo
pnpm exec vitest run tests/soloHost.test.tsx
cargo test --manifest-path src-tauri/Cargo.toml --locked --features solo-host --bin fairy-solo
cargo run --manifest-path src-tauri/Cargo.toml --locked --features solo-host --bin fairy-solo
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
