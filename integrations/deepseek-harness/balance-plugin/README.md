# DeepSeek Harness 余额插件

这是由 DeepSeek Harness（DSH）的 `sdk-preset` 加载的可选 Cordis 插件。它通过 DSH 的 `deepseekAccount` 服务查询当前账户的充值和赠送钱包。每个获准的查询进程最多读取一次，结果按钱包和币种分列。插件不读取登录文件、不直接发起 HTTP 请求，也不调用模型或授予聊天权限。

## 安装与授权

已安装的用户无需迁移。首次安装时，只需复制 [index.mjs](index.mjs)，无需安装 npm 依赖。

1. 在 DSH 中初始化 `sdk-preset`，确认本机的 `$DSH_HOME/profiles/sdk-preset/` 目录。停止相关 DSH 实例，备份目录内的 `cordis.patch.yml`。
2. 审核 `index.mjs` 后，将它复制到该目录并改名为 `ai-fairy-balance.mjs`。在 `cordis.patch.yml` 顶层列表中追加以下条目，保留其他配置，避免重复添加同一 ID。

   ```yaml
   - insert:
       - id: ai-fairy-balance
         name: './ai-fairy-balance.mjs'
   ```

3. 重启 DSH，在精灵小屋启用 DSH 精灵，勾选“允许使用 DeepSeek 余额插件”。仅安装插件不会触发查询。授权后，小屋或对应精灵可见时会自动查询。

## 移除

取消勾选余额授权并停止相关 DSH 实例。删除上面的补丁条目和复制的 `ai-fairy-balance.mjs`，保留其他配置。无需卸载 DSH 或 AI Fairy。

## 验证

在仓库根目录运行以下命令。测试使用模拟服务，无需登录或访问真实账户。

```sh
node --test integrations/deepseek-harness/balance-plugin/tests.mjs
```

实机验证时，在小屋的“提醒与状态 → 额度来源与显示”中重新检测。未显示余额时，请参阅 [DSH 接入说明](../../../docs/dsh.md)。
