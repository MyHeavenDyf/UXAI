# 事件映射表

**版本：** 0.1（骨架）　**最后更新：** 2026-12-12　**责任阶段：** 阶段 2、8

产品层契约必须保持不变，因此本表是底座切换中最关键的兼容契约。**任何映射变更都必须递增版本并补充契约测试。**

## 1. 三层事件

```text
产品层 SSE 事件（生成 SDK 的 Event union，渲染层 reducer 依赖）
        ↕
Runtime 事件（Adapter 统一事件模型）
        ↕
DSH Session 事件（SessionEventMap + 扩展）
```

## 2. 映射表（阶段 2 填充）

| 产品层事件 | Runtime 事件 | DSH 事件 | 备注 |
|---|---|---|---|
| `message.updated` | | | |
| `message.removed` | | | |
| `message.part.updated` | | | |
| `message.part.delta` | | | |
| `message.part.removed` | | | |
| `session.status` | | | |
| `session.updated` / `created` / `deleted` | | | |
| `permission.updated` / 提问 | | | |
| `lsp.updated` 等其他 | | | |

## 3. 渲染层硬编码依赖（不得破坏）

- part 分类：`step-start`、`step-finish`、`patch`、`tool`、`reasoning`、`file`（`packages/app/octoapp/pages/studio/studio-shared.ts`、`turns.ts` 等）。
- 事件扇出由生成的 `Event` union 驱动（`context/global-sdk.tsx`、`global-sync/event-reducer.ts`、`sync.tsx`）。
- 渲染层有 110 处 `@opencode-ai/sdk/v2/client` + 32 处 `/v2` 导入。

## 4. 第二契约路径（需收敛）

- Studio board：`pages/studio/board/studio-board-api.ts` 使用裸 `fetch` + 手写 zod 契约。
- `pages/studio/studio-session-data.ts` 维护镜像 OpenCode store 的 `DataStore`。

## 5. 兼容策略

- 旧客户端读新事件：（待定义）
- 新客户端读旧事件 / 旧会话：（待定义）
- 缺失事件（DSH 无等价）的处理：保留产品层事件、由 Adapter 合成，或明确标记不支持（需人工决策）

## 6. 待补充

- [ ] 完整映射表
- [ ] 事件顺序与合并规则（coalescing、heartbeat、重连）
- [ ] 契约测试（映射双向一致性）
- [ ] SDK 重新生成流程确认（`packages/sdk/js/script/build.ts`）
