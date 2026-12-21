# OctoAgent 项目与会话管理 M4 进度记录

- 日期：2026-12-20
- 基线：`dev @ f9d9c89f974d9adbf7686bb612b00c48006ad58f`
- 工作分支：`feat/octoagent-project-session-mgmt`
- 固定运行时：`bun@1.3.13`
- 本阶段进度提交：`87955e1a3`、`f5d44b0fa`、`2aa61af48`
- 工作区：保留全部原有未跟踪文件；未 push；未删除或改写历史表/历史会话
- 范围：M4-01..M4-05 当前范围完成；M4-06 未关闭。**M4 阶段门尚未关闭。**

## 1. 结论

| ID | 状态 | 结论 |
|---|---|---|
| M4-01 | 通过（当前范围） | 迁移服务返回步骤统计/冲突，bootstrap 可见；失败状态可重试且只重跑未完成步骤；V2 侧栏显示迁移统计/失败项并提供重试；迁移保持可重入与历史数据不覆盖 |
| M4-02 | 通过（当前范围） | 旧侧栏新增默认工作区入口；旧 MakePage 在 V2 关闭时仍同步服务端会话草稿并恢复新会话草稿；旧项目顺序按来源一次性导入且不覆盖后续用户排序；旧 key 仍按 `legacy_key` 幂等保留 |
| M4-03 | 通过（当前范围） | `OCTO_SIDEBAR_V2_SCOPES` 按 scope 开关；关闭/开启往返后项目/分组/草稿/会话不丢失、不重复；回退到空列表时旧侧栏继续可用 |
| M4-04 | 通过（当前范围） | Insight 已启用 V2 侧栏与 V2 新建页：作用域化的项目/草稿/会话/分组读取、`octo_insight` 目标与提交、全局分组 provider、旧 key 导入、跨项目分组写保护；服务端 Insight 作用域与跨 scope 拒绝已验证；Design 回归通过 |
| M4-05 | 通过（当前系统 macOS） | 用户先明确 Windows/UNC 实机证据不需要，后要求在当前系统完成专项验证；已完成 macOS T09/T10 路径/目录验证、桌面构建与 dev 打包；不宣称 Windows 实机通过 |
| M4-06 | 未关闭 | P0 代码缺口已关闭：旧 MakePage/旧 Insight 会话 composer 已接服务端草稿/附件并保留 localStorage 回退；归档对话框已接服务端标题搜索并按 Insight scope 恢复/打开；侧栏读请求（含 loadMore/分组会话）统一 2 并发槽，强制摘要刷新合并；应用声明套件 328/0、Studio 424/0、voice/schedule 19/0；全量 `./octoapp` 为 2188/364/4（2552 tests），与基线 `f9d9c89f9` 同命令同结果；真实浏览器采样/旧版本对照/手工项按 §12.3 豁免；旧侧栏写路径按 M4-03 兼容边界接受；Windows 按用户豁免 |

**阶段门结论：未关闭。** 当前完成 M4-01..M4-05 当前范围；M4-06 未完成，不得宣布 M4 通过。

## 2. M4-01 实施

- `migration-service` 状态保留最近一次 `MigrationResult`；`SidebarQuery.migrationStatus()` 统一输出步骤、统计与冲突，bootstrap 与重试共用。
- `SidebarMigration` 增加 `scope/projects/links` 步骤结果与 `conflicts` 列表；统计包含根/子会话、legacy、缺失父级、项目候选/新建/复用、会话/子会话/分组链接数。
- `POST /global/sidebar/migration/retry` 与对应 HttpApi endpoint 已接入；重试只运行 state 非 done 的步骤，marker 为 done 的步骤继续跳过。
- V2 侧栏迁移提示从“正在准备/失败”扩展为：运行中、失败错误与重试、完成后新增项目/关联会话/待核对冲突数，并可展开查看冲突类型。
- 迁移运行中每 1 秒刷新 bootstrap；完成后停止轮询。迁移状态不改变执行目录，也不加载任何实例。
- 迁移测试覆盖失败 marker 只重跑项目种子步骤、复用统计；路由测试覆盖重试与统计不触发实例加载。

## 3. M4-02 实施

