# OctoAgent 项目与会话管理 M0 验收记录

- 日期：2026-12-20
- 基线：`dev @ f9d9c89f974d9adbf7686bb612b00c48006ad58f`
- 工作分支：`feat/octoagent-project-session-mgmt`（从 `dev` 新建，未 push）
- 工作区：保留了开始时的未跟踪文件（任务书、产品方案、其他文档、`packages/desktop/runtime/`、`packages/ui/.artifacts/`），未删除或移动
- 固定运行时：`bun@1.3.13`（根 `package.json#packageManager`）
- 已读文档：产品方案 V2.0、实施任务书 V2.1、根目录及 `packages/opencode`、`packages/app`、`packages/desktop`、instance 路由和测试目录的全部适用 `AGENTS.md`

> 本记录只覆盖 M0。M1–M4 的实施与数据安全边界仍按任务书执行。

## 1. M0 计划与结论

| ID | 状态 | 结论 |
|---|---|---|
| M0-01 | 通过 | 基线 commit/分支、测试命令、附录 A 锚点已复核；服务端 typecheck 通过 |
| M0-02 | 通过 | 当前根会话入口与 agent→scope 映射已审计；无阻塞歧义；历史未知归属走 `legacy` |
| M0-03 | 通过 | Hono 与 HttpApi 两个后端的 `/global/sidebar/bootstrap` 在 50 项目样本下 `loads=0, bootstraps=0` |
| M0-04 | 通过（原型） | 数据库副本上可重复执行 scope/项目种子/链接/旧草稿导入；历史 ID、时间、置顶、归档、排序保留；迁移前备份可打开 |
| M0-05 | 通过 | 置顶、手动排序、定时分区、归档过滤/入口、记忆入口、分组、旧草稿键、旧项目列表存储均有基线记录或回归测试 |
| M0-06 | 通过 | 项目、会话、分组、调度、记忆、隐式目录及 Studio/Pattern 调用点已列出迁移/保留标记 |

**阶段门结论：** M0-03 的零实例引导证明成立；M0-02 无阻塞映射歧义；M0-04 有迁移前备份且回滚可读。允许进入 M1，但 M0 原型中尚未接线的部分必须在 M1/M4 完成，不得当成已完成生产能力。

## 2. M0-01 基线、命令与锚点复核

### 2.1 基线与验证命令

```bash
cd packages/opencode
bunx --bun bun@1.3.13 test test/sidebar
bunx --bun bun@1.3.13 test test/server/global-sidebar-bootstrap.test.ts test/server/global-session-list.test.ts test/session/session-group.test.ts
bun run typecheck

cd packages/app
# 非 DOM 的 store/hook/helper 测试
bunx --bun bun@1.3.13 test --preload ./happydom.ts ./octoapp/hooks/use-session-pin.test.ts ./octoapp/pages/layout/helpers.test.ts ./octoapp/components/memory-dialog-store.test.ts
# Solid DOM 测试
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp/components/agent-sidebar.test.ts ./octoapp/components/schedule-sidebar-section.test.tsx ./octoapp/components/sidebar-shell-nav.test.ts ./octoapp/hooks/migrate-groups.test.ts ./octoapp/components/schedule-content.test.tsx ./octoapp/components/schedule-create-dialog.test.tsx ./octoapp/pages/studio/studio-sidebar-v2.test.tsx
bun run typecheck
```

结果：

- `packages/opencode test test/sidebar`：`11 pass`（path 6、scope 3、migration 2）。
- `packages/opencode` 服务端回归：`8 pass`（50 项目双后端 2、global session list 4、session group 2）。
- `packages/opencode typecheck`：通过。
- `packages/app` 非 DOM 基线：memory store 39 + pin/sort 2 + archive filter 1，全部通过。
- `packages/app` Solid DOM 基线：侧栏/定时/记忆入口/分组/Studio 侧栏共 37，全部通过。
- `packages/app typecheck`：通过。
- 注意：`memory-dialog-store.test.ts` 必须**不带** `--conditions=browser`；带该条件时出现 4 个假失败，去掉后 39/39 通过。已写入任务书 §12.3 决策记录。

