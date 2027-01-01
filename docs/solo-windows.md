# Windows 单宠联合回归指南（S12）

排查桌宠拖动后下层控件收到单独抬起时，参照 [Windows 双窗口输入记录](drag-trace.md) 做物理鼠标和自动化对照。

本页记录不依赖真实账号、模型或桌面设备的可重复检查。它与 [Windows 实机验收 #281](https://github.com/Yui100901/ai-fairy/issues/281) 分开：CI 通过只代表清单、宿主、模板和打包自检通过，不代表双击、WebView2、DPI、托盘或音频设备已经在真机上验收。

## 自动化入口

在仓库根目录运行：

```sh
pnpm check:solo-matrix
pnpm exec vitest run tests/soloHost.test.tsx tests/soloExport.test.tsx tests/soloModel.test.tsx tests/soloActions.test.tsx tests/soloServices.test.tsx tests/soloLinks.test.tsx
```

Windows runner 还会执行：

```sh
cargo test --manifest-path src-tauri/Cargo.toml --locked --features solo-host --bin fairy-solo
cargo test --manifest-path src-tauri/Cargo.toml --locked --features embed-solo --lib solo
node scripts/check-installer.mjs nsis --solo
```

Windows 检查使用 7-Zip（默认安装目录或 PATH 中的 `7z`）直接读取 NSIS 中的 `ai-fairy.exe`，不执行安装器。
Tauri 写入安装类型后会恢复构建目录里的文件。检查以安装包内的主程序为准，逐字节核对独立运行时只嵌入一份且与原模板完全一致。

`solo-matrix.mjs` 固定检查 `docs/solo.cases.json` 中的内置、二维原音、GLB、VRM、混合形象和带原始台词的六种正例，以及格式升级、能力降级、缺引用、越界、重复键和未声明资源等拒绝例。它只检查可重建描述，不会上传素材或启动精灵。

`check-installer.mjs nsis --solo` 还会精确运行小屋原生导出测试。依次导出内置离线、作品离线、内置 AI、作品完整四个程序，每次只运行一个。每个样例都要核对实际清单和未授权状态，移除作者数据，单独执行成品自检，成功后打印一条 `solo-windows-fixture-ok` 记录。测试未命中、被忽略、执行失败或缺少任一记录均无法通过。该流程验证 MSVC 构建，GNU 调试模板仍需在原环境复验。

## 回归矩阵

| 维度 | 组合 | 自动化证据 | 尚需真机记录 |
| --- | --- | --- | --- |
| 形象 | 内置、二维原音、GLB、VRM、混合 | `solo.cases.json`、模型与导出测试 | Windows GPU、透明窗口、动画和音频设备 |
| 能力 | `offline`、`ai`、`full` | manifest/服务/联动测试 | 本机 WebView2、网络及接收者授权交互 |
| 生命周期 | 预检→生成→回读→校验→重启/退出 | Rust `solo`、`soloHost`、安装器检查 | 双击、托盘、DPI、多屏和无小屋目录 |
| 隔离 | 小屋、两个独立程序、同名精灵 | 作用域、单实例和隔离通道测试 | 从文件管理器移动、清理和重新启动 |

每轮自动化最多使用三份合成样例。测试产物只用于校验，不能上传到 Release，也不得包含会话、密钥、作者路径或模型服务配置。

## 旧成品与故障注入口径

清单验证会拒绝更高版本并保留原件；宿主测试覆盖损坏主档案回退到备份或内嵌默认值、临时目录和路径别名。要记录旧成品兼容性时，使用一份固定的 `release` 和 `runtime.build` 样例，先移除源目录，再从隔离目录执行 `--solo-self-check`。该过程证明资源随成品携带，不证明系统桌面能正常显示。

真实操作尚未执行的项目必须写成“待 Windows 实机验收”，不能用 CI 绿色替代。分发时另行核对未签名状态、SHA-256、WebView2 依赖和素材授权；接收者只能运行可信来源文件，导出物中的公开素材可能被取出。