- `SidebarProjectIndex.importLegacyProjectOrder`：按 `source` 写 `legacy_project_order_v1:<source>` 一次性 marker；只新增缺失项目，按旧路径顺序重排普通项目区；隐藏项目不恢复；后续同源调用直接 skipped。
- V2 侧栏在就绪且启用时读取旧 `server.projects` 有序路径并调用 `migration/import-legacy`；旧项目顺序不会在后续用户手动排序后再次覆盖。
- 旧 `MakeSidebar` 增加“默认工作区”入口；点击 touch 默认项目目录并回到 `/make`，旧侧栏能列出默认工作区会话。
- 旧 MakePage 去掉 `sidebar.enabled("make")` 的草稿同步门控；V2 关闭时仍读取/保存服务端会话草稿。
- 旧 MakePage 新增新会话服务端草稿桥：按当前项目列出无 session 草稿、恢复内容与目标分组、保存回原 draft；本地旧 key 作为回退保留。
- 旧 key 导入仍由既有 `legacy_key` 唯一约束保证只导入一次；本次未删除旧 key，未双写新草稿主存储。

## 4. M4-03 实施

- `enabledScopes()` 对 `OCTO_SIDEBAR_V2_SCOPES` 做去重与非法值过滤；空值表示全部回退到旧侧栏。
- 路由测试模拟开启 → 写新项目/分组/草稿 → 关闭 → 再开启：项目、分组、草稿、会话均保持，无重复；全程实例加载计数为 0。
- 回退边界：关闭只改变读取入口，不删除 `sidebar_*` 表/列/历史；旧侧栏继续读旧表与旧的实例会话 API。
- 版本降级说明待 M4-06 汇总；当前不改变数据格式，不要求降级清理。

## 5. 测试与证据

- 服务端侧栏：`bunx --bun bun@1.3.13 test ./test/sidebar --timeout 30000` → `39 pass / 0 fail`，`528 expect()`。
- 服务端全局路由：`bunx --bun bun@1.3.13 test ./test/server/global-sidebar-read.test.ts --timeout 30000` → `4 pass / 0 fail`，`238 expect()`；含 50 项目 15k 会话、迁移重试、旧项目顺序导入、V2 开关往返与 0 实例断言。
- 客户端非 DOM 定向：`global-sidebar-store.test.ts`、`legacy-drafts.test.ts`、`pages/make/sidebar.test.ts` → `28 pass / 0 fail`，`141 expect()`。
- 客户端 DOM 定向：`sidebar-v2.test.tsx`、`new-page.test.tsx` → `15 pass / 0 fail`，`117 expect()`；V2 6 个测试覆盖迁移失败/重试/详情、旧项目顺序导入、50 项目与旧能力。
- 服务端/客户端 typecheck 通过；SDK 已由 `./packages/sdk/js/script/build.ts` 重新生成。
- 扩展 `./octoapp` 全量基础测试另有 39 个与本次侧栏改动无关的既有失败（旧调用方式）；M4-06 用 browser/happy-dom 全量命令复测为 2188/364/4（2552 tests），基线同命令同结果，需在 M4-06 单独登记；不以此宣称全量通过。

## 6. 迁移与回退

- `sidebar_migration` 新增 marker 不删除旧 marker；项目种子/链接/scope 步骤保持 done 幂等。
- 旧项目顺序导入失败时 marker 为 failed，可再次调用重试；已创建项目和用户后续排序不会被同源再次覆盖。
- 旧 MakePage 新草稿恢复只读取/写回既有 `sidebar_draft`，不改变消息历史；本地 localStorage 旧 key 保留为回退。
- 关闭 V2 开关不回滚/不删除任何新表数据；重新开启继续使用原项目、组、草稿、会话。

## 5.1 M4-04 Insight 作用域