### 2.2 附录 A 锚点复核（当前代码）

| 任务书锚点 | 当前实际位置 | 备注 |
|---|---|---|
| `session.sql.ts:16-64` | `SessionTable` 从 18 行开始；`scope` 43、`sidebar_project_id` 44、排序/置顶 45-46、归档 54 | 后续已加入 M0 原型列 |
| `session-group.sql.ts` | 组表 11-36，映射表 38-45；组新增 `sidebar_project_id` 21 | namespace 仍为 `make|insight|studio` |
| `project.sql.ts:5-19` | 5-17 | 未改动 |
| `session-group.ts:67-223` | 服务接口约 29-53，list/create/rename/remove/mapping 实现在 70-223 | 当前缺少项目/作用域校验 |
| `session.ts` CreateInput | `CreateInput` 233，`Session.create` 729 | M1/M2 扩展入口 |
| `prompt.ts` messageID | `PromptInput`/prompt 服务约 202，用户消息构造约 1539/1756 | M2 在公共准入层去重 |
| `status.ts` listAll | 56、80 | 全局活动聚合可复用 |
| global 事件 | `bus/global.ts` GlobalBus/回放；`routes/global.ts` 事件流 30、路由 96；`event-replay.ts` since 116/has 133 | 复用单条全局 SSE |
| instance 中间件 | `routes/instance/middleware.ts:7-32`；`with-instance.ts:5-9` | 仍会走 `InstanceStore.load` |
| InstanceStore/boot | `instance-store.ts` boot 59、load 142（M0 加入监控计数） | M0-03 计数入口 |
| bootstrap 关键/后台 | `project/bootstrap.ts` critical 84-86；background/worker 137-185 | 读侧栏不得进入 |
| server 挂载 | `server.ts` `/global` 116-117，InstanceRoutes 142 | `/global` 早于 instance |
| `Project.fromDirectory` | `project.ts` 198-350，icon 后台发现 288，upsert 310 | 关联项目不得直接触发完整 bootstrap/fanout |
| DB 路径 | `storage/db.ts` 29-41 | 现有 sidecar SQLite |
| 应用数据根 | `packages/core/src/global.ts` data/config/state 10-31 | 默认工作区/草稿 blob 应落 data |

M0 新增文件：

- `packages/opencode/src/sidebar/`：`path.ts`、`scope.ts`、`schema.ts`、`bootstrap.ts`、`project.sql.ts`、`draft.sql.ts`、`submission.sql.ts`、`migration.ts`
- `packages/opencode/src/project/instance-load-monitor.ts`
- `packages/opencode/src/server/routes/global.ts`、`.../httpapi/groups/global.ts`、`.../handlers/global.ts` 的 sidebar bootstrap 原型路由
- 迁移：`packages/opencode/migration/20261220081318_sidebar_management/`
- 测试：`packages/opencode/test/sidebar/{path,scope,migration}.test.ts`、`packages/opencode/test/server/global-sidebar-bootstrap.test.ts`、`packages/app/octoapp/hooks/use-session-pin.test.ts`、`packages/app/octoapp/pages/layout/helpers.test.ts`

## 3. M0-02 模块作用域审计

### 3.1 模块判断

- 当前路由 `/make` 的页面标题为 Octo Design，tracker module 为 `design`；产品 Design 与代码 `/make` 是同一入口。没有发现独立 `/design` 页面。**不新增空 `design` scope；统一使用 `make`。**
- `/insight` 对应 Insight；`/studio` 对应 Studio；`/pattern` 对应 Pattern。
- Studio 的会话/分组目录来自 `useProjectDir({ mode: "config" })`，即 config 下的 `sessions` 目录，不是项目工作区（见 `packages/app/octoapp/pages/studio-page.tsx` 与 `context/make-groups.tsx` 注释）。
- Pattern 的独立根会话 agent 是 `proto_triage`；Make 页面里的 `ict_pattern` 是 `octo_make` 根会话的子会话，不能作为独立根 scope 推断。

