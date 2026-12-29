# AI Fairy 动作协议 v1

动作库 `ai-fairy-actions` v1 是 2D、GLB、VRM、单宠和多宠共用的数据契约。协议只描述动作、能力、时间线和引用，不读取模型或音视频、不访问网络、不调度窗口，也不携带实例、凭据或本机路径。

跨端操作名固定为 `catalog.query`、`action.inspect`、`session.start`、`session.ack`、`session.control`、`library.validate`、`library.publish`、`binding.patch`、`rule.patch`；它们只作为协议边界，不代表本 PR 已接入窗口或媒体执行器。

机器可读 Schema：`schemas/ai-fairy-actions-v1.schema.json`。可复用样例：`schemas/ai-fairy-actions-v1.sample.json`。TypeScript 校验器位于 `src/appearance/actionProtocol.ts`，原生 Rust 校验器位于 `src-tauri/src/packs/actions.rs`。

## 稳定标识与限制

动作 ID 使用 `namespace:key`，两段各为 1–32 个小写字母、数字、`_` 或 `-`。名称只用于展示，不能作为引用。内置动作保留 `core` 命名空间；旧中文键只在适配层转换，协议内部不使用展示名。

| 项目 | 上限 |
| --- | ---: |
| 原子 / 组合 / 规则 | 256 / 128 / 256 |
| 角色槽 | 1–3 |
| 组合分段 / 每段步骤 | 16 / 64 |
| 展开路径 | 1024 步 |
| 单条路径 | 60 秒 |
| 时间单位 | 整数毫秒，左闭右开 |

组合只允许有限引用，校验器拒绝重复 ID、未知引用、循环或不可达分段、身体/运动轨道重叠、未知字段、脚本、外部地址、逆序标记和超限输入。缺少素材由后续适配器根据 `fallback` 产生可诊断的替代，不由协议层静默改写。

## 入口和执行边界

原子与组合可以声明 `demo`、`shortcut`、`rule` 入口；规则只能声明 `rule`。`broadcast` 仅表示动作允许被协调器广播，不能绕过角色许可、忙碌状态或接点能力。每个动作由协调器分配角色、随机种子和计划；只读试算不占用角色，也不写历史。

步骤能力包括 `body`、`gaze`、`expression`、`prop`、`dialogue`、`sound`、`motion` 和 `host`。动作库不放素材路径或 URL。后续目录、时间线和桌面执行器必须保留来源、版本、修订号和稳定诊断路径。

## 兼容

旧动作键和现有双宠别名继续由适配层读取，校验通过后映射到稳定 ID；旧回退顺序不改变。v1 角色包引用只允许经过验证的动作 ID，不能借由动作配置执行脚本、联网或获得权限。

后续 A02–A11 在此契约上实现目录、采样、3D 片段、时间线、工作台、事件规则和桌面执行。真机验收独立记录在 Windows #193、macOS #263 和 Linux #264，不把协议自动化结果当作桌面验收。
