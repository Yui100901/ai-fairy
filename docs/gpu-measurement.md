# 渲染与 GPU 对照复测

本页对应 [#155](https://github.com/Yui100901/ai-fairy/issues/155)。诊断只在本机手动启动，脚本不启动精灵、不切换窗口或模型、不联网。保留 [A20 双宠待机](performance.md)原有环境、五组 300 秒测试和独立预算。这里的 60 秒诊断包含额外采样成本，单独比较，不作 A20 达标结论。当前没有 GLB、VRM 真机数据，未接入的场景留空。

## 固定条件

同一台 Windows x64 设备使用 Release NSIS 安装。记录匿名批次号、提交、Windows 与 WebView2 版本、CPU 逻辑核数、内存 GiB、显卡类别与驱动版本、电源来源与电源计划、屏幕物理像素、刷新率、系统 DPI 和窗口逻辑尺寸。另在本机记录 CPU 与 GPU 型号、可用显存、实际选用的显卡、模型复杂度、窗口布局与系统减动选项，不把机器名、序列号、窗口标题、素材路径或用户数据带入报告。固定同一素材和镜头，关闭其他前台负载、模型调用、语音和跟随。不得用普通浏览器或开发版代替安装版。

每次预热 60 秒后采 60 个一秒区间。每项做三次。前后策略用同一随机批次号、同一工况，标作 `baseline` 与 `saver`。同一策略只对应一个提交。更改系统供电或电源计划应另开一批。每次只控制一个单体或两名成员，手动布置，不跑批量召唤。

| Case | 工况 |
| --- | --- |
| image | 单只纯图片，关闭动画 |
| glb-static | 单只静态 GLB |
| glb-animated | 单只动画 GLB |
| vrm | 单只 VRM，记录动画和表情设置 |
| double | 两只独立原件，形象相同 |
| copies | 一只原件加一个同步分身，固定两者尺寸 |

| Phase | 从采样开始计时，阶段分别采集 |
| --- | --- |
| load | 在已召唤窗口切入待测形象一次，观察首帧和峰值 |
| idle | 预热前就进入待机，全程不操作 |
| action | 每 10 秒主动触发同一动作，记录不支持项 |
| resume | 第 10 秒将仍存活的窗口隐藏，第 35 秒恢复，检查隐藏绘制与重复时钟。若收起操作销毁了窗口，按缺测记录 |
| switch | 每 5 秒在基准与测试素材之间切换一次，共 10 次，最后 10 秒回到同一基准形象。三轮保持应用进程连续且起止状态相同 |

## 复跑

在仓库根目录用 Node.js 24 运行 `node --test scripts/performance-tests.mjs`。合成输入经真实 CLI 汇总，覆盖六种工况、计数器缺失、进程变化、资源增长、有界缓存、隐藏绘制、恢复多时钟和脱敏。另用桌面实际导出函数生成三轮原件与分身样本，配对模拟进程计数器复查隐藏及恢复。没有 PowerShell 时跳过两项进程计数器替身测试。不需要安装模型或接入服务。

使用 64 位 PowerShell 5.1 或 7。先在任务管理器中核实本次安装主进程的 PID、专用 WebView2 后代及 GPU 活动归属。下面是示例参数，需按实际设备填写。运行前核实安装所用提交。输出目录建在仓库外。

```powershell
$group = [guid]::NewGuid()
$out = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP "fairy-gpu-$group")).FullName
$run = @{
  ApplicationPid = [int](Read-Host 'AI Fairy PID')
  Policy = 'baseline'
  Case = 'image'
  Phase = 'idle'
  Trial = 1
  GroupId = $group
  Revision = (git rev-parse HEAD)
  RuntimeVersion = (Read-Host 'WebView2 version')
  Graphics = 'integrated'
  DriverVersion = (Read-Host 'GPU driver version')
  Plan = 'balanced'
  Supply = 'ac'
  ScreenWidth = 1920
  ScreenHeight = 1080
  Dpi = 120
  RefreshHz = 60
  WindowWidth = 300
  WindowHeight = 300
  Folder = $out
  ConditionsConfirmed = $true
}
.\scripts\measure-gpu-windows.ps1 @run
```

修改 `$run.Trial` 为 2、3 分别重跑，切换工况时同时修改 `Case`、`Phase` 并从 1 开始。同名记录拒绝覆盖。另一策略更新 `Policy`、实际 PID 与候选提交。电源来源取 `ac` 或 `battery`，计划可选 `balanced`、`performance`、`saver`、`custom`，显卡类别可选 `integrated`、`discrete`、`hybrid`、`virtual`。

**输入配对。** Windows 文件名为 `baseline.image.idle.1.windows.json`。按[小窗诊断说明](gpu-diagnostics.md)展开“绘制计数”，在采样器提示开始时点击“开始本地渲染诊断”，提示结束时点击“结束诊断并查看结果”。只采开始时已召唤的小窗。等窗口回复后把匿名 JSON 按相同前缀另存为 `baseline.image.idle.1.frames.json`，使用 UTF-8。保存前核对目标数与时长。开始、结束的手动延迟会造成误差，偏差超过两秒时 `alignedDuration` 为 false，本次数据不参与增长比较，请重测。未接入面板或窗口无应答时，保留缺测。采样器和报告均可脱离面板单独运行。

```powershell
node scripts/gpu-performance.mjs "$out"
```

退出码 0 表示完成汇总，缺项仍可存在。2 表示没有匹配的文件、数据非法或工况混杂。只读取按约定命名的输入，按白名单输出数值和受限环境字段。任一侧可单独提交，缺失文件和未支持的指标为 `null`。报告中没有某阶段的行表示该阶段未采集，`missingScenarios` 列出整组未测的场景。没有结论时不要补零。

## 计量边界与判读

- 仅统计指定 AI Fairy 根进程及由父子关系和启动时刻确认的 WebView2 进程。在 GPU 查询前后核对 PID 和启动计数，匹配进程级 GPU 计数器的实例名。启动时无法确认根进程或专用 WebView2 则停止。采样中进程变化、计数器异常或间隔超出 0.5–1.5 秒时，整段作缺测并累计原因。短于轮询周期的瞬态与进程可能遗漏。
- CPU 百分比和私有工作集 MiB 沿用 A20 计算方法。GPU 计数器缺失或驱动不支持不影响可用的 CPU、私有工作集数据。`gpuProcesses` 只计匹配到 GPU 计数器的不同进程。无法确认的共享 GPU 进程和桌面合成器均排除，不推算为整机 GPU 使用率。
- `maxProcessEnginePercent` 是已归属进程中最高的单进程单引擎利用率，使用 Windows 格式化计数器，存在刷新延时和取整误差。不同引擎不能直接相加。专用和共享显存以 GPU Process Memory 字节数按已匹配进程与适配器求和后除以 1,048,576。缺失和无法区分无支持的显存零读数均记 `null`。共享资源可能重复计量，显存计数也可能存在[系统报告偏差](https://learn.microsoft.com/en-us/troubleshoot/windows-client/performance/gpu-process-memory-counters-report-wrong-value)，只作趋势参考。参见[微软对 GPU 进程统计的说明](https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/)。
- `runs` 分次记录有效数、缺测数、中位数与峰值。每个指标只有在三轮各 60 个有效值齐备时才汇总三轮中位数的中位数。`saverMinusBaseline` 为策略启用后减去启用前，百分比之差以百分点计。不同策略不混用提交，未手动核实同机同素材前不作因果判断。
- 前端版本 1 记录 `missingWindows` 和 `targets`。每个 `target` 仅为本次匿名序号，记录 `elapsedMs`、`frames`、`fps`、`firstFrameMs`、`meanIntervalMs`、`maxIntervalMs`、`pauses`、`releases`、`hiddenFrames`、`scenes`、`contexts`、`animations`、`textures`、`geometries`、`clocks`、`peakClocks`、`estimatedBytes`、`cachedBytes`。帧率按整段有效绘制数除以秒数。未观测到装载则首帧耗时缺测。估算字节、缓存字节和对象计数均与系统显存统计分列。
- `drawingWhileHidden` 列出隐藏后仍有绘制的目标，`overlappingClocks` 列出同一目标上主播放时钟峰值超过 1 的目标。`sustainedGrowth` 仅在换装三轮的同一基准状态比较仍存活的对象总数，连续两次上升才提示。无对应计数或窗口缺测时返回 `null`。释放完整的对象计 0，缓存、估算字节和系统显存不参与判定。增长提示需对照更多轮、释放次数和缓存上限复核，不直接判定泄漏。

### 合成结果样表

以下只演示脚本测试夹具中的数值，不能作为设备实测。

| 工况 | 策略 | CPU 中位数 | 私有工作集 | 单进程引擎峰值 | 专用 / 共享显存 | 结论 |
| --- | --- | --- | --- | --- | --- | --- |
| image 待机 | baseline | 3% | 300 MiB | 5% | 1 / 4 MiB | 合成对照 |
| image 待机 | saver | 3% | 300 MiB | 3% | 1 / 4 MiB | 引擎中位数差 −2 个百分点 |
| double 待机 | baseline | 3% | 300 MiB | 缺测 | 缺测 | 未获得进程 GPU 计数器 |
| copies 待机 | baseline | 缺测 | 缺测 | 缺测 | 缺测 | 首轮发生进程替换，保留 59 个有效区间 |
