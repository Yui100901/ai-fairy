# 本地 VRM 人形显示

[形象约定](model-format.md)和[GLB 实时绘制](glb-rendering.md)同样适用。当前支持自包含的 VRM 1.0。常见的 VRM 0.x 会明确提示先转换版本。缺少有效人形骨骼、作者或许可元数据时拒绝导入，避免按普通 GLB 加载后丢失使用条件。

## 加载与交互

- 使用 three 0.188.0 和 [@pixiv/three-vrm 3.7.0](https://www.npmjs.com/package/@pixiv/three-vrm/v/3.7.0)。VRM 专用分块只在核准的 VRM 播放计划中动态加载。插件与 GLB 共用内存贴图解码及 URL 拒绝规则。缩略图由原生层单独处理。无须摄像头、麦克风、对话模型或网络。
- 以 VRM 1.0 的 +Z 正面朝向相机，从标准骨骼的前臂方向计算垂臂姿态。映射了内嵌动作时，保留片段对原始骨骼的控制。无片段时，聆听或触摸会轻微侧头，疲惫或打盹会低头。调整朝向和构图仍走原有视口逻辑。
- 先核对模型是否提供目标表情。开心、触摸、玩耍、完成和恢复使用 `happy`，疲惫用 `relaxed`，打盹用 `blink`，低额和耗尽用 `sad`，说话用 `aa`，聆听用 `surprised`。思考和打盹可改变模型自身的视线。缺少相关能力时保持基础形象。每只精灵独立解析骨骼、形变与材质状态。
- 支持普通材质及 MToon 材质。动态贴图或播放中的片段可驱动时钟。静态表情和弹簧链本身不会启动常驻循环。轻量模式或持续压力下不推进弹簧，减动保留首姿。隐藏和换装由宿主停止时钟并释放实例，材质清理包含着色器引用的纹理。
- 随安装包保留 [pixiv MIT 声明](../public/three-vrm-LICENSE.txt)与 [three.js MIT 声明](../public/three-LICENSE.txt)。渲染代码的许可不授予模型或贴图再分发权。使用者仍需核对模型署名、使用限制及附加条件，不能将私人模型自动加入分享包。

## 复跑

```sh
pnpm exec vitest run src/appearance/three src/appearance/modelBudget.test.ts src/appearance/model3d.test.ts
node scripts/check-render-output.mjs
```

单元测试在内存构造 VRM 1.0 骨架、形变和可选能力，验证版本、使用条件、姿态、双实例表情、MToon、弹簧开关和缺失能力。图形验证另用 [#150](https://github.com/Yui100901/ai-fairy/issues/150) 的合成样例，在该生成器可用的版本运行 `node scripts/generate-models.mjs`。按照 [GLB 浏览器复核步骤](glb-rendering.md)打开开发页，选择生成的 M03.vrm 和 M01.glb。调试入口只供合成数据使用。

```js
const { vrmFrames } = await import('/src/appearance/three/tests/frames.ts')
const files = document.createElement('input')
files.type = 'file'
files.multiple = true
files.onchange = async () => {
  const sample = name => Array.from(files.files).find(f => f.name === name).arrayBuffer()
  console.table(await vrmFrames(await sample('M03.vrm'), await sample('M01.glb')))
}
files.click()
```

## 2026-12-29 软件 WebGL 2 结果

Chromium 158、ANGLE SwiftShader，独立 Vite 测试入口沿用桌面生产 CSP，仅提供本地测试页和编译模块。先显示 M01 与 M02，只请求了测试入口与 GLB 引擎。随后首次显示 M03 才请求 VRM 分块，无其他网络请求。M03 为本项目生成的 VRM 1.0 方块人形，有 `happy` 头部形变，无封面及内嵌动画。测量帧为 160 × 160，取 alpha ≥ 24 的像素。

| 步骤 | 结果 |
| --- | --- |
| M03 透明首帧 | 3,699 个有效像素 |
| 第一只切换到 happy | 3,585 个有效像素，遮罩变化 366 个像素 |
| 第二只使用相同模型，保持待机 | 相对待机遮罩变化 0 个像素 |
| 释放第一只，换成 M01，再恢复 M03 | 已释放场景的上下文计数为 0，恢复后遮罩变化 0 个像素 |

另在 M03 副本的材质上声明 `VRMC_materials_mtoon` 1.0，复跑得到相同的透明遮罩。上述数据覆盖合成几何和真实加载器，在浏览器内用软件光栅化绘制。尚无经授权的第三方 VRM 样例。真实模型兼容性、Windows WebView2、桌面穿透、硬件 GPU 性能及电量留给 [#149](https://github.com/Yui100901/ai-fairy/issues/149) 单独验收。