### 3.2 根会话创建入口表

| 入口 | 代码位置 | agent / 父会话 | 规则 | 最小回归 |
|---|---|---|---|---|
| Make 顶部/新建对话 | `pages/make/index.tsx:4709` | `octo_make`，无父 | `make` | `test/sidebar/scope.test.ts` |
| Make 首条消息自动建会话 | `pages/make/index.tsx:5271` | `octo_make`，无父 | `make` | 同上 + M1-02/M2-04 |
| Make 个人助手建会话 | `pages/make/personal-assistant-runner.tsx:174` | `octo_make`，无父 | `make` | 同上 |
| Make 规划子会话 | `pages/make/index.tsx:3985`、`:5308` | `octo_make_plan`，父会话 | 继承根 `make` | migration 测试子会话继承 |
| Make Pattern 子会话 | `pages/make/index.tsx:3806`、`:5360`、`:5453` | `ict_pattern`，父会话 | 继承根 `make` | migration 测试子会话继承 |
| Insight 新会话 | `pages/insight/index.tsx:1455` | `octo_insight`，无父 | `insight` | scope 测试 |
| Insight 外壳侧栏新会话 | `pages/_shell/sidebar.tsx:159` | `octo_insight`，无父 | `insight` | scope 测试 |
| Studio 新会话 | `pages/studio-page.tsx:3276` | `octo_studio`，无父 | `studio` | scope 测试 |
| Pattern 页面提交建会话 | `pages/pattern/index.tsx:681` | `proto_triage`，无父 | `pattern` | scope 测试 |
| Pattern 侧栏新会话/导入 | `pages/pattern/modules/sidebar/sidebar.tsx:194`、`:216` | `proto_triage`，无父 | `pattern` | scope 测试 |
| Pattern 子 Agent | `pages/pattern/agents/run-child-session.ts:59` | 子会话，父为 root | 继承父 | migration 子会话继承 |
| Pattern 标题器 | `pages/pattern/utils/rename.ts:13` | `title`，根但临时 | `general` | scope 测试 |
| 服务端定时任务执行 | `schedule/worker.ts:191` | `row.agent`（可空） | 有 agent 按映射；无 agent 优先继承 `source_session_id` 对应 scope，否则 `general` | M1-02 回归 |
| TUI/CLI/Slack | `cli/cmd/run.ts:394`、`cli/cmd/tui/component/prompt/index.tsx:1056`、`slack/src/index.ts:78` | 缺省/默认 agent | 明确 agent 按映射；否则 `general` | M2 准入回归覆盖外部入口 |

### 3.3 agent→scope 集中映射（当前审计）

| agent | 当前入口性质 | 根回填 scope |
|---|---|---|
| `octo_make` | Make 根 | `make` |
| `octo_make_plan` | Make 子；任务书列为已知根入口 | `make`（有父时继承） |
| `octo_insight` | Insight 根 | `insight` |
| `octo_studio` | Studio 根 | `studio` |
| `proto_triage` | Pattern 根 | `pattern` |
| `title` / `summary` / `compaction` / `memory` | 系统/标题/压缩/记忆辅助 | `general`（不得进入模块侧栏） |
| `octo_ai` / `build` / `plan` / `general` / `explore` | 普通/系统/CLI | `general` |
| `ict_pattern` | Make 子；Pattern 有独立 `proto_triage` 根 | 无父时 `legacy`，不猜 |
| `octo_design` / `octo_code` | Make 子代理 | 无父时 `legacy`，不猜 |
| 其他未知非空 agent | 无法确认历史模块 | `legacy` |
| 空 agent 的普通会话 | 系统/普通 | `general` |

映射集中在 `packages/opencode/src/sidebar/scope.ts`，并由 `test/sidebar/scope.test.ts` 与 `test/sidebar/migration.test.ts` 固定。

