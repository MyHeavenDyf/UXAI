# 回滚指南（Rollback Guide）

**适用范围：** macOS x64，`exp/harness-base-switch`（DSH 默认 Runtime，D-062）。
**原则：** 回滚是**显式**的，DSH 不可用时不会静默回落到 in-tree（`runtimeMode()` 只有 `dsh` / `in-tree` 两态，D-062）。

## 0. 回滚前先判断影响面

| 数据 | 位置 | 回滚后是否可见 |
|---|---|---|
| 旧会话（迁移前） | 产品库 `opencode.db` 的 `session` / `message` / `part` | 可见（in-tree 读同一张表） |
| 已迁移会话的历史 | DSH home 的事件日志 + `runtime_session_map` | **in-tree 不可见**，需先导出（§3） |
| 已迁移会话中继续产生的新轮次 | **只在 DSH 事件日志里**（不写回 `message`/`part`） | **in-tree 不可见**，这是唯一不可逆点 |
| 附件/图片 | 产品库（DSH 事件不含 file part） | 可见（历史附件仍在产品库） |
| 归档/置顶/排序/Todo | 产品库 `runtime_session_meta` / Todo 表 | 可见（产品侧元数据） |

> DSH 自身的数据目录默认是桌面端 `userData/dsh`（`OPENCODE_RUNTIME_DSH_HOME` 可覆盖），与产品库分离；回滚 in-tree **不会**删除它。

## 1. 一级回滚：切回 in-tree（推荐，分钟级）

```bash
# 桌面端（packaged .app）：以环境变量启动
OPENCODE_RUNTIME=in-tree open "dist/mac/Octo Agent Dev.app"

# 开发/服务端（server / CLI）
OPENCODE_RUNTIME=in-tree bun run dev
```

- 代码路径：`packages/opencode/src/runtime/service.ts`（`IN_TREE_VALUES = in-tree|intree|legacy|off|false|0`）、`packages/desktop/src/main/runtime-env.ts`（`resolveRuntimeEnv` 直接返回 `enabled:false`，不启动 DSH）。
- 行为：新会话与旧会话全部走 in-tree；DSH 进程不启动；`GET /runtime/status` 返回 `mode:"in-tree"`。
- 优点：不删数据、可随时切回 DSH。**注意**：已迁移会话在 in-tree 下不会出现在列表（它们只在 DSH 日志里），旧会话不受影响。

## 2. 二级回滚：回到上一发布版本

1. 安装上一版本 `.dmg`/`.zip`（或 `git checkout <上一发布 tag/commit>` 后重打包）。
2. 产品库迁移是**加表/加列**（如 `runtime_session_map`、`runtime_session_meta`、迁移 `20261214134017`），旧版本会忽略这些表；不需要降级数据库。
3. 旧版本不会读 `userData/dsh`；可保留也可按 §4 清理。

## 3. 回滚前的数据保全（强烈建议）

```bash
# 1) 备份产品库（含会话、消息、映射、元数据）
cp "$HOME/Library/Application Support/<appId>/opencode.db" \
   "$HOME/Library/Application Support/<appId>/opencode.db.rollback-$(date +%Y%m%d%H%M)"

# 2) 备份 DSH home（事件日志、profile、投影）
cp -R "$HOME/Library/Application Support/<appId>/dsh" \
      "$HOME/Library/Application Support/<appId>/dsh.rollback-$(date +%Y%m%d%H%M)"

# 3) 导出已迁移会话为可移植历史（DSH 会话 → portable bundle，见 D-089/portable.ts）
#    POST /session/:id/portable/export（产品 API，DSH 会话返回 x-opencode-runtime: dsh）
```

未导出就回滚 in-tree 的后果：已迁移会话中**新产生**的轮次在 in-tree 下不可见（历史轮次可用 `exportSessionHistory`/portable 导出后人工找回）。这是回滚的唯一硬边界，必须在操作前让用户可见。

## 4. 清理 DSH 侧数据（可选，破坏性）

仅在确认不再回到 DSH 时执行，且先完成 §3 备份：

```sql
-- 产品库：移除 DSH 身份映射与产品侧元数据（先备份！）
DELETE FROM runtime_session_map;
DELETE FROM runtime_session_meta;
-- 读模型投影 / 提交收据由运行时重建或自然过期
```

```bash
# DSH 数据目录
rm -rf "$HOME/Library/Application Support/<appId>/dsh"
```

不要删除 `opencode.db` 中的 `session`/`message`/`part`（旧会话的历史在这里）。

## 5. 回滚后验证

- [x] **打包 .app 演练（2026-12-15）**：`OPENCODE_RUNTIME=in-tree` 启动 `dist/mac/Octo Agent Dev.app`，侧车日志 `dsh runtime { reason: 'OPENCODE_RUNTIME=in-tree selects the legacy in-tree loop' }`，环境固定 `OPENCODE_RUNTIME=in-tree`；UI 正常渲染（`oc://renderer/index.html#/make`）；`pgrep -f "dsh/lib/bin.js"` 只有 8h soak 自己的进程，**未启动 DSH 子进程**
- [ ] `GET /runtime/status` → `{"mode":"in-tree","enabled":false}`
- [ ] 旧会话列表可见、能打开、能继续对话
- [ ] 新建会话可 prompt（in-tree 模型链路）
- [ ] 没有残留 DSH 子进程（`pgrep -f "dsh/lib/bin.js"` 为空）
- [ ] 产品库未被 DSH 写入（对比备份 mtime/行数）
- [x] `OPENCODE_RUNTIME=in-tree` 下模式/会话视图用例通过（2026-12-15）：`bun test test/runtime/mode.test.ts test/runtime/session-view.test.ts` → **8 pass / 0 fail / 37 断言**

## 6. 何时不应回滚

- 已有多名用户在生产 DSH 会话中产生新轮次且未导出 → 回滚会隐藏这些轮次。
- 依赖 DSH 新能力（User Question dock、审批转发、每 Workspace 独立 runtime）的流程 → 回滚后行为回到旧实现（能力矩阵见 `RUNTIME_CAPABILITY_MATRIX`）。

## 7. 相关证据

- `packages/opencode/src/runtime/service.ts`（模式判定、无静默回落）
- `packages/desktop/src/main/runtime-env.ts`（打包态解析、in-tree 开关）
- `packages/opencode/src/runtime/migrate-batch.ts`（`rollbackSession`：删 DSH 日志/映射/投影）
- `test/runtime/migration.integration.test.ts`（回滚后重迁成功）
