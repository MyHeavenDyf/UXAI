# OctoAgent 项目与会话管理 M1 验收记录

- 日期：2026-12-20
- 基线：`dev @ f9d9c89f974d9adbf7686bb612b00c48006ad58f`
- 工作分支：`feat/octoagent-project-session-mgmt`（M0 提交 `4742b62ad` 之后继续）
- 工作区：保留全部原有未跟踪文件；未删除、移动或覆盖用户文件；未 push
- 固定运行时：`bun@1.3.13`
- 范围：M1-01..M1-07；本记录不把 M2 的草稿/提交/目标选择器算作已完成

## 1. M1 结论

| ID | 状态 | 结论 |
|---|---|---|
| M1-01 | 通过 | 新表/列/迁移已接启动流程可重复执行；SDK 已重建；类型检查通过 |
| M1-02 | 通过 | 根/子/fork 继承、显式 scope、未知 agent、legacy 拒绝、历史回填与新建写入均有用例 |
| M1-03 | 通过 | 项目关联/路径规范化/同路径冲突/置顶/排序/隐藏/恢复均有服务与测试；关联不触发实例 |
| M1-04 | 通过 | bootstrap/summary/groups/group sessions/project sessions/locate/search/activity/conflicts/removed/probe 在 Hono 与 HttpApi 均有只读路由 |
| M1-05 | 通过（内部只读） | 全局侧栏 store 与 V2 只读项目/组/会话视图已接入 Design 内部开关；首屏 5/追加 20；旧侧栏与 Studio 路径未改动 |
| M1-06 | 通过（Make 路径） | 分组创建/改名/解散/映射/排序 API 与归属校验完成；Make 页面头部在 V2 开启时走全局分组 API |
| M1-07 | 通过 | 双后端测试、零实例断言、15k fixture 性能基线、旧侧栏/Studio 回归均通过 |

**阶段门结论：** 展开/搜索/读取路径的零实例引导断言通过；同名路径/乱序/作用域过滤通过；旧侧栏在开关关闭时仍可用。允许进入 M2（草稿/提交/目标选择器）。M2 的新建/草稿功能尚未实现，不在本次结论内。

## 2. 实施摘要

### M1-01 迁移、结构、事件与 SDK

- 启动迁移服务 `SidebarMigrationService.start()` 在 `Server.listen` 后台执行；bootstrap 返回 `migration.state`。
- `scope_backfill_v1`、`project_seed_v1`、`link_backfill_v1` 可重复执行；更新时保留 `time_updated`。
- 新增/保留事件：`sidebar.project.changed`、`sidebar.group.changed`、`sidebar.mapping.changed`、`sidebar.draft.changed`、`sidebar.submission.changed`。
- SDK 由 OpenAPI 重建；`SidebarSessionGroupInput/Result.groupId` 在 SDK 中保持 `string | null`，没有因为通用 optional-null 清理而丢失。
- OpenAPI/SDK 新路由在 Hono stable 与 Effect HttpApi 双后端提供。

### M1-02 scope resolver 与写入

- 新建会话：显式子作用域、父会话继承、fork 继承、未知新 agent 回退 `general`、显式 `legacy` 拒绝。
- 历史回填：组 namespace 优先、根 agent 映射、未知根 agent 进入 `legacy`、子会话继承根、系统/标题 agent 进入 `general`。
- `session.scope` 进入 Info/row 映射与新建写入；旧客户端不传 scope 仍可创建。

### M1-03 项目索引

- `SidebarProjectIndex` 完成路径规范化、base project 解析、默认工作区、关联、重复/隐藏路径冲突、置顶/顺序、改名、软隐藏、恢复、冲突与单项目探测。
- 关联只做单目录 `stat/access` 和必要的 `Project.fromDirectory(discovered=false)`；不启动 InstanceStore，不做批量文件扫描。
- 移除时的运行中/待确认任务阻断按任务书留到 M3-04；当前只改变可见性，不删除会话/文件/草稿。

### M1-04 全局只读 API

- Hono：`packages/opencode/src/server/routes/global-sidebar.ts` 挂载 `/global/sidebar/*`。
- HttpApi：`SidebarGlobalApi`、handlers、`api.ts` 与 `server.ts` 注册；与 Hono 共用 `SidebarQuery`/`SidebarProjectIndex`。
- 错误结构统一为 `{ name: "SidebarError", data: { code, message } }`；`PROJECT_REMOVED`/`SESSION_TARGET_MISMATCH` 等目标错误返回 404，作用域/参数错误返回 400，冲突返回 409。
- 搜索只按标题/项目名/分组名，不返回消息正文；活动聚合使用现有 `SessionStatus` 与待确认注册表，不进入实例。