### 3.4 冲突/歧义清单

1. **Design 与 Make：** 产品 Design = 代码 `/make`，scope 为 `make`；没有独立 Make 页面，不新增 `design` scope。
2. **Studio config 目录：** `octo_studio` 会话落在 config sessions 目录，迁移种子项目时按 scope 过滤，不把它做成用户项目。
3. **Pattern 与 Make 的 `ict_pattern`：** `ict_pattern` 在当前 Make 是子会话，Pattern 独立根是 `proto_triage`；无父历史 `ict_pattern` 进入 `legacy`，不凭子代理名猜根。
4. **`octo_design`/`octo_code`：** 当前为 Design 子代理，不能仅凭名字在历史根会话中猜测；无父时 `legacy`。
5. **定时任务空 agent：** 新流程按任务 `agent`；历史任务优先继承 `source_session_id` 的 scope，否则 `general`。该规则写入 M1-02 的实现与测试。
6. **旧客户端未传 scope 的新会话：** 新会话按 agent/父会话映射；未知 agent 可归 `general`（不是历史回填），历史回填仍按 `legacy`，两者应分开处理。

## 4. M0-03 零实例引导验证

### 4.1 实现

- 新增 `project/instance-load-monitor.ts`：在 `InstanceStore.load` 入口记录 load 次数，在 `boot` 中记录 bootstrap 次数；测试可 `reset()`/`snapshot()`。
- 新增全局只读路由 `GET /global/sidebar/bootstrap?scope=`：
  - Hono：`src/server/routes/global.ts`
  - Effect HttpApi：`src/server/routes/instance/httpapi/groups/global.ts` 与 `handlers/global.ts`
  - 路由挂在 `/global`，不经过 `InstanceMiddleware`。
- M0 原型数据源：现有 `project` 表（`Project.list()`），响应保持字段：`enabledScopes`、`defaultProject`、`projects`、`migration`、`version`。
- M1-04 将数据源切换为 `sidebar_project`/`sidebar_project_path`，响应字段不破坏。

### 4.2 复现测试

文件：`packages/opencode/test/server/global-sidebar-bootstrap.test.ts`

```bash
cd packages/opencode
bunx --bun bun@1.3.13 test test/server/global-sidebar-bootstrap.test.ts
```

- 插入 50 条项目记录，路径指向不存在的临时目录，证明没有做目录扫描。
- 对 Hono 与 HttpApi 各发一次请求。
- 断言响应 200、50 个项目都在、`InstanceLoadMonitor.snapshot()` 等于 `{ loads: 0, bootstraps: 0 }`。
- 结果：2 pass；两个后端均为 0。

### 4.3 结论

新全局侧栏读取路径可以在不调用 `InstanceStore.load`、不触发 bootstrap、不访问项目目录的情况下查询 SQLite。当前生产稳定后端是 Hono，实验 HttpApi 也已实现同一路由；M0 无需申请“只做一个后端”的例外。

## 5. M0-04 迁移原型

### 5.1 已落地的原型能力

迁移结构见 `packages/opencode/migration/20261220081318_sidebar_management/migration.sql`：

- 新表：`sidebar_project`、`sidebar_project_path`、`sidebar_draft`、`sidebar_draft_attachment`、`sidebar_submission`、`sidebar_migration`。
- 新增列：`session.scope`、`session.sidebar_project_id`、`session_group.sidebar_project_id`。
- 旧表/旧列保留；不删除、不覆盖历史数据。

`packages/opencode/src/sidebar/migration.ts` 提供：

