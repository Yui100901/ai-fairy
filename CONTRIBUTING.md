# 参与开发

按 [架构约束](docs/architecture.md#唯一决策方与执行计划) 确定每项事实的唯一写入方。按可独立验证的改动提交 PR。分步实现用 Refs 关联，最终满足验收时再关闭工单。不要提交个人数据、实际模型、录音、通讯或正式角色素材。测试用可复现的合成输入。

- 使用仓库指定的 pnpm 版本。修改后运行 `pnpm check`。跨层变更同步协议清单、正反样例和原生参数与权限测试。
- Rust 变更在 src-tauri 下执行 `cargo fmt --all -- --check`、`cargo clippy --locked --all-targets -- -D warnings`、`cargo test --locked --all-targets`。
- 明确列出无权限、过期、中断、空池、浏览器和独立版结果。性能变更按[相同负载](docs/performance.md)实测并另列实机待验。
- 迁移中的存量例外只减不增。需要例外先在关联单中说明理由、范围和退出条件，不能通过跳过检查交付。
