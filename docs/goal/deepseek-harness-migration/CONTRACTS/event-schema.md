# 事件模型契约

**版本：** 0.1（骨架）　**最后更新：** 2026-12-12　**责任阶段：** 阶段 2、4

## 1. 事实来源

- 唯一事实来源：DSH Session Event Log。
- in-tree v1（`MessageV2`）与 v2（`session.next.*`）进入废弃路径（见 `../DECISIONS.md` D-006），禁止新增第三套模型。
- 必须区分 Cordis 运行时事件（插件间通信）与 Session 持久化事件（恢复 / 回放 / 历史重建），二者不得混用。

## 2. DSH 事件基线

`turn/start`、`turn/end`、`step/start`、`step/end`、`user/message`、`developer/message`、`system/message`、`assistant/message`（内嵌精确流 + usage + `interrupted`）、`assistant/attempt`、`tool/call`、`tool/result`（含 `error`、`meta`）、`request/header`、`request/context`、`session/end-seed`；插件可 merge 扩展（`compaction/*`、`image/offload`、`hook/*` 等）。

## 3. 语义要求

- **Model-visible means logged**：任何影响模型输入的内容都必须可从日志重建。
- `surfaceOp`（`append` / `replace` 区间）与 `sourceEventSeqs` 语义必须正确处理；压缩与裁剪只能通过 `replace` 表达，不得改写历史事件。
- `ignorable` 规则：**未知且未标 `ignorable` 的事件会导致读取方拒绝重建会话**。OctoAgent 扩展事件默认按 required 处理，除非证明丢失不影响重建。

## 4. OctoAgent 扩展事件（阶段 2 填充）

| 事件 | 用途 | 是否影响重建 | `ignorable` | 版本 |
|---|---|---|---|---|
| （待定义） | | | | |

## 5. 兼容策略

- 旧客户端读到新事件：（待定义）
- 新客户端读到旧日志：（待定义）
- 拒绝策略与用户可见提示：（待定义）
- 事件版本升级与迁移链：（待定义）

## 6. 待补充

- [ ] 完整事件 schema（字段、类型、必填性）
- [ ] 扩展事件声明方式（declaration merging）与版本号规则
- [ ] 与产品层 SSE 事件的映射（见 `event-mapping.md`）
- [ ] 契约测试用例
