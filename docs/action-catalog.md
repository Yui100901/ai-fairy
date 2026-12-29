# 动作目录与发布

## 角色包或独立库

安装[角色包 v3](pack-format.md#v3-自定义动作)后，目录会列出该副本的动作。内置、安装副本、独立库和工作台分别对应 `builtin`、`pack`、`library` 和 `studio`。显示名称可以重复。引用时使用来源、动作 ID 和修订号。同一角色包的不同安装副本各有自己的来源 ID。单独导出动作库只输出公开规则和时间线，保留依赖声明，媒体、绑定覆盖、安装路径和实例资料留在本机。

`src/appearance/builtinActions.json` 是原生和浏览器共用的基础库，包含 15 个通用动作和 26 个双宠片段。浏览器只提供离线预演。桌面程序通过 `queryCatalog` 读取当前快照，支持按来源、动作、入口、标签、人数和事件筛选。列表查询不解码模型、音频或图片。`readLibrary` 返回当前可以运行的定义，已补齐依赖。发布、回滚或卸载后，订阅 `onCatalogChanged` 的窗口重新查询，卸载时按 `removed` 来源取消会话。

## 独立库示例

这是一个只用到一个外部原子的独立动作库。保存为 UTF-8 的 `actions.json`。

```json
{
  "format": "ai-fairy-actions",
  "version": 1,
  "id": "tea",
  "major": 1,
  "revision": 1,
  "dependencies": [
    {"sourceId":"builtin","major":1,"actions":["core:playing"]}
  ],
  "atoms": [
    {"id":"tea:bite","name":"咬一口","durationMs":1200,"tags":["点心"],
     "entries":["demo","shortcut"],"markers":[],"fallback":"core:playing"}
  ],
  "composites": [],
  "rules": []
}
```

- `version` 为协议版本。`major` 为库主版本，省略时为 1。每次发布提高 `revision`，已发布的修订不能覆盖。内置来源及 `pack-` 前缀保留给宿主。
- `dependencies` 最多指定 32 个来源。每个来源按主版本匹配，并列出需要的动作 ID。编译会锁定来源、确切修订和内容摘要，拒绝重复声明、同一 ID 多个定义和循环依赖。缺少来源或版本不兼容时，受影响的动作、组合和规则显示原因。恢复匹配版本即可重用原引用。
- `hidden` 可列出不对外展示的动作 ID，库内引用继续有效。快捷入口和规则仍要经过宿主的权限检查。
- 可选能力与时间线约束见[动作协议](action-protocol.md)。导入和发布均检查数据，未声明字段、远程链接和脚本不会作为配置载入。

## 发布与回滚

工作台可以保存未完成的草稿。预检检查动作、依赖和受影响的引用。文件选择器导入时，确认前再次读取原文件。如果当前目录、草稿或依赖在预检后改变，请重新预检。发布不会给任何精灵开启权限。

本机档案的 `actions-v1` 目录分开保存 `drafts`、`snapshots` 和 `catalog.json`。只有索引中记录的已验证修订可用于回滚。程序先保存不可覆盖的快照并回读，再通过同目录临时文件原子替换索引。切换失败时原目录继续生效。运行中的会话使用启动时取得的动作计划。编译缓存使用协议、来源内容和依赖指纹，重启时从已验证快照重新编译。

使用 `cargo test --manifest-path src-tauri/Cargo.toml --locked --bin ai-fairy packs::catalog` 和 `pnpm exec vitest run src/appearance/catalog.test.ts` 可复测目录行为。真实安装、升级和桌面验收另见 #124 和 #193。