- `runMigration()` / `applyMigration(db, { defaultWorkspacePath })`；
- 默认工作区目录 `ensureDefaultWorkspace()`；
- 迁移步骤按 `sidebar_migration` 记录：`scope_backfill_v1`、`project_seed_v1`、`link_backfill_v1`；
- scope 回填：组 namespace 优先 → 根 agent 映射 → 空 agent `general` → 未知 `legacy`；子会话继承根；冲突/缺失父会话记录到统计；
- 项目种子：`project.worktree`/`sandboxes` + make/insight 根会话目录 + make/insight 组目录；排除 Studio config 目录；规范路径去重；同路径冲突不合并；
- 链接回填：会话根/子会话、分组按规范路径唯一匹配；多候选冲突保持空链接；
- 旧草稿导入原语：`importLegacyDraft()` 以 `legacy_key` 幂等，空草稿 `non_empty=0`；
- 所有更新显式保留 `time_updated`，避免 Drizzle `$onUpdate` 把历史时间改成迁移时间。

### 5.2 副本演练内容

文件：`packages/opencode/test/sidebar/migration.test.ts`

测试在临时目录创建旧版本数据库（先只应用本迁移之前的 SQL），写入 13 条历史会话、3 个项目、3 个分组、3 条映射，然后：

1. 关闭数据库并复制为 `upgrade-backup.db`；
2. 重新打开并应用包括 `sidebar_management` 的迁移；
3. 执行 `applyMigration()`；
4. 对比迁移前后：会话/项目/分组/映射数量、ID 集合、标题保留、置顶/排序/归档时间、历史 `time_updated`；
5. 检查 scope/项目种子/链接/冲突/旧草稿导入；
6. 第二次执行迁移，确认所有步骤 skipped 且无重复项目/草稿；
7. 打开迁移前备份，确认仍能读到 13 条旧会话，且没有 `sidebar_*` 表；
8. 另测同一规范路径的两个历史项目不被合并，链接保持空并记录冲突。

结果：`2 pass`，迁移测试整体约 116ms（本机小样本；15k 性能在 M1/M3 另测）。

### 5.3 回退步骤

1. 迁移前保存数据库文件备份（验收时必须用副本；生产由 M1 提供逻辑导出/文件备份策略）。
2. 同一构建内关闭 `OCTO_SIDEBAR_V2_SCOPES` 即可切回旧侧栏；不删除新表/新列。
3. 若需回退代码，旧版本打开同一个 SQLite 文件会忽略新增表和新增列；旧 `session`/`session_group` 行仍在。
4. 真实安装包降级到不含 V2 的版本时，旧版看不到服务端新草稿；只保证旧表/旧会话/旧分组不丢，此边界按任务书 §4.10 写入发布说明。
5. 原型未改变旧表数据；验收样例中旧会话 ID、标题、置顶、排序、归档、更新时间和映射均保留。

### 5.4 尚未完成 / 不在 M0 原型内

- 迁移尚未接入服务启动流程（M1-01）。
- 旧渲染端 `server.projects` 顺序与旧项目列表一次性导入（任务书来源三，M4-01/M4-02）。
- 旧 localStorage 键的完整扫描、导入接口与兼容桥（M2-03/M4-02）。
- 生产全量默认工作区目录初始化生命周期和 15k 性能指标（M1/M3）。

这些未完成项不改变 M0-04 的副本演练结论，但不能宣称迁移已经生产可用。

## 6. M0-05 现有能力基线

### 6.1 能力保留矩阵

