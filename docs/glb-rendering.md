# 本地 GLB 实时绘制

本页记录 [#145](https://github.com/Yui100901/ai-fairy/issues/145) 的引擎验收。支持范围与导入约束见[形象约定](model-format.md)，角色模型的使用条件由作者单独约定。

## 渲染边界

- three 0.188.0 和同包 GLTFLoader 随应用离线构建。仅选用三维目标时动态加载。完整 MIT 声明随应用放在 [three-LICENSE.txt](../public/three-LICENSE.txt)。类型定义仅在构建时使用，版本及体积见[依赖核对](model-libraries.md)。
- 加载器接收原生端核准的自包含 GLB 字节。禁用 URL 请求，内嵌 PNG/JPEG 直接从缓冲区创建 ImageBitmap，不需要放宽桌面内容安全策略。纹理解码错误会令本次加载失败，避免丢失透明通道后继续显示。含 VRM 元数据的模型必须走专用入口。
- 透明 WebGL 2 画布与显示用的 2D 画布分离。每次绘制完成后同步复制当前帧，画面可以继续交给原有命中与分身接口。只在加载时按可见网格计算边界，用竖直跨度和水平旋转所需宽度的较大值取景，默认最多占画面边长的 77.5%。朝向和偏移作用于外层节点，不改原始网格。正 x 向右，正 y 向下，1 对应半个画布边长。
- 打开时按本只的取景计算顶点投影，没有自定义值时跟随作者。按 160 CSS 像素预览换算，画面内宽度或高度不足 1 像素时会提示调整取景并使用可用的后备形象。可以改变水平朝向、缩放或偏移来重试，也可以点「跟随形象取景」恢复作者选项。
- 调整取景时复用初始边界，避免每帧遍历模型。动作中暂时侧身不会改变初始取景。部位标定使用独立相机，可以转到薄片的侧面再转回。
- 桌面和预览会检查透明材质。MASK 的基础不透明度低于裁切阈值时，相关网格不参与取景，等于阈值仍可见。纹理也可能遮掉整个角色，播放器复用首帧的透明度数据检查画面。静态形象在调整取景后重新检查。动画开头允许两帧过渡，第三帧仍全透明则提示并尝试后备形象。不会改写本只的显示偏好。
- 原件各自持有场景与动画混合器。按片段序号与动作回退链选取动作。没有对应片段则保持静态姿态。减动只取片段首姿，调整视角和分辨率不重置播放时间。引擎由宿主推进，不自行启动循环。
- 关闭、取消、上下文丢失时释放混合器、材质、几何体、骨骼、纹理、ImageBitmap 和画布。失败后由宿主决定回退和手动重试。诊断中的字节估算只含去重后的网格缓冲与按 RGBA8 估算的解码图像，不含驱动分配、渲染目标和多级纹理。

## 可重复检查

```sh
pnpm exec vitest run src/appearance/three
node scripts/check-render-output.mjs
```

第一条实际解析合成 GLB，检查片段、同模型双实例、取消、纹理归还和能力缺失。单元测试不使用 GPU。第二条检查生产入口的静态导入和测试代码隔离。

复核真实画面时使用 [#150](https://github.com/Yui100901/ai-fairy/issues/150) 的离线生成器 `node scripts/generate-models.mjs` 产生 M01.glb 与 M02.glb。仅使用这两个测试文件，不将用户模型传入调试入口。在本地 Vite 开发页打开控制台，执行以下代码并选择这两份文件。

```js
const probe = await import('/src/appearance/three/tests/frames.ts')
const files = document.createElement('input')
files.type = 'file'
files.multiple = true
files.onchange = async () => {
  const sample = name => Array.from(files.files).find(f => f.name === name).arrayBuffer()
  console.table(await probe.glbFrames(await sample('M01.glb'), await sample('M02.glb')))
  console.table(await probe.textureFrame())
}
files.click()
```

## 2026-12-29 软件 WebGL 2 记录

在 Chromium 158、ANGLE SwiftShader 下以 Vite 构建独立测试入口，使用桌面生产 CSP，仅允许本地测试页和编译模块。其他网络请求为 0。按 alpha ≥ 24 统计有效像素，比较的是两帧透明遮罩的对称差。不同驱动的抗锯齿结果可能略有差异。

| 合成输入 | 条件 | 有效像素 | 与起始帧不同的遮罩像素 |
| --- | --- | ---: | ---: |
| M01 静态 | 160 × 160 正面 | 10,743 | 0 |
| M01 同一目标 | 旋转 75° | 7,894 | 5,067 |
| M01 旋转后 | 320 × 320 | 31,112 | 尺寸不同 |
| M02 动画 | 160 × 160，Hop 起始 | 10,743 | 0 |
| M02 同一目标 | Hop 0.5 秒 | 10,693 | 6,238 |
| M01 保持侧面 | M02 播放期间 | 7,894 | 0 |
| 内嵌 PNG 三角形 | 160 × 160，1 张纹理 | 7,812 | 静态 |

另用 `WEBGL_lose_context` 触发一次上下文丢失，收到一次回调。原场景拒绝后续绘制，重复销毁后场景、上下文、几何体与纹理计数均为 0。以上为真实几何的浏览器软件渲染结果。Windows 桌面透明穿透、WebView2 兼容、实际 GPU 和能耗仍待 [#149](https://github.com/Yui100901/ai-fairy/issues/149) 实测。

## 与显示宿主联调

`pnpm exec vitest run src/appearance/modelPlayer.test.tsx` 使用本地命令和绘制替身。每个实例先核准本次播放计划，再对同一窗口、同一包和资源编号共用一次在途字节读取。两份姿态、动作混合器和时钟独立。切换动作、视角和分辨率复用已解析场景。静态目标不设连续时钟，帧率、降级与并发见[预算](model-budget.md)。

显示面从独立 WebGL 画布同步复制到原有透明画布。隐藏 5 秒后继续观察 10 秒，两个目标没有新增绘制，恢复后各一个时钟。可见性变化和卸载均使旧代返回值失效。模拟上下文丢失后依次检查独立二维形象、静态封面和内置占位。切换动作不会自动重试，显式更新 revision 才会重建失败目标。以上不含系统选择器、原生窗口命中或实机 GPU 验收。
