# 历史数据迁移报告

**状态：** 已完成实现与集成验证（阶段 4 + 阶段 9）。真实用户数据库未执行迁移（约束：不读写真实用户 DB/会话/附件）；结果由隔离夹具验证。
**代码：** `packages/opencode/src/runtime/{history-export,migrate-session,migrate-batch,read-model,session-map}.ts`、`packages/octo-runtime/index.js`（`POST /migrate/session`）。
**测试：** `packages/opencode/test/runtime/migration.integration.test.ts`（真实 DSH，**4 pass / 0 fail / 34 expect**，2026-12-14 当前 HEAD）。
**决策：** D-005、D-008、D-032、D-066。

## 1. 迁移对象与链路

```text
Legacy Data Reader        exportSessionHistory()        只读 message/part 原始 JSON
        |
Data Normalizer           MessageV2.WithParts 宽容读取   不合格行记录到 invalid[]（不失败）
        |
Event Mapper              octo-runtime /migrate/session 生成 DSH v4 事件
        |
Schema Validator          事件带 surfaceOp=append；tool-call 与 tool/result 同 callId
        |
New Session Persistence   ctx.sessionPersistence.create + append + flush + close
        |
Identity                  runtime_session_map（octoSessionID ↔ dshSessionID，migrated=true）
        |
DSH Runtime Resume        runtime.resume(sessionId) → control.state().active = true
```

- **源**：`message` / `part` 原始 JSON 行（按 `time_created, id` 排序），不读会丢失 delta 的 v2 投影（D-008 / R-24）。
- **只读**：`exportSessionHistory` 只做 `select`；原始数据不删除、不覆盖。
- **身份**：产品 session id 直接作为 DSH session id，映射表保证读模型、工具桥与产品层能反查。

## 2. 映射表（实测实现）

| 源（旧底座） | 目标（DSH v4 事件 / 元数据） | 策略 | 备注 |
|---|---|---|---|
| `SessionTable`（id/directory/title/time_created/agent） | `SessionHeader{version:4,id,createdAt,cwd,isSeeded:false,delegationDepth:0}` + `runtime_session_map` | 映射 | 标题写入映射表 |
| `MessageV2` user 消息 | `turn/start` + `step/start` + `user/message` | 映射 | 文本与 reasoning 转为 content blocks |
| `MessageV2` assistant 消息 | `assistant/message`（content + tool-call blocks） | 映射 | 空 `stream[]`（历史无原始 attempt 流） |
| part `text` / `reasoning` | content block `text` / `reasoning` | 映射 | |
| part `tool`（call + result） | `tool/call` + `tool/result` | 映射 + 配对 | arguments 字符串化；同 `callId`；`isError` 取 `state.status==="error"` |
| part `step-start` / `step-finish` | `step/start` / `step/end`（每 turn 一步） | 归一 | 历史多 step 合并为单 step |
| usage（`info.tokens` 存在时） | `assistant/message.usage` | 占位 | `inputTokens/outputTokens` 记 0（历史 token 统计不迁移） |
| 权限/沙箱前置 | `permission/preset` + `sandbox/mode` + `approval/policy` | 固定 | `workspace-write` / `ask` |
| part `file`（data URL 图片/附件） | — | **不迁移** | `toContentBlock` 只处理 text/reasoning；附件层未接入（R-09/R-21） |
| part `patch` / snapshot / revert | — | **不迁移** | 只读历史不在 DSH 事件中重建 |
| 会话元数据（归档/置顶/排序/agent） | `runtime_session_meta` / `runtime_session_map` | 元数据 | 产品侧表 |
| Todo | 产品 Todo 表 | 元数据 | 不写入事件 |
| Memory / Skill 配置 | 保留原存储 | 不迁移 | 仍由产品配置层读取 |
| 旧版分享包导入 | 既有 in-tree 导入路径 | 不经过本模块 | **未纳入** DSH 迁移器 |

## 3. 策略与入口