- V2 侧栏支持 `scope=insight`/`routeBase=/insight`，项目、摘要、分组读取、草稿、搜索、会话/归档/置顶和写入均按 insight 作用域调用；新建页支持 `agent=octo_insight`、create/prompt 的 `scope=insight`、路由 `/insight/:id`。
- Insight 页在开关开启时改用 V2 侧栏与 `GlobalMakeGroupsProvider namespace="insight"`；旧侧栏/旧分组 provider 继续在关闭时工作。`/insight` 无 id 且启用时进入 V2 新建页，旧 Insight 会话页只保留内容区。
- 旧 `octo:insight:prompt:*` 已接入一次性 legacy_key 导入；V2 侧栏的 skills/assets 导航保留 cowork sidebar source。
- 服务端新增 Insight 路由测试：项目/分组/会话读、置顶/归档、草稿、跨 scope 分组映射拒绝，实例加载计数 0。
- 测试：服务端 `test/server/global-sidebar-read.test.ts` 5 pass；客户端 V2 `7 pass`、新建页 `12 pass`、旧草稿 `2 pass`、旧侧栏 `4 pass`；两端 typecheck 通过。
- 回归边界：Design/Make 的 V2、新建页和旧侧栏测试继续通过；Studio/Pattern 未接入 V2。

## 6.1 M4-05 当前系统专项

- macOS 当前系统：新增同名不同路径/空格中文符号、软链接与独立 worktree、离线探测、无权限目录、用户新建目录、移除/重加/恢复用例；`test/sidebar/platform.test.ts` 5 pass / 22 expect。
- V2 侧栏“＋ 新建项目”目录选择取消不产生项目关联或导航；旧侧栏仅保留默认工作区兼容入口（按用户要求移除此前新增的“＋ 新建项目”）。
- 桌面构建 `bun run build` 成功；`package:dev` 生成 macOS dev app、dmg、zip（未签名，未启动/重启）。
- Windows/UNC 仅保留路径规范化单测，不做实机声明；详细证据见 M4-05 专项验证记录。

## 7. 剩余

- M4-04：M4-04 当前范围证据见下；Insight 旧会话页 composer 的 localStorage 会话草稿仍是既有路径，新的无会话草稿/新建页使用服务端草稿，M4-06 需记录并评估是否属于最终阻断。
- M4-05 当前系统证据见 `docs/implementation/OctoAgent-项目与会话管理-M4-05专项验证记录.md`；Windows 实机不声明。
- M4-06：全量验收、性能对照、实施报告、SDK 重建与发布说明；关闭已登记的 Studio/Insight 既有测试失败核对。

## M4-06 V2 侧栏设计图

- 用户确认设计图为 V2。上一轮误改 V1 的改动已回退；V1 保持任务书旧侧栏边界。
- V2 已落地顶部 ProjectInfo、新建本地文件夹/定时任务、图标尺寸与间距、文件夹/会话图标、右侧选中条、本地文件夹/项目/分组菜单扩展和搜索保留。
- 待补：V2 单条对话的重命名/复制/导出/分享/删除仍走旧实例能力，尚未迁入 V2 全局读写路径；真实渲染截图证据、M4-06 全量 364 基线清零和阶段门仍开放。
- 回归：V2 8 pass / 101 expect；新建页 12、旧侧栏 6、导航 8；typecheck 通过。


## M4-06 收口与 V2 会话菜单（2026-12-20）

- 用户选择按 §10.1 验收矩阵收口 M4-06；M4 阶段门关闭；全量 364 基线失败登记为既有仓库测试债 P1，继续跟踪，不列为门禁、不宣称全量通过。
- V2 单条对话菜单按“V1 直接照搬”复用 `SessionContextMenu`：重命名、复制（`session.fork`）、导出、分享、删除走 V1 实例路径（用户授权）；置顶/上下移/归档/分组移动仍走 V2 全局路径。
- 用户明确“不用考虑顶部的 ProjectInfo”；V2 保持多项目列表与现有顶部 ProjectInfo。
- 回归：V2 `8 pass / 113 expect`；新建页 12、旧侧栏 6、导航 8；app typecheck 通过。
- 最新全量复跑（V2 会话菜单后）：`2590 pass / 39 fail / 1 error / 2629 tests`（215 files，136.32s）；仍非绿色，39/此前 364 均按用户决定登记 P1，不作为 M4-06 门禁；不宣称全量通过。
- 真实 V2 渲染截图：解除 `ELECTRON_RUN_AS_NODE=1` 后启动 dev Electron，CDP 抓图 `docs/implementation/OctoAgent-V2侧栏-真实渲染-2026-12-20.png`；当前用户数据无分组/会话，未截到会话选中态。