### M1-05 侧栏 store 与只读视图

- 新 store：`packages/app/octoapp/context/global-sidebar-store.ts`，由 `GlobalSidebarProvider` 提供。
- Store 只调用 `globalSDK.client.global.sidebar`，按 `projectId:scope`/`groupId:scope` 缓存，合并重复在途请求，记录 summary/project/bootstrap 代次。
- V2 只读视图：`packages/app/octoapp/pages/make/sidebar-v2.tsx`，使用 `SidebarShell`，按项目 → 组 → 会话展开；项目组/根分区首屏 5 条、追加 20 条，展示服务端总数并保留活动/草稿计数。
- Design 内部开关由服务端 `OCTO_SIDEBAR_V2_SCOPES` 的 `enabledScopes` 控制；V2 只读视图在内部开关打开时替代 Make 旧侧栏，关闭时旧 `MakeSidebar`/`GroupedSidebar` 原样运行。
- V2 只读视图保留“新建对话”、记忆入口、技能/资产/设计系统/定时任务底部入口；搜索与归档管理留到 M3-02/M3-06 的完整交互。
- V2 只读视图不显示旧 `ProjectInfo`（当前项目摘要），因为 V2 顶部区域由项目列表与显式目标承担；旧侧栏在开关关闭时仍保留该入口。

### M1-06 全局分组 API 与头部迁移

- API：`POST/PATCH/PUT` 对应的创建/改名/排序/解散/组内排序/会话映射操作均落在 `/global/sidebar/groups/*` 与 `/global/sidebar/sessions/:sessionId/group`。
- 归属校验：项目存在且未隐藏、组属于项目+scope、会话为根会话/scope 一致/项目一致/未归档；任何不一致拒绝且不修改映射。
- 事务边界：建组、改名+重名检查、组排序、解散（映射删除 + 草稿移根 + 组删除）、组内排序、会话映射在同一事务中；事件在提交后发送。
- Make 页面在 V2 开关打开时由 `GlobalMakeGroupsProvider` 提供上下文，头部创建/改名/解散/移动/排序走全局 API；旧 `MakeGroupsProvider` 在开关关闭时继续使用旧 API。
- 依赖 `locate` 只会为当前会话填充 `mapping`；Make 页面的 `isGrouped` 置顶排序和部分映射展示在 V2 只读模式只保证当前会话，完整全量映射由 M2-05/M3-06 统一。

### M1-07 测试与性能

- 零实例测试覆盖 Hono/HttpApi、bootstrap、summary、组/会话页、locate、搜索、activity、conflicts、probe、分组写操作。
- 15k fixture：50 个项目、100 个分组、15,000 个会话、3,000 条组映射；只读基线 `insert≈736ms, read≈20ms`（本机，`bun@1.3.13`）。
- 新增路由没有引入按项目 SSE；沿用现有全局事件流。
- 旧侧栏源码扫描、置顶/排序、`schedule` 分区、Studio session/board 回归全部通过。

## 3. 命令与结果

### 服务端

```bash
cd packages/opencode
bunx --bun bun@1.3.13 test ./test/sidebar ./test/server/global-sidebar-bootstrap.test.ts ./test/server/global-sidebar-read.test.ts
bun run typecheck
```

结果（新增 `migration-service.test.ts` 后）：

- 侧栏/服务端测试：`25 pass`，`0 fail`（`test/sidebar` 包含 path/scope/migration/project/resolver/group/query/perf/migration-service；服务端 bootstrap/read 双后端）。
- `read-performance.test.ts`：`insert≈736ms, read≈20ms`，`InstanceLoadMonitor={loads:0,bootstraps:0}`。
- 服务端 typecheck：通过。

### 客户端

