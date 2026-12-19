# M11-0-10 session-resolve 持久化 header 形状修复

- 日期：2026-12-19（第一百四十批）
- 代码：`packages/opencode/src/runtime/session-resolve.ts`
- 测试：`test/runtime/m9-preset-rules.test.ts`、`test/runtime/service.integration.test.ts`

## 修复

- `resolveAgentPreset` 读取 `SessionPersistenceSnapshot` 的 `entry.header`（0.2.2/0.3 真实形状 `{ header, revision, … }`），按 `header.id` 匹配；保留扁平形状兼容（旧测试桩/旧 provider）。
- 新增真实形状单测 + 真实 DSH 集成断言（`ensureSessionMapping` 从 header 解析 `agentPreset`）。

## 红→绿

- 红：新单测在修复前 `agentPreset` 为 `undefined`（1 fail）。
- 绿：`m9-preset-rules.test.ts` 13 pass / 0 fail；真实 DSH 0.3 `service.integration.test.ts -t "M11-0-10"` 1 pass / 0 fail。

## 影响

- M10-E-2/E-4 的 preset 数据来源修复（映射按需补齐时 preset 不再丢失）。