| 能力 | 现有实现/数据 | 基线证据 | P0 决策 |
|---|---|---|---|
| 会话置顶/取消置顶 | `hooks/use-session-pin.ts` 的 `togglePin`；`agent-sidebar.tsx` pinned 分区/右键 | 新增 `use-session-pin.test.ts`：recent 过滤/排序、取消置顶恢复锚点 2 pass；代码保留 `session.update` pinned/sort_order 与 `session.reorder` | 保留读取和操作入口，未分组置顶进入置顶分区，组内置顶在组内显示 |
| 手动排序/组内拖拽 | `agent-sidebar.tsx` reorderPinned/reorderRecent/performSessionMove；`grouped-sidebar.tsx` 组内排序；`session.reorder` | `global-session-list.test.ts` 排序分页 1 pass；`make/sidebar.test.ts` order=sort_order；Studio 组内排序测试通过 | 保留 `sort_order`、映射 position 与分页排序语义 |
| 定时任务分区 | `hooks/use-schedule-sessions.ts`（history + `Scheduled:` 标题兜底）；`agent-sidebar.tsx:1246` | `schedule-sidebar-section.test.tsx` 3 pass；`schedule-content/dialog` 4 pass | 保留未分组、未置顶定时会话分区与 schedule history；不删除 schedule |
| 归档 | 旧目录侧栏 `pages/layout/sidebar-items.tsx:266` 归档按钮；`context/sync.tsx:800` 写 `time.archived`；AgentSidebar 过滤归档 | 新增 `pages/layout/helpers.test.ts`：roots 过滤归档/子会话/其他目录 1 pass；`agent-sidebar.tsx` 排除归档 | 保留归档数据和入口；新侧栏项目菜单提供“已归档会话”，常规列表/默认搜索排除 |
| 记忆入口 | `pages/_shell/sidebar.tsx:171` `showMemoryEntry`；`components/sidebar-shell.tsx` memory nav/dialog | `sidebar-shell-nav.test.ts` 记忆入口显式开启/互斥 8 pass；`memory-dialog-store.test.ts` 39 pass | 保留模块侧栏记忆入口和弹窗；不因项目侧栏切换消失 |
| 分组操作 | `use-make-groups.ts`/`use-session-groups.ts`/`context/make-groups.tsx`；GroupedSidebar/AgentSidebar/头部菜单 | `migrate-groups.test.ts` 4 pass；`session-group.test.ts` 2 pass；Studio/Insight 头部调用点已列 | 新侧栏改全局分组 API；旧侧栏同构建保留；解散同步迁移草稿 |
| Studio 旧侧栏 | `pages/studio/sidebar.tsx`、`pages/studio-page.tsx`；config sessions 目录 | `studio-sidebar-v2.test.tsx` 2 pass；目录来源代码注释 | 本期保留旧侧栏，仅补数据归属；不把 config 目录做成用户项目 |
| Pattern 旧侧栏/入口 | `pages/pattern/**`；根 agent `proto_triage` | migration 测试 `pattern` scope；Pattern 调用点清单 | 保留旧侧栏，scope 回填 pattern；不切换 UI |
| 旧草稿恢复 | Make/Insight localStorage 键；`context/prompt.tsx` 的 `Persist.scoped(..., "prompt")` | 代码审计以下键；`migration.test.ts` 的 `importLegacyDraft` 幂等/空草稿 1 pass | 新草稿主存储服务端；旧键一次性按 `legacy_key` 导入 |
| 旧项目列表 | `context/server.tsx` 的 `Persist.global("server", ["server.v3"])`，字段 `projects`、`lastProject`、`lastProjectSelection` | 代码审计；网页存储键前缀 `opencode.global.dat:server.v3` | 一次性导入服务端项目顺序；展开状态不作为目标；不覆盖用户后续排序 |
| 项目移除/恢复 | 当前 `server.projects.close` 只改本地列表；无服务端软隐藏 | 尚无服务端能力；M1/M3 新做 | P0 用软隐藏，保留会话/文件/草稿；运行/待确认任务阻断 |

### 6.2 旧草稿键清单

| 来源 | 键/位置 | 处理 |
|---|---|---|
| Make 会话草稿 | `octo:make:prompt:<sessionId>`（`pages/make/index.tsx:2386`） | 迁移为服务端 `sidebar_draft`，带 `legacy_key`，成功验证后删除旧键 |
| Make 无会话草稿 | `octo:make:prompt:__draft__` | 导入为无目标项目草稿，不能绑定当前页面目录 |
| Insight 会话草稿 | `octo:insight:prompt:<sessionId>`（`pages/insight/index.tsx:212`） | 同上 |
| Insight 无会话草稿 | `octo:insight:prompt:__draft__` | 导入为无目标项目草稿 |
| 通用 Prompt 持久化 | `context/prompt.tsx:168` `Persist.scoped(dir, id, "prompt", [legacy])`，legacy `${dir}/prompt${id ? "/" + id : ""}.v2` | 仅审计/兼容；属于本次接入模块的键按 scope 导入，其他键保留 |
| 组本地迁移 | `octo:${namespace}-groups:<dir>`、`octo:${namespace}-session-groups:<dir>`（`hooks/migrate-groups.ts`） | 现有迁移继续保留，不能与新分组迁移重复写入 |

