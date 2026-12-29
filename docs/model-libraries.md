# 本地三维渲染依赖

本页记录 [#134](https://github.com/Yui100901/ai-fairy/issues/134) 的选型和验证边界。接入时分别在 [#145](https://github.com/Yui100901/ai-fairy/issues/145) 和 [#146](https://github.com/Yui100901/ai-fairy/issues/146) 固定直接依赖和锁文件，按[显示契约](rendering.md)验收。

## 版本与成本

| 包 | 精确版本 | 作用 | npm 压缩包，字节 | 展开，字节 | 许可 |
| --- | --- | --- | ---: | ---: | --- |
| [three](https://www.npmjs.com/package/three/v/0.188.0) | 0.188.0 | WebGL 2 渲染、基础材质、动画和 GLTFLoader | 4,490,394 | 19,225,311 | MIT |
| [@types/three](https://www.npmjs.com/package/@types/three/v/0.188.0) | 0.188.0 | 仅开发时类型检查 | 412,056 | 2,139,916 | MIT |
| [@pixiv/three-vrm](https://www.npmjs.com/package/@pixiv/three-vrm/v/3.7.0) | 3.7.0 | 在同一 GLTFLoader 上注册 VRM 插件 | 607,739 | 2,659,196 | MIT |

2026-12-29 在仓库外使用 Node.js 24 和下列命令读取每个包的 `size` 与 `unpackedSize`。统计范围为各自的发布包，含示例、声明和多种构建，未叠加间接依赖。GLTFLoader 的 119,952 字节源码已计入 three。客户端的增量应在接入后单独核对生产构建、懒加载分块和安装包大小，GPU 成本另按[同机采样方法](gpu-measurement.md)记录。

```sh
npm pack --ignore-scripts --json three@0.188.0 @types/three@0.188.0 @pixiv/three-vrm@3.7.0
```

VRM 插件声明 `three >=0.137`。在独立目录安装上述版本并用 `npm ls three` 核实，插件及各子模块共用一个 three 0.188.0。用本地生成的无纹理三角形 GLB 分别在普通加载器和注册 VRMLoaderPlugin 后调用 `parseAsync`，均解析到一个网格、三个顶点。此处只验证模块加载和 GLB 解析，尚不涵盖人形模型、WebGL 绘制或真实设备。

## 随应用离线加载

- 限定 Vite 的动态导入目标。选择可见三维形象时才加载 three 和 `three/addons/loaders/GLTFLoader.js`。仅识别为 VRM 时加载插件。纯 2D、封面和列表路径不初始化引擎。运行 `node scripts/check-render-output.mjs` 检查初始 JS 依赖。
- [WebGLRenderer](https://threejs.org/docs/pages/WebGLRenderer.html) 需要 WebGL 2。独立离屏画布用于绘制，输出到原有显示帧。能力不足、上下文丢失或首帧失败时报告原因，按原契约回退并提供重试，保留实例选择。
- [GLTFLoader](https://threejs.org/docs/pages/GLTFLoader.html) 只接收已核准的自包含二进制。禁止由模型指定外部资源、脚本或解码器。运行时无需 CDN 或安装命令。首批不配置 Draco、Meshopt、KTX2 解码器，依赖这些能力的模型需先在作者端展开。
- [three-vrm](https://github.com/pixiv/three-vrm) 负责解析人形能力和材质。按版本检查 VRM 扩展并保留使用条件。清理时释放每个实例的动画、场景、材质、几何体、纹理及渲染资源。由加载器创建的 ImageBitmap 需在最后一个使用者释放后显式关闭。

## 分发边界

随客户端分发运行时代码时，保留实际打包组件的版权声明和完整 MIT 许可，包括 three.js authors、pixiv Inc. 的声明与免责条款。升级时核对各包自带的 LICENSE 和构建中包含的间接依赖。仅开发用的类型声明由 Microsoft Corporation 署名，若另行分发声明也需保留许可。不得依赖压缩工具自动保留注释。

用户模型、动画、贴图和封面各有独立的授权条件。导入时展示作者和使用限制，不自动授权再分发，不把本地模型加入应用安装包、公共仓库或角色分享包。
