# A20 · 桌面驻留性能复测

本页只定义复测步骤。Windows、macOS 和 Linux 真机结果均待填写。跨平台安装、升级、稳定性和阻塞项按[验收手册](acceptance.md)逐项判定。

迁移前的入口清单、合成测试命令和事件计数见[渲染对照样例](rendering-baseline.md)。硬件预算按本页另行采集。

本页保留原有纯 2D 预算。GLB、VRM 和分身的采样窗口与图形指标见[三维对照记录](model-acceptance.md)。两套测量分别报告。

## 固定环境

准备一台 Windows x64 设备、系统已装的 WebView2、候选提交的标准 Release NSIS 安装和独立测试用本机账户。在同一台设备连续采五组。全程固定供电、电源计划、系统缩放、显示器、精灵尺寸和 WebView2 版本，避免其他应用前台活动。关闭跟随、查额、聊天和绘制计数，不接入 CLI、语音组件和真实账号。前四组不安装角色包。用标题栏的最小化按钮保持主窗口最小化，避免关闭偏好影响采样。

使用 64 位 Windows PowerShell 5.1 或 PowerShell 7 及 Node.js 24 的最新补丁版。先运行 `node --test scripts/performance-tests.mjs`，验证合成计数器与报告逻辑。没有 PowerShell 时会跳过进程树模拟。测试不采集实机计数器。

在仓库根目录进入同一个 PowerShell 会话。确认当前提交与实际安装的候选一致。在任务管理器的“详细信息”页找出主进程 `ai-fairy.exe` 的 PID，查看该应用所用的 WebView2 运行时四段版本号。修改示例中的电源计划，可填 `balanced`、`performance`、`saver` 或 `custom`。仅在上述条件均满足时设置 `BaselineConfirmed`。

```powershell
$series = [guid]::NewGuid()
$out = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP "fairy-$series")).FullName
$run = @{
  RootProcessId = [int](Read-Host 'AI Fairy PID')
  Scenario = 'tray'
  Series = $series
  Commit = (git rev-parse HEAD)
  WebViewVersion = (Read-Host 'WebView2 version')
  PowerPlan = 'balanced'
  OutputDirectory = $out
  BaselineConfirmed = $true
}
.\scripts\measure-windows.ps1 @run
```

## 分组采样

首条命令采集 `tray`。每组先手动布置好桌面，再修改 `$run.Scenario` 并执行同一条采样命令。每组预热 60 秒，再取一次起始读数，随后每秒采一次，共 300 个区间。等待命令返回后再切换。脚本不操作窗口、不启停进程、不覆盖同名记录。

| 顺序 | Scenario | 采样前的状态 |
| --- | --- | --- |
| 1 | `tray` | 初次进入，已完成引导，保留托盘，尚未召唤桌面精灵 |
| 2 | `single` | 仅一只默认精灵桌面待机 |
| 3 | `double` | 两只默认精灵同屏可见、互不遮挡，均待机。只在这组判断 CPU 和内存预算 |
| 4 | `hidden` | 从上组通过托盘“收起全部精灵”，保持应用运行 |
| 5 | `animation` | 两只精灵均改用同一份 256 像素、12 FPS 测试动画，开启系统动画，确认两只实际播放 |

```powershell
$run.Scenario = 'single'
.\scripts\measure-windows.ps1 @run
```

第五组开始前运行 `node scripts/generate-test-pack.mjs --aboutme "$out"`，仅从临时目录导入生成的 AboutMe 包。测完后解除两只绑定，删除应用内的测试副本，手动清理本次产生的临时文件。测试图、目录、原始 JSON 和安装包留在仓库外。

五组完成后运行 `node scripts/performance.mjs "$out"`。程序会检查每组场景名、候选提交、随机批次号、系统版本、WebView2、逻辑核数、电源计划和预热时长。单个采样间隔允许 0.5 到 1.5 秒，合计 300 秒允许偏差 1 秒。设备、安装方式、外部组件和实际窗口状态需要测试者另行核实。

- 退出码 0 表示五组采样完整，双宠待机 CPU 中位数 ≤ 2% 且私有工作集中位数 ≤ 250 MiB。结论仅覆盖这两项预算。
- 退出码 1 表示超标或 CPU 有缺测。保留该轮汇总，记录原因，调整后换新批次和临时目录复测，列出前后数值。
- 退出码 2 表示采样文件缺失、结构异常、时间或测试条件不一致。核对本批次五份输入。主进程重启、系统计数器缺失或错过采样时刻也需重新采样。

## 计量口径

脚本每次只请求 Windows 原始进程性能计数器中的指定字段。从指定主进程开始逐级纳入专属 `msedgewebview2` 后代，排除其他浏览器、外部 CLI、语音子进程和不属于这棵树的 WebView。以 PID 和进程启动计数共同区分实例。曾确认归属的子进程在其父进程先退出时仍计入。报告仅保存聚合数值、随机批次号和复测条件，不写入 PID、命令行、用户名、窗口标题、设备名或文件路径。

- CPU 为各存续进程的 `PercentProcessorTime` 原始增量之和，除以 `Timestamp_Sys100NS` 增量和整机逻辑处理器数，再乘 100。进程更替区间记为 `null`，报告保留启停数和有效样本数，不将空缺填成零。秒级采样无法观察完全发生于两次读数之间的短命进程。
- 逐个样本累加 `WorkingSetPrivate` 字节后除以 1,048,576。不可用时停止测量，不能用总工作集或提交字节替代。每个指标列出有效样本数、中位数、峰值和末 60 个区间相对前 60 个区间的中位数变化。CPU 变化以百分点计，内存变化以 MiB 计。
- 另记下载字节、全新安装目录、运行依赖、角色缓存和语音包。单独记录外部 CLI 和语音负载的增量。macOS、Linux 记录系统工具、原始字段与单位，各自比较同平台基线。

## 手工记录

另做一次隐藏验证，不把调试开销计入上面的基线。开启“绘制计数”，召唤两只动画精灵，刷新确认各自计数增长。收起全部，5 秒后刷新记录，再等 10 秒刷新对比。两只计数均应停止增长。窗口销毁时记录销毁状态及可见的最后读数，缺少可核实的计数时标记未测。完成后关闭计数。CPU 下降不能单独证明绘制停止。

连续运行 2 小时，记录起点、每 30 分钟、休眠唤醒和显示器热插拔前后的窗口数、进程数、提醒与异常。核实完全退出后没有残留进程。为每轮记录提交、日期、匿名测试者、设备配置、五组统计、隐藏绘制和长时观察结果、超标复现与复测结论。缺少真机证据的项目继续保留未测。

## 独立诊断

[渲染与 GPU 对照复测](gpu-measurement.md)单独记录加载、待机、动作、隐藏恢复和换装，保留未测项。上面的 A20 采样与预算保持不变。
