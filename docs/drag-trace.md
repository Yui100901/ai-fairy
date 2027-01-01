# Windows 双窗口输入记录

用于 [#754](https://github.com/Yui100901/ai-fairy/issues/754)、[#759](https://github.com/Yui100901/ai-fairy/issues/759) 和 [#762](https://github.com/Yui100901/ai-fairy/issues/762)。目标是区分正常点击、单独抬起和只响应抬起的控件动作，并对照桌宠发起系统拖动、应用跟手和菜单恢复位置的时机。一次启动只做一个动作，各端使用相同的匿名轮次编号。所有日志留在本机。

## Windows 原生路由观测

使用下述 Windows 调试开关才会生成原生记录。查看一次由透明位置直达可见部位的操作时，先找 observer 的 hole → solid，再看窗口线程的复核、按键推迟和穿透调用。对照完整窗口日志与实际按键，不能把启动阶段首次 solid 当成当次手势的落点。

| 原生事件 | 判读 |
| --- | --- |
| route-sample | observer 表示现有观察循环的采样。web、poll、apply 分别是由页面、观察循环、遮罩应用请求复核，成功排队后在窗口线程重新取样。来源指占到该次复核机会的路径。 |
| route-held | 既有按键检查要求暂缓切换。保留原路由，等待下次重新取样。不能从缺失该事件推断按键已松开。 |
| pass-on、pass-off、pass-error | 忽略或恢复鼠标的调用返回成功，或调用失败。直接请求的来源 through、interaction、empty 分别代表整窗切换、互动占用、空遮罩恢复。 |
| route-stale | 复核前已不满足自动切换条件，或调用返回时原生遮罩修订已变。后者保留原候选的修订，不把旧结果当作最新状态。 |

每项可附 origin、revision、hit。原生修订包含互动等状态变化，不等同视频帧号。solid / hole 仅反映当前原生遮罩在有效采样点的判断，点无效、行缺失和直接切换时为 unknown。重复的观察和窗口线程采样分别压缩，连续按住且命中不变时也会合并。保留首条状态，不按每次姿势更新抄录。判读修订时使用对应事件本身的值，不按记录间隔推算轮询次数或系统投递延迟。没有额外轮询，不保存鼠标坐标、遮罩行或窗口内容。

## 准备独立版调试样例

使用单独的开发检出和测试账号，准备 Windows MSVC、WebView2、项目锁定依赖和带 Tk 的 Python 3.8 或更高版本。先关闭同一实例的旧进程。以下 PowerShell 命令均从仓库根目录执行。每轮更换编号，限 1–48 个英文字母、数字、下划线或短横线。

在第一个终端打开下层对照窗，让控件铺满预期落点。调整窗口后再开始。关闭时才写文件，已有同名文件会被拒绝。

```powershell
python -B scripts/drag-trace/lower.py --run W01 --mode button --geometry 640x480+0+200 --output "$env:TEMP/lower-W01.json"
```

在第二个终端构建并启动。使用内置样例验证工具，实际角色、安装包与原速回归另外记录。已发布的 EXE 不能通过环境变量开启此工具。

```powershell
$env:NODE_ENV = 'development'
$env:VITE_FAIRY_DRAG_TRACE = '1'
pnpm build:solo
Remove-Item Env:NODE_ENV, Env:VITE_FAIRY_DRAG_TRACE

$env:FAIRY_DRAG_TRACE = 'W01'
$env:FAIRY_DRAG_WINDOW = 'solo-view'
$env:FAIRY_DRAG_DEVTOOLS = '1'
cargo run --manifest-path src-tauri/Cargo.toml --locked --features solo-example --bin fairy-solo
```

- 前端要求 Vite 开发态和显式开关。只改 `--mode` 不够。Rust 记录限 Windows debug、非兼容浮窗，按启动时的窗口标签精确匹配。最后一个开关只在满足这些条件时打开该窗口的本地开发者工具，不修改焦点策略。
- 小屋对照可在启动前设置同样的三个原生变量，将窗口标签换成该次运行的目标浮窗，例如首个 `fairy-view-1`。设置 `$env:VITE_FAIRY_DRAG_TRACE = '1'` 后用 `pnpm tauri dev`。重建浮窗会更换标签。一次只显示一只，先确认控制台属于目标桌宠。
- 在目标控制台执行 `await window.fairyDragTrace.start('W01')` 并等待完成。将开发者工具移出落点。不要在记录期间隐藏、重载、换装或替换桌宠。重新挂载会丢弃未导出的页面记录。

## 一轮采样

1. 保持同一显示器、DPI、体型、起点和落点。只做一次操作，等窗口停稳。不要点下层控件来结束记录。
2. 在上述控制台执行 `copy(window.fairyDragTrace.finish())`。在另一个 PowerShell 窗口保存到新的 UTF-8 文件，例如 `Get-Clipboard -Raw | Out-File -Encoding utf8 -NoClobber "$env:TEMP/pet-W01.json"`。记录结束后页面监听即撤销。
3. 用标题栏关闭下层窗。正常退出桌宠，让原生宿主在临时目录独占创建 `fairy-drag-W01.json`。强行结束可能没有文件。不要复用编号。用以下命令核对三份记录。

```powershell
python -B scripts/drag-trace/analyze.py --input physical --case fast "$env:TEMP/pet-W01.json" "$env:TEMP/lower-W01.json" "$env:TEMP/fairy-drag-W01.json"
```

原生文件缺失时可省略最后一个文件，报告中将没有 native，穿透状态记为未知。测试完成后清除终端中的测试变量，用普通环境重新运行 `pnpm build:solo`。仅在本机保留必要记录，勿分发调试产物。

## 对照矩阵

物理鼠标 `physical` 与既有自动化 `automation` 分组，每格分别使用 `--mode button` 和 `--mode release`。两种控件旁观自身收到的按下和抬起，普通按钮按 Tk 默认语义产生 click，另一种只在抬起时触发 release-action。先在无遮挡区域做完整点击校准，校准单独编号、单独记录。轮次记录带上构建、环境、方式、实际完成次数、未完成原因和是否启用调试。保留关闭探针的对照。

| --case | 现场动作 |
| --- | --- |
| fast | 探头拖回，自动化复测原先按住约 20–40 ms 的场景 |
| held | 相同落点，按住慢拖，停稳后松手 |
| free | 从自由位置拖动，保留真实拖动路径 |
| restore | 通过菜单恢复自由位置，检查菜单松手和窗口移动 |
| transparent | 点击透明缝、裁剪区或旧手位，检查下层完整按下、抬起和动作 |

## 如何读记录

- 每个来源以自己的 seq 和相对毫秒 ms 排序，startedAt 是启动时的 Unix 毫秒，供人工定位。原生记录覆盖窗口启动到应用退出，可能包含准备和退出操作。不要跨进程相减时间、合并时钟或据此推断系统消息数。
- pet 的 capture / lost 是 DOM 指针捕获变化。drag、grip、x11、confirm、lock、unlock、edge-restore 是前端路径或请求，grip 可能在首次跟手前结束。move 是本窗移动回调，move-unavailable 表示订阅不可用。dragAfterPointerUp 只在单次按下、松手和系统拖动请求顺序明确时给出布尔值。firstMoveAfterPointerUp 比较这次按下后的首个移动回调与松手的先后。仅表示页面收到回调的顺序，缺失或含糊为 null。
- native 的 lock / unlock 是本窗交互状态更新，drag 仅标记独立版调用系统拖动，move 是原生窗口移动通知。pass-on / pass-off 表示请求忽略或接收鼠标事件的 Tauri 调用返回成功，pass-error 表示失败。重复请求可能同值，不能证明系统已投递到哪一层。
- 分析器按各窗的鼠标 down / up 独立配对，不把 pointerup 和 mouseup 相加。pairs 给出本窗按下和抬起序号与回调间隔，unpairedUp / unpairedDown 是没有配对的序号。单独抬起、按钮点击和仅抬起触发分别计数。空记录需结合校准、完成情况和原日志复核。
- 每端最多 2,048 条。分析器拒绝有丢弃、错轮、字段不符、序号中断、时间倒退或超过 512 KiB 的文件。工具不记录坐标、窗口标题或事件载荷，不安装全局钩子，不拦截或转发输入。启动开发者工具会影响焦点和时序，不能据此给操作系统或应用定责。

本地回归可运行 `python -B -m unittest discover -s scripts/drag-trace`。Tk 控件测试需要图形环境。另有 `src/pet/dragTrace.test.tsx` 和 Rust `desktop::input::trace` 测试。

## 区分已移动、失捕和只有抬起

对照 [#754](https://github.com/Yui100901/ai-fairy/issues/754) 与 [#759](https://github.com/Yui100901/ai-fairy/issues/759) 时，在同一小屋和相同目标上分别做系统拖动与打开提起后的跟手拖动。记录物理鼠标或自动化、左右探头或自由位置、有没有实际位移、是否出现落地反馈。无位移轮单独列出。等静默核验结束后再导出，不要用一次补点来结束采样。

- `pet.captureLoss` 为 `without-up` 表示捕获后发生失捕，页面没有收到 pointerup。`before-up`、`after-up` 分别标记失捕相对松手的顺序。取消、多个手势或证据不足时为 null。失捕本身不证明手指已经松开。
- 系统拖动中的 `lock-ok` / `lock-error` 和 `drag-ok` / `drag-error` 只表示页面收到了对应请求的成功或失败回执。即使拖动请求成功，窗口也可能没移动。核验结果见 `pet.confirmation`。单次系统拖动或跟手核验明确返回 true、false、null 时分别为 `confirm-yes`、`confirm-no`、`confirm-unknown`。false 也可能是宿主无法确认。旧记录、无回执、错序和多次核验均保留 null，不能按零位移统计。
- `native.locks` 按原生序号列出每次 lock，以及前后相邻的穿透请求结果 before 和 after。相同毫秒仍保留先后。after 只查到下一次 lock，可能在 unlock 后出现。保留 pass-error，不推测实际窗口样式。先筛选已移动的对照轮，再比较 lock 前的 pass-on/off 与 `lower.onlyUp`。后者只在下层仅有一次 up、可伴一次 release-action 时成立，触发次数见 counts。
- 读取旧版三字段事件时不会填造额外信息。新版原生记录可附 `origin`、`revision` 和 `hit`。revision 是原生遮罩状态修订，互动和整窗穿透变化也会递增。hit 为 solid、hole 或 unknown，无法取到有效点及直接请求不推断像素命中。`native.firstSolid` 是该窗口记录中首个有效实心采样，可能发生在正式动作之前。

## 稳定窗口的点击对照

[#762](https://github.com/Yui100901/ai-fairy/issues/762) 需分开统计工具拒绝和真正落入下层的整次点击。下层保持非置顶，校准、直达和同点预悬停分别开轮。保持窗口位置、层级和姿态稳定，区分待机与转身动画。每轮保存独立的页面和下层记录，原生文件可选。没有原生记录时可以在同一稳定窗口连续开始和结束页面轮次，但下层也需按轮次单独记录。不要把覆盖多次操作的原生长日志当作多个独立样本。

在日志目录创建 UTF-8 清单 `trials.json`，以下是一轮的示例。

```json
[
  {
    "run": "W01", "input": "automation", "path": "direct", "delivery": "sent",
    "target": "visible", "model": "3d", "side": "left", "scale": 150,
    "pet": "pet-W01.json", "lower": "lower-W01.json", "native": "fairy-drag-W01.json"
  }
]
```

| 字段 | 填写方法 |
| --- | --- |
| input、path | physical 或 automation。由透明区直达用 direct，同点预悬停用 hover，校准用 calibration |
| delivery | 确实投递用 sent，只有自动化工具明确在按下前拒绝才用 refused，不能确认用 unknown |
| target、model、side、scale | 预期目标 visible / transparent，2d / 3d，left / right，系统缩放 100 / 150。分别测两耳及旁边透明区 |
| pet、lower、native | 同一目录内的普通 JSON 文件名，主体限 1–80 个英文字母、数字、下划线或短横线。无原生文件时省略 native |

在仓库根目录运行 `python -B scripts/drag-trace/clicks.py "$env:TEMP/trials.json"`。清单限 64 KiB、1–128 个不重复编号。每份记录沿用单轮上限。单轮的路由细节仍可用 analyze.py 加 `--case direct`、`hover` 或 `calibration` 查看。

- trials 显示每轮观察，groups 按上述条件、下层控件和有无原生记录分别汇总。仅当目标为 visible 才把 lower-click 列为疑似整次漏点。点击透明处的 lower-click 是对照。
- pet-click、lower-click 都要求同一侧依次有 down、up、click。lower-release 是只响应抬起的控件收到完整按下、抬起并触发动作，lower-up-only 是只有抬起、可伴随该动作。both 表示两侧都有按键相关事件，不一定都发生了完整点击。
- refused 只计明确拒绝且两边无按键的轮次。若声明拒绝却出现按键，记 conflict。empty 表示没观察到按键，incomplete 表示单边序列不完整或重复。保留这些记录，不计为上层成功。

## 多轮拖动复核

[#754 实鼠验收](https://github.com/Yui100901/ai-fairy/issues/754#issuecomment-8282804611) 已关闭。[#759 实鼠验收](https://github.com/Yui100901/ai-fairy/issues/759#issuecomment-8284406855) 也已关闭。极短自动化拖动后下层孤立抬起、失捕后未移动分别由 [#780](https://github.com/Yui100901/ai-fairy/issues/780) 的 A、B 两组继续观察。只在有新的复现或对照记录时汇总，不用时长判断是否属于故障。

同一构建、角色、体型和显示环境使用一份清单。先核对窗口前后位置，在日志目录写入 UTF-8 的 `drags.json`。以下示例没有预设是否移动。

```json
[
  {
    "run": "D01", "input": "automation", "case": "fast", "side": "left",
    "scale": 150, "movement": "unknown",
    "pet": "pet-D01.json", "lower": "lower-D01.json", "native": "fairy-drag-D01.json"
  }
]
```

从仓库根目录运行 `python -B scripts/drag-trace/drags.py "$env:TEMP/drags.json"`。沿用点击清单的 input、scale、编号、同目录文件与大小限制。缺少原生记录时省去 native。各端文件都要完整，不能把一次操作拆成多轮。

- 探头用 fast 或 held，side 填 left 或 right。自由位置的 side 填 free，case 按快慢填 fast 或 held，未区分快慢可填 free。movement 按实际观察填写 moved、stationary、unknown。移动通知、失捕、确认回执不能单独替代位移观察。每轮只做一次系统拖动或应用跟手。取消、多次手势、未发起拖动、菜单恢复和校准需另存，用单轮分析器复核，不纳入拖动分母。
- 可选 delivery 沿用点击清单的填写规则。excluded 单列按下前被拒、两端均未见按下、仅见其他按下或与拒绝声明冲突的尝试。只有页面收到唯一一次 pointerdown 且确实申请拖动，才纳入 groups。
- trials 中的 fromDownMs 按页面序号计算，从本轮 pointerdown 到 drag、grip 或 x11 请求、pointerup、首个 move 回调和单次捕获后的失捕。缺失保留 null。beforeLastLock 是原生记录最后一次 lock 之前最近的穿透调用结果，含失败。若 nativeLocks 多于一次，应回看原始序列确认归属。不要用跨进程时差推断系统投递或拖动是否生效。
- groups 按输入、操作、侧别、缩放、位移、下层控件、实际请求路径和有无原生记录分开。lower 分列 empty、up-only、click、release、incomplete 各有几轮。releaseActions 是下层 release-action 的事件总数，upOnlyActions 仅统计孤立抬起轮中执行的动作，二者有重叠。普通按钮仅在依次收到 down、up、click 时才计完整点击。

## 首次点击的证据与分母

[#762 常规实鼠验收](https://github.com/Yui100901/ai-fairy/issues/762#issuecomment-8284407667) 已完成。极短输入的首次投递归 [#783](https://github.com/Yui100901/ai-fairy/issues/783)。仍用 clicks.py 和上面的点击清单，path 可另填 switch，表示同一窗口从另一侧耳朵直接移入，side 填本次目标侧。一次按下单独记录，别将前一次定位点击写进同一轮。

- target 是预期位置。现场独立确认按下当帧的可见性、遮挡和窗口层级后，另填 `"verified": "visible"` 或 `"verified": "transparent"`。缺证据时省略或填 unknown。参考截图、原生 firstSolid、工具预判、下层点击本身都不足以证明按下当帧的命中。物理坐标和原始画面只留现场，按编号对照。
- trials 保留原始分类 outcome，另报 evidence。review 在相同条件下合计各投递状态，分列按下前拒绝 refused、未见按下 no-down、透明处合法穿透 transparent、可见处上层完整点击 upper、可见处下层完整点击 lower、证据不足 inconclusive。两侧都有按键、记录冲突或目标不符时不计完整命中。
- eligible 仅统计普通按钮对照中明确已发送、预期和实测均可见、非校准且只有一方完整接收的 upper 与 lower。lowerRate 为 lower / eligible，零分母返回 null。例如工具在按下前拒绝 8 次，实际投递 0 次，比例未知。旧清单仍可统计事件，缺少 verified 时不会按计划落点算漏点率。

## Linux X11 对照（#788）

X11 的窗口管理器可能在左键已松开后才收到系统拖动申请，也可能接管指针而使页面看不到抬起。小屋和独立版现在按 GTK 实际连接选择路径。在 X11 普通拖动中，页面保留指针捕获，移动时至多保留一个在途请求，静止时没有跟手轮询。Rust 核对当前调用窗、可见状态、交互锁、原件修订或独立版票据。GTK 在主线程同时读取本窗内的指针位置和左键状态，只在按住时按局部锚点移动本窗。页面不能指定桌面坐标、其他窗口或抛掷权限。松手后按宿主读取的起止窗位决定是否落地。Wayland 继续使用系统拖动和普通标题栏。分身定位、主动提起和抛掷另走原有路径。

1. 在独立的 X11 桌面记录窗口管理器、是否合成、系统缩放、版本和素材。铺好非置顶下层控件，每轮用独立编号。先确认可见部位点击到达桌宠，透明空白点击完整到达下层。兼容普通窗另测标题栏，不检查透明穿透。
2. 在头部按下左键，分段横移 96 像素并松手。分别覆盖 20–40 毫秒自动化快拖、约 540 毫秒慢拖、按住静止一秒后继续移动、Shift 精确放置。用 XQueryPointer 确认左键状态。用 `xdotool getwindowgeometry --shell 窗口编号` 分别在按下前及松手后约 80、460、1500 毫秒读取窗位，兼顾零位移和实际移动。
3. 无键横移 34、纵移 32 像素，核对窗口没有继续跟随。零位移不应提示「安全着陆」。再做一次正常拖动，核对无需先补点一次即可移动。分别用普通按钮和仅松手控件核对下层是否出现孤立抬起或动作。
4. 另测中途失焦、取消、找回、隐藏与再次召唤。旧动作不得在窗口恢复后继续移动。一次只操作同一只，分开记录实鼠和自动化、正式版和调试版。开发版开启页面记录后，x11 每次拖动只记一次，drags.py 按 x11 另组汇总。此处不产生 Windows 原生记录，Linux 结果不能替代 #780 的 Windows 复验。