### 6.3 旧项目列表结构

- `Persist.global("server", ["server.v3"])` 存储 `projects: Record<serverKey, StoredProject[]>`（含 worktree/expanded/kind）。
- `lastProject` 是显式最近选择；`lastProjectSelection` 是目录级选择。
- 侧栏展开状态（`expanded`）不能作为新会话目标来源；最近项目只由明确用户选择更新。
- M4 导入必须按源去重、保留用户后续排序，默认工作区跳过。

## 7. M0-06 其他调用点清单

### 7.1 项目与隐式目录

| 调用点 | 现有 API/来源 | M0 标记 |
|---|---|---|
| `context/global-sync/bootstrap.ts:128` | `sdk.project.list()`（instance 路由） | 新侧栏读取迁移到 `/global/sidebar/bootstrap`；旧侧栏继续，不能用作新侧栏读取 |
| `context/global-sync/bootstrap.ts:323` | `sdk.project.current()` | 旧页面上下文保留；新侧栏不用它决定目标 |
| `components/dialog-edit-project.tsx:81` | `project.update` | 旧项目元数据保留；新侧栏显示名用 `PATCH /global/sidebar/projects/:id` |
| `context/layout.tsx:475` 等 | `server.projects`/`lastProject` | 旧侧栏兼容；新会话目标显式选择，不能从 `last()` 推断 |
| `hooks/use-project-dir.ts` | `params.dir`/`server.projects.last()`/home 回退 | 新侧栏/新会话/发送不用隐式目录；旧模块上下文保留 |
| Studio `useProjectDir({mode:"config"})` | config sessions 目录 | 保留旧 Studio；迁移项目种子排除 |

### 7.2 会话读取、创建、发送

| 调用点 | 当前 API | M0 标记 |
|---|---|---|
| `pages/make/sidebar.tsx:17/34/44` | `experimental.session.list`（按目录/agent/pinned/grouped） | M1 侧栏摘要改全局只读；旧补页字段保留数据兼容 |
| `pages/insight/sidebar.tsx:67/75/86` | `experimental.session.list` 或 insight 专用列表 | 同上；Insight 按 M4 门控启用新侧栏 |
| `pages/studio/sidebar.tsx:73/95/109`、`studio-page.tsx:588/5711/5748` | Studio instance 列表 | 本期保留旧侧栏；不改成新全局侧栏 |
| `pages/_shell/sidebar.tsx:86` | `session.list` 回退 | 旧外壳兼容；新侧栏不依赖 |
| Make 创建调用点 `pages/make/index.tsx:3806/3985/4709/5271/5308/5360/5453`、`personal-assistant-runner.tsx:174` | `session.create` | 根入口 M2 接入 `submissionId/draftId/scope`；子入口继承；旧字段保持 |
| Insight `pages/insight/index.tsx:1455`、外壳 `pages/_shell/sidebar.tsx:159` | `session.create` | M2 明确目标/scope；外壳补兼容 |
| Studio `studio-page.tsx:3276`、Pattern `pattern/index.tsx:681`、`modules/sidebar/sidebar.tsx:194/216`、`run-child-session.ts:59` | `session.create` | 保留旧流程；服务端 scope resolver 写入，M4 回归 |
| Pattern 标题 `utils/rename.ts:13` | `session.create` agent=title | 归 `general`，不进入模块列表 |
| Make/Insight 发送 `pages/make/index.tsx` prompt/promptAsync 多点、`pages/insight/index.tsx:1884`、`insight/utils/queue-drain.ts:215` | `session.prompt`/`promptAsync` | M2 生成稳定 `messageID`、透传 `submissionId`；服务端公共准入去重 |
| 通用 `components/prompt-input/submit.ts:157`、`pages/chat/utils/followup-drain.ts:56` | `promptAsync` | 保留旧入口，公共准入层覆盖 |
| Pattern 子会话 `agents/run-child-session.ts:116`、侧栏 `modules/sidebar/sidebar.tsx:244` | `promptAsync` | 保留旧侧栏；M2 公共准入回归 |