```bash
cd packages/app
# 非 DOM store/hook/source-scan
bunx --bun bun@1.3.13 test ./octoapp/context/global-sidebar-store.test.ts ./octoapp/hooks/use-session-pin.test.ts ./octoapp/pages/layout/helpers.test.ts ./octoapp/components/agent-sidebar.test.ts ./octoapp/pages/make/sidebar.test.ts

# Solid DOM
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts \
  ./octoapp/pages/make/sidebar-v2.test.tsx \
  ./octoapp/context/make-groups.test.tsx \
  ./octoapp/components/schedule-sidebar-section.test.tsx \
  ./octoapp/pages/studio/studio-session-sections.test.tsx \
  ./octoapp/pages/studio/studio-session-thumbnail.test.tsx \
  ./octoapp/pages/studio/board/studio-board-gallery.test.tsx \
  ./octoapp/pages/studio/board/studio-board-header.test.tsx \
  ./octoapp/pages/studio/board/studio-board-recent.test.tsx \
  ./octoapp/pages/studio/board/studio-board-submission.test.tsx

bun run typecheck
```

结果：

- 非 DOM 侧栏测试：`27 pass`、`0 fail`。
- Solid DOM 侧栏/Studio 回归：`344 pass`、`0 fail`。
- 客户端 typecheck：通过。
- `global-sidebar-store.test.ts` 覆盖 bootstrap 缓存、重复请求合并、分页追加、组会话分页、locate、失效与 `sidebar.*` 事件；测试内替身拒绝 `createClient`，确保 store 不创建目录客户端。
- `make-groups.test.tsx` 验证 Make 头部 provider 通过全局 API 执行创建/改名/排序/解散/映射。
- `sidebar-v2.test.tsx` 验证只读视图展开项目/组、追加分页与点击会话导航，测试内目录 SDK 未创建。

### SDK

```bash
cd <repo-root>
PATH="/tmp/bun-1.3.13-bin:$PATH" bun ./packages/sdk/js/script/build.ts
```

- 重新生成 `packages/sdk/js/src/v2/gen/sdk.gen.ts`、`types.gen.ts`。
- `groupId` 请求/响应类型为 `string | null`，由 OpenAPI 变换为 `/global/sidebar/sessions/{sessionId}/group` 保留可空语义。

## 4. 复现证据

- 零实例：`test/server/global-sidebar-bootstrap.test.ts` 50 项目样本 Hono/HttpApi 各一次；`test/sidebar/query.test.ts` 覆盖全部只读查询；`test/server/global-sidebar-read.test.ts` 覆盖双后端读写及错误码。
- 作用域唯一性：`test/sidebar/query.test.ts` 的 make/insight 过滤与隐藏项目排除。
- 顺序：`test/sidebar/query.test.ts` 的 pinned/scheduled/recent 分区；`test/sidebar/group.test.ts` 的组/会话排序与非法集合拒绝。
- 迁移可重复：`test/sidebar/migration.test.ts` 与 `migration-service.test.ts`。
- 路径跨平台：`test/sidebar/path.test.ts`。
- 旧侧栏回归：`schedule-sidebar-section.test.tsx`、`studio-session-sections.test.tsx`、`studio-board-*.test.tsx`、`agent-sidebar.test.ts`、`pages/make/sidebar.test.ts`。
- 性能复现：`packages/opencode/test/sidebar/read-performance.test.ts`。

## 5. 未完成/风险与下一阶段

1. 新建/草稿/提交/目标选择器尚未实现，按任务书进入 M2；M1 只读视图不能发送新消息。
2. `GlobalMakeGroupsProvider.mapping` 在 V2 模式只保证当前会话；其他会话的 `isGrouped` 置顶排序与映射展示由 M2-05/M3-06 统一。
3. `MakePage` 新建会话后的 pending group 映射仍调用旧 `sessionGroup.mapSession`（执行路径，允许初始化实例）；M2 两阶段提交时迁移到新 API。
4. V2 只读视图尚未包含搜索、归档入口与管理已移除项目；由 M3-02/M3-04/M3-06 完成。
5. 项目移除的活跃任务阻断按任务书在 M3-04 实现；M1 只做软隐藏/恢复。
6. 项目路径解析在 UI 侧按项目 `path` 精确匹配；若用户当前目录是符号链接路径，可能无法在头部 provider 命中项目，M2/M3 需要补规范化策略。
7. 组排序非法集合目前复用 `GROUP_SCOPE_MISMATCH` 错误码；后续如需更精确客户端处理再增加专用码。
8. `GlobalSidebarProvider` 会在应用根挂载时读取 bootstrap（全局只读、不初始化实例）；开关关闭时仍有该全局请求，M3-05 可做按需 lazy。

## 6. 关联决策记录

本阶段的实现选择已同步写入任务书 `§12.3`：M1 数据源替换、`groupId` 可空 SDK 保持、V2 只读视图范围、头部映射范围。
