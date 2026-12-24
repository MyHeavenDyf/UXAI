# OctoAgent 项目与会话管理 M3 验收记录

- 日期：2026-12-20
- 基线：`dev @ f9d9c89f974d9adbf7686bb612b00c48006ad58f`
- 工作分支：`feat/octoagent-project-session-mgmt`
- 固定运行时：`bun@1.3.13`
- 范围：M3-01..M3-07
- 阶段门结论：**M3 阶段门通过（当前范围）**。T05/T06/T09/T10/T11/T14 当前范围通过；搜索/摘要/缓存性能达标；未发现数据丢失或错目录执行。M4 尚未开始。

## 1. 验收证据

| 用例 | 结论 | 证据 |
|---|---|---|
| T05 搜索折叠/未加载/归档/离线 | 通过 | `test/sidebar/query.test.ts` 归档/分组/未加载搜索；`test/server/global-sidebar-read.test.ts` 归档搜索路由；`octoapp/pages/make/sidebar-v2.test.tsx` 搜索、归档筛选、展开命中路径、滚动恢复；M3-07 15k 搜索 P95 `9.97ms` |
| T06 活动/待确认/审批定位 | 通过 | `octoapp/context/global-sidebar-store.test.ts` 跨 scope 活动聚合/事件刷新；`test/server/global-sidebar-read.test.ts` 待确认任务阻断移除；`sidebar-v2.test.tsx` 活动定位/项目分组徽标；审批弹窗任务/项目/目录上下文测试；M3-07 活动 P95 `0.09ms` |
| T09 路径规范/离线/独立项目 | 通过（当前平台） | `test/sidebar/project.test.ts` 同规范路径去重、不猜测合并、离线 probe；`m3-integration.test.ts` 50 项目独立索引；`test/server/global-sidebar-bootstrap.test.ts` 50 项目零实例；Windows 盘符/UNC 与双平台专项登记 M4-05 |
| T10 移除/重加/离线/重定位 | 通过 | `test/sidebar/project.test.ts` 旧路径保留、默认项目不可移除、路径冲突；`global-sidebar-read.test.ts` 活跃任务 409；`sidebar-v2.test.tsx` 已移除列表、恢复前 probe、重定位确认/取消、当前项目回默认工作区；M3-07 移除/恢复 P95 `1.08ms` |
| T11 50 项目缓存/断连 | 通过（当前范围） | `global-sidebar-store.test.ts` 50 项目/分组展开后收起 LRU、1,000 条预算、活动/草稿保留、旧响应、请求合并、摘要并发 2、重连 stale/刷新；`sidebar-v2.test.tsx` 50 项目展开/收起 UI；M3-07 50 项目/15k 会话；无新增每项目 SSE；实例加载 0 |
| T14 旧能力保留 | 通过 | `sidebar-v2.test.tsx` 会话置顶/排序/归档、组创建/排序/组内排序、归档对话框搜索/恢复/打开、记忆入口、定时分区、已归档入口；`test/sidebar/query.test.ts` 全局会话写/重排与归属校验；`studio-session-sections.test.tsx` 等 Studio 旧侧栏回归；Pattern 旧侧栏保留 |

## 2. 性能与 50 项目压测

样本：50 项目；每项目 10 组、100 根会话（含 5 置顶、3 定时、2 归档）+ 200 组内会话；共 15,000 会话。每个读/写项 50 次采样；同机本地。

| 指标 | 结果 | 目标 |
|---|---|---|
| fixture 写入 | `786ms` | 15k 迁移参考 ≤10s |
| bootstrap 冷启动 / P95 | `4.39ms / 1.24ms` | ≤100ms |
| summary 第一页 P95 | `6.20ms` | ≤150ms |
| 组第一页 P95 | `1.62ms` | ≤100ms |
| 搜索第一页 P95 | `9.97ms` | ≤200ms |
| 活动对账 P95 | `0.09ms` | ≤100ms |
| 草稿保存 P95 | `0.88ms` | ≤100ms |
| 分组 CRUD P95 | `9.44ms` | 集成稳定性观察 |
| 移除/恢复 P95 | `1.08ms` | 集成稳定性观察 |
| V2 50 项目展开 UI P95（happy-dom） | `5.19ms` | 缓存命中交互 ≤100ms |

- 50 项目并发 summary：50 个并发请求全部返回；`InstanceLoadMonitor.snapshot()` 为 `{loads: 0, bootstraps: 0}`。
- 50 项目 fixture 断言：bootstrap 50 项、摘要分组/置顶/定时/最近计数正确、组 20 条、归档 2 条、组 CRUD 后仍 10 组、移除后恢复。
- 自动化命令与结果：
  - 服务端侧栏/服务端 API：`40 pass / 0 fail`，`717 expect()`（`--timeout 30000`）。
  - 客户端非 DOM：`44 pass / 0 fail`，`154 expect()`；store 23 个测试、`122 expect()`。
  - 全量 DOM：`357 pass / 0 fail`，`3956 expect()`。
  - `packages/opencode`、`packages/app`、`packages/sdk/js` typecheck 通过。

## 3. 并发与一致性

- Store 摘要/分组/搜索/活动/引导请求合并；后台摘要并发上限 2；旧响应 generation 校验；非活动摘要/分组 LRU（10 项/1,000 条）；活动/草稿/待确认独立于摘要缓存。
- 50 项目/15k 会话读路径无实例 bootstrap；侧栏没有新增每项目 SSE，仍为单全局事件流。
- 写操作按项目/来源目标分组定向失效；`sidebar.session.changed` 驱动 V2 会话摘要/组缓存刷新。
- 项目移除前跨 scope 活动检查；重定位保留旧主路径为非主历史；归档/恢复、置顶、排序写入均有服务端归属校验。

## 4. 未达标项与后续

- T09 Windows 盘符/UNC/大小写与 macOS/Windows 双平台证据登记 M4-05。
- 旧侧栏（Studio/Pattern/Make fallback/旧布局归档）仍使用实例 `session.update` 写路径，M4-02 兼容桥迁移；V2 已走全局写 API。
- 50 项目 UI 为 happy-dom 交互测试，不是真实浏览器内存/主线程采样；真实浏览器性能与内存对比登记 M4 性能记录。
- 归档对话框搜索当前过滤已加载页；服务端归档全文搜索走主搜索 `includeArchived`。
- 摘要并发上限仅覆盖后台 `loadSummary`；用户触发的 `loadMore` 与分组会话加载不在该队列。
- 写路径与事件仍可能各触发一次项目摘要刷新（同 key 合并，旧请求被失效替换）。
- Studio board 临时草稿恢复用例历史上在并发全量 DOM 下偶发；本轮全量 DOM 通过。

## 5. 结论

M3 当前范围满足阶段门，允许进入 M4。M4 需完成完整迁移/旧侧栏兼容桥、Insight 作用域启用、双平台专项、灰度与全量验收，不能据此把 M4 视为完成。