### 7.3 会话组织、置顶、归档

| 调用点 | 当前 API | M0 标记 |
|---|---|---|
| `hooks/use-make-groups.ts:66/78/89/108` | `sessionGroup.create/rename/remove/reorder` | M1-06 改全局带归属校验 API；旧侧栏同构建保留 |
| `hooks/use-session-groups.ts:50/58/79` | `sessionGroup.mapSession/unmapSession/reorderSessions` | 同上 |
| `hooks/migrate-groups.ts:56/64/72` | 旧 localStorage→DB 分组迁移 | 保留旧迁移逻辑到兼容桥，避免与新服务端迁移重复 |
| Make/Insight/Studio 头部与新建后 `src/pages/*` 的 `mapSession`（`make/index.tsx:5290`、`insight/index.tsx:1477`、`studio-page.tsx:3265`） | `sessionGroup.mapSession` | 新侧栏统一目标容器；失败只重试分组，不重发消息（M2-05） |
| `components/agent-sidebar.tsx:455`、`hooks/use-session-pin.ts:219/225/238` | `session.update` pinned/sort、`session.reorder` | P0 保留；新侧栏继续使用明确目录/会话 ID |
| `pages/make/index.tsx:607/706`、`pages/insight/components/conversation-header.tsx:134/151/220` | update/reorder | 保留并迁移到新 store 的容器刷新；不改变旧数据语义 |
| `context/sync.tsx:800`、`pages/session/message-timeline.tsx:509`、`pages/layout/sidebar-items.tsx:266` | 归档（`session.update time.archived`） | 保留归档数据和入口；新侧栏项目菜单新增归档视图 |
| `components/schedule-content.tsx`、`hooks/use-schedule-sessions.ts:29` | schedule.list/history、create/rename/remove/setEnabled | 保留旧定时 UI/数据；新全局读取直接查 SQLite，不启动 worker |

### 7.4 记忆、兼容与事件

| 调用点 | 当前 API/来源 | M0 标记 |
|---|---|---|
| `components/dialog-memory.tsx`、`settings-memory.tsx`、`memory-dialog-store.ts` | memory 列表/保存/删除（按当前目录） | 保留入口和弹窗；新侧栏不替代记忆管理 |
| `components/sidebar-shell.tsx` `showMemoryEntry` | SidebarShell 可选导航 | 保留为显式能力，不默认删除 |
| `context/global-sync/event-reducer.ts`、`GlobalBus`、`GlobalRoutes` | 全局 SSE 与事件回放 | 复用唯一全局 SSE；不得新增每项目 SSE |
| `hooks/use-schedule-sessions.ts`、`hooks/use-session-pin.ts` | 事件驱动刷新 | 保留事件语义；新侧栏 M3 统一事件路由和容器更新 |

## 8. M0 遗留与进入 M1 前必须继续的事项

- M0 原型路由的 `projects` 仍来自旧 `project` 表；M1-01/M1-04 必须切到新的 `sidebar_project` 表并补齐 cursor/过滤。
- `sidebar` 表结构已经提前写入迁移，但尚未接入启动流程；M1-01 必须完成迁移状态、失败重试和类型/SDK schema。
- `sidebar.scope` 回填目前是副本测试的原型实现；M1-02 需将 resolver 接入 `Session.create` 并覆盖旧客户端、子会话、调度任务。
- 项目种子来源三、旧 localStorage 草稿扫描和兼容桥不在 M0 原型范围，按任务书 M2/M4 继续。
- M0 改动未 push；后续阶段继续在当前功能分支自主推进。