- **批量**：`migrateSessions(control, ids)` 逐会话串行（单写者），`migrated` 的会话跳过，失败收集到 `failed[]`，成功后刷新读模型投影。
- **回滚**：`rollbackSession({dshHome, dshSessionID})` 删除 DSH 日志目录、映射行与投影；测试验证回滚后可再次迁移成功。
- **入口现状**：迁移器是库 + 控制面 `POST /migrate/session`（host 内部）；**尚未暴露产品 UI/CLI 入口**。未迁移的旧会话仍由 in-tree 读取路径展示与继续对话（`isRuntimeSession()` 为 false 时回退 in-tree），因此兼容性不受影响，但“一键迁移历史会话”尚未产品化（见 §6）。

## 4. 校验项（任务书 §4.3 1–10）

| # | 要求 | 状态 | 证据 |
|---|---|---|---|
| 1 | 原始数据不删除/覆盖 | 通过 | `exportSessionHistory` 仅 `select`；测试断言源行数不变 |
| 2 | 迁移前备份 | 部分 | 源库不被写入即天然备份；**无显式备份命令**（见 §6） |
| 3 | 只读验证 | 通过 | `exportSessionHistory` 可独立调用；夹具断言导出内容 |
| 4 | 失败恢复 | 通过 | 批量收集失败；`rollbackSession` 后重迁成功 |
| 5 | 消息顺序与关联 | 通过 | 按 `(time_created,id)` 导出；事件 `user/message` → `assistant/message` |
| 6 | Tool Call 与 Result 对应 | 通过 | 同 `callId`；测试断言 `tool/call` + `tool/result` 均存在 |
| 7 | 图片/文件/附件引用 | **未满足** | file part 不进入事件（R-21）；附件独立资产层未接入迁移器 |
| 8 | 历史会话可继续对话 | 通过 | 测试 `runtime.resume()` 后 `state.active === true` |
| 9 | 旧版分享与导入 | **未满足** | 分享包导入仍走 in-tree 路径，未接入 DSH |
| 10 | 新旧格式识别 | 通过 | DSH header `version: 4`；映射行 `migrated` 标记；读模型投影记录 |

## 5. 结果（阶段 9）

```markdown
- 迁移会话数 / 失败数 / 跳过数（夹具）：2 迁移 / 0 失败 / 1 跳过（已迁移）
- 迁移事件数：> 8（turn/start, step/start, user/message, assistant/message,
  tool/call, tool/result, step/end, turn/end）
- 迁移耗时：4 用例共 5.53s（含启动真实 DSH）
- 校验失败清单：无；源中 schema 不合格的 2 条消息被标记 invalid[] 并保留（D-005⑤）
- 回滚演练：rollbackSession 后 DSH 持久化列表、映射、投影均移除；重迁成功
- 磁盘变化：仅新增 DSH 会话日志与投影，源库不增长
```

## 6. 遗留与范围

1. **附件/图片（R-09/R-21）**：历史消息里的 `file` part（多为 MB 级 base64）不进入事件日志；迁移后该历史消息只保留文本。需要附件资产层完成后，把 file part 映射为资产 ID 再回填。
2. **分享包导入**：旧版分享/导入数据未纳入 DSH 迁移器。
3. **产品入口**：迁移器尚无 UI/CLI 触发；当前策略是“旧会话继续走 in-tree、需要时由宿主调用迁移器”。若要默认全量迁移，需要新增受控入口 + 备份命令 + 进度/失败 UI。
4. **Token 统计**：历史 usage 迁移为 0 占位，与旧底座统计不一致（已在 §2 声明）。
5. **真实数据未验证**：按约束未接触真实用户库；上线前需在真实数据副本上做一次只读演练。

## 7. 复现

```bash
cd packages/opencode
OCTO_DSH_BIN=$HOME/dsh-spikes/S1/a/node_modules/@deepseek-ai/dsh/lib/bin.js \
  ~/dsh-spikes/bun-1.3.13/bun test --timeout 300000 test/runtime/migration.integration.test.ts
# 4 pass / 0 fail / 34 expect() calls
```