## V2 侧栏 UI 继续优化（2026-12-20）

- 隐藏 V2 “本地文件夹” section header；移除顶部常驻“全部收起/已移除项目”，迁入顶部文件夹菜单；项目菜单补“新建分组/管理已移除项目”；项目/分组/会话操作按钮改为 hover/focus；项目/分组加 chevron；会话选中整行浅蓝底。保留搜索、新建本地文件夹/定时任务、顶部 ProjectInfo、V1 边界。
- 真实 dev Electron CDP 截图：`docs/implementation/OctoAgent-V2侧栏-UI优化-2026-12-20.png`、`docs/implementation/OctoAgent-V2本地文件夹菜单-2026-12-20.png`。
- 回归：V2 8 pass / 119 expect；V1 new-page 12、sidebar 6、sidebar-shell-nav 8；typecheck 通过；50 项目展开 p95 约 8.6ms。当前库无分组/会话，故真实选中态/组会话视觉未覆盖；拖拽把手（P1）未实现。

## V2 主区回归 V1 与搜索框（2026-12-20）

- 用户指出 V2 新建对话后主区 UI 应与 V1 一致，只改左侧。根因是 `MakeRoute`/`InsightRoute` 无会话时走 V2 新建页；已移除这两条分支，V2 无会话/已有会话均走 V1 `MakePage`/`InsightPage`，V2 仅保留侧栏。
- V2 侧栏项目/分组“新建会话”改为设置 V1 当前项目/待定分组；顶部新建沿用当前项目；移除当前项目时设置默认项目。V2 新建页组件保留但未路由；V2.0 顶部显式位置选择器不再暴露。
- 搜索框：设计明细图没有搜索框；按 V2.0 保留搜索，但去掉黑色边框，使用 ProjectInfo 同款无边框浅底并加搜索图标。
- 验证：V2 9 pass/126 expect；V1 new-page 12、sidebar 6、nav 8；35 pass/0 fail；typecheck；真实截图 `docs/implementation/OctoAgent-V2侧栏-V1主区与搜索-2026-12-20.png`。

## PR #1308 评审修复（2026-12-21）

- 修复 P1-1：messageID 幂等查重改 `MessageV2.get` 精确查询，避免 V1 每次发送全量历史遍历。
- 修复 P0-2：V1 新建草稿 localStorage 按项目目录隔离，旧全局 key 仅默认工作区兜底；V2 侧栏项目/分组 + 仍显式设置当前项目/待定分组。
- 修复 P0-3：V1 unmount/项目切换/会话切换 flush 新建与服务端草稿；应用退出仍以 localStorage 兜底。
- 修复 P0-1：未路由的 V2 新建页首条消息 ID 改为有序生成器。
- 验证：app 29 pass/0 fail；opencode prompt 74/3（3 个 loop/cancel 超时，隔离 1/2；新增精确查询用例通过）；两端 typecheck。

## PR #1308 最新代码专项修复（2026-12-21）

- P0-1：统一 `useConversationEntry` 新建/草稿入口，V2 项目菜单补齐“新建对话”，V1 旧侧栏复用；发送前校验目标目录/项目归属，分组绑定可重试；自评审修复快速连续入口时旧路由误清最新 intent。
- P0-2：V1 Make/Insight 草稿控制器按 draftId 精确恢复与保存；同项目/分组多草稿；空草稿不落历史；旧 localStorage 兼容；服务端 DB 多草稿与 revision 冲突测试通过。
- P0-3：不可变快照、独立保存队列、切换/卸载立即 flush、pagehide/visibilitychange 兜底、附件随快照；不再依赖多个 Effect 顺序与首个 defer 恢复。
- 验证：app 59 pass/0 fail（声明 8 个测试文件）；opencode `test/sidebar/draft.test.ts` 10 pass/0 fail；两端 typecheck；T39 50 项目 × 100 会话无额外全量查询。
- 未完成：Electron/CDP 与完整 V1 MakePage 真实路由集成测试；T35 仍含源码兼容守卫；T28/T30/T37 实际会话创建与产物目录端到端未自动化。
