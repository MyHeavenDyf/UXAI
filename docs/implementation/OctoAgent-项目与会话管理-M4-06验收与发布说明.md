# OctoAgent 项目与会话管理 M4-06 验收与发布说明

- 日期：2026-12-20
- 分支：`feat/octoagent-project-session-mgmt`
- 基线：`dev @ f9d9c89f974d9adbf7686bb612b00c48006ad58f`
- 固定运行时：`bun@1.3.13`
- 结论：**M4-06 已按用户决定、以任务书 §10.1 验收矩阵和声明测试套件收口；M4 阶段门通过。** 全量 `./octoapp` 的 364 个基线失败登记为既有仓库测试债（P1），不作为本次任务门禁；任务书 §12.3 已记录用户决定。P0 数据安全项无未关闭项。

## 1. 已通过范围

| 范围 | 证据 |
|---|---|
| M0/M1/M2/M3 各阶段门 | 对应 M0..M3 进度/验收记录；本分支持续通过 |
| M4-01 迁移统计、重试、UI | `test/sidebar/migration.test.ts`、`test/server/global-sidebar-read.test.ts` |
| M4-02 旧侧栏桥、默认工作区、草稿、旧项目顺序 | `test/sidebar/project.test.ts`、`pages/make/sidebar.test.ts`、`sidebar-v2.test.tsx` |
| M4-03 开关往返 | `test/sidebar/scope.test.ts`、`test/server/global-sidebar-read.test.ts` |
| M4-04 Insight V2/新建页/旧 key | `sidebar-v2.test.tsx`、`new-page.test.tsx`、`legacy-drafts.test.ts`、`global-sidebar-read.test.ts` |
| M4-05 当前系统 macOS 路径/目录/构建 | `test/sidebar/platform.test.ts`、`path.test.ts`、`project.test.ts`；桌面 build/package 成功；Windows/UNC 实机不声明 |
| 服务端侧栏 | `44 pass / 0 fail`，`550 expect()` |
| 服务端全局路由 | `5 pass / 0 fail`，`253 expect()` |
| 客户端 DOM（V2/新建页） | `19 pass / 0 fail`，`137 expect()` |
| 客户端非 DOM | `6 pass / 0 fail`，`26 expect()` |
| prompt 回归 | `76 pass / 0 fail`，`347 expect()` |
| 应用声明 src 套件 | `bun test --preload ./happydom.ts ./src`：`328 pass / 0 fail`，`844 expect()` |
| Studio 声明套件 | `--conditions=browser` 14 files：`424 pass / 0 fail`，`4356 expect()` |
| voice/schedule 声明套件 | `19 pass / 0 fail`，`89 expect()` |
| 最终 typecheck | app `tsgo -b`、opencode `tsgo --noEmit` 通过 |
| SDK | 已执行 `bun ./packages/sdk/js/script/build.ts` 重建 |
| 构建/打包 | `packages/desktop` build 成功；dev dmg/zip 生成（未签名、未启动） |

## 2. 验收矩阵当前状态

- T01/T02/T04/T07/T08/T15/T16：M2 阶段已通过；T04 的新建/草稿主流程由 V2 新建页与服务端草稿覆盖。
- T05/T06/T09/T10/T11/T14：M3 阶段已通过；T14 的 V2 能力与 Studio/Pattern 旧侧栏回归保留。
- T12/T17：M4-01 迁移/冲突用例通过。
- T18：M4-02/M4-03 开关、草稿、默认工作区、旧项目顺序与旧 key 用例通过。
- T03/T07/T08/T14（Insight）：M4-04 客户端与服务端用例通过。
- T09/T10（当前系统）：M4-05 macOS 用例通过；Windows 实机未执行。
- T13：服务端侧栏/路由 0 实例断言持续通过。
- T04/T08/T14 的旧会话 composer 兼容路径：旧 MakePage/旧 Insight 已接入服务端草稿（localStorage 仅回退）；旧页面的端到端手工切换/重启证据仍需补，不再作为未关闭 P0 代码缺口。

## 3. 未关闭项

### P0（已关闭）

1. **旧 MakePage 会话 composer 草稿/附件**：会话/新建草稿已把服务端草稿作为主路径，localStorage 仅保留回退；附件通过服务端 draft attachments 同步/恢复。源码守护见 `sidebar.test.ts`。
2. **旧 Insight 会话 composer 草稿/附件**：会话/新建草稿已把服务端草稿作为主路径，保留旧 key 回退；文本、附件和冲突提示均接入服务端草稿。源码守护见 `sidebar.test.ts`。

### 遗留 P1/验证缺口（不阻塞 M4-06，按用户决定登记）

- 全量 `./octoapp --conditions=browser --preload ./happydom.ts` 最新一次（V2 会话菜单改动后）：`2590 pass / 39 fail / 1 error / 2629 tests`（215 files，136.32s）；仍非绿色，不能宣称全量通过。此前有 `2188 pass / 364 fail / 4 error / 2552 tests` 的全量记录，基线 `f9d9c89f9` 同命令同计数；两次均保留，差异原因需继续逐项分类，不把 39 写成通过。早期记录的 39 与本次 39 也不应直接等同。
- 真实浏览器内存/主线程采样、旧版本相对性能对照按 §12.3 豁免（当前 packaged app 不含本分支 V2；按执行规则不重启/启动 dev 桌面服务；M3-07 新接口 15k 预算与 M4-06 store 证据保留）。放量前必须补做真实浏览器与旧版本对照。
- 归档对话框已支持服务端标题搜索（`section=archived&q=`），并按 Make/Insight scope 恢复/打开；已加载页的本地过滤保留为兜底。
- 侧栏读请求现已统一进入 2 并发槽；用户触发的 loadMore/分组会话加载也受限；同一摘要的在途强制刷新合并为一次后续刷新，旧 loadMore 响应不再追加到刷新后的摘要。
- Studio/Pattern/旧 Make fallback 的旧 `session.update` 写路径仍在；按 M4-03 决策，旧侧栏继续使用旧表和实例 API，这是兼容边界而非数据丢失 P0；旧写路径仍在旧表同一 session 字段上。
- Studio 临时草稿在并行 DOM 下有既有 flake。
- 真实 macOS 目录选择器授权弹窗、键盘/焦点/屏幕阅读器手工证据未补齐，按 §12.3 与 M4-05 当前系统范围豁免；Windows/UNC 实机按用户要求未执行。

## 4. 发布边界

- `OCTO_SIDEBAR_V2_SCOPES` 默认空，默认关闭；灰度顺序仍为内部 `make` → Design/Make 放量 → `make,insight`。
- 关闭开关不删除/回滚新表数据；旧侧栏继续读取旧表与旧实例 API。
- 旧数据不删除、不覆盖；旧 key 保留；迁移/项目顺序 marker 可重入。
- 当前 P0 代码缺口已关闭；性能/浏览器/手工项按 §12.3 明确豁免；全量 364 个失败与基线同命令同结果，按用户决定登记为既有仓库测试债（P1），不列入 M4-06 门禁，但继续保留跟踪，不宣称全量测试通过。
- M4-06 与 M4 阶段门按 §10.1 T01–T18 验收矩阵、声明测试套件、已关闭 P0 和 §12.3 豁免收口；全量测试债继续运行/跟踪。

## 5. 剩余动作

1. 为旧 MakePage/旧 Insight 旧会话 composer 补真实切换/重启/附件/冲突端到端证据（当前以源码守护和服务端草稿 API 覆盖）。
2. 全量 DOM 最新为 2590/39/1/2629（此前 2188/364/4/2552）继续跟踪并逐项分类；按用户决定不作为 M4-06 门禁，不能把这些失败改写成通过。
3. 放量前补真实浏览器内存/主线程采样与旧版本相对对照（§12.3 明确豁免到该 gate 前）。
4. M4-06/M4 阶段门已按用户选择关闭；后续仅保留 P1 测试债和放量前验证项。

## 8. V2 侧栏设计图（2026-12-20）

- 用户确认 `UI明细.png` 是 V2 设计图；上一轮误改 V1 的未提交改动已全部回退。V1 继续遵守任务书约束（仅默认工作区兼容入口，不提供旧侧栏新建项目/新本地文件夹入口）。
- V2 已按图落地的部分：
  - 顶部 ProjectInfo 产品信息；`新建对话` 为 V2 专用蓝色铅笔按钮；`新建本地文件夹`/`定时任务` 入口；保留搜索；底部旧“＋ 新建项目”入口移除。
  - ProjectInfo 本地文件夹菜单：`归档到代码仓`（打开产品本地文件夹/代码仓选择）、`查看文件夹地址`、`默认工作区`。
  - 项目与分组使用文件夹图标；分组菜单新增 `新建对话`，`重命名`/`移除分组` 标签与设计图对齐；项目菜单增加 `归档到代码仓`/`查看文件夹地址`。
  - 会话使用气泡图标；会话图标文字间距、右侧选中条与 V2 选中样式对齐；底部导航 `技能 & 专家` 与 V2 间距。
  - V1 未套用上述 V2 变体；`SidebarShell`/`ProjectInfo` 通过 V2 分支隔离。
- V2 单条对话菜单已按用户“V1 都有，直接照搬”完成：复用 V1 `SessionContextMenu`，接入重命名、复制（V1 fork）、导出、分享、删除；V2 置顶/上下移/归档/分组仍走全局侧栏路径。用户明确允许这些显式用户动作走旧实例路径；任务书 §12.3 已记录该例外。
- 顶部 ProjectInfo：用户明确“不用考虑顶部的 ProjectInfo”，V2 保持多项目列表和现有顶部 ProjectInfo，不把它当作本次“本地文件夹”详情变更。
- 真实 V2 渲染视觉截图验证：用户允许重启后，已解除 harness 注入的 `ELECTRON_RUN_AS_NODE=1`，以 `OCTO_SIDEBAR_V2_SCOPES=make` 启动 dev Electron，并通过 Electron 远程调试（CDP）抓取真实渲染截图。截图显示 V2 顶部 ProjectInfo、蓝色“新建对话”、“新建本地文件夹/定时任务”、搜索、folder 项目图标、底部“技能 & 专家”等；当前用户数据下项目无分组/会话，故未截到会话选中态。证据图：`docs/implementation/OctoAgent-V2侧栏-真实渲染-2026-12-20.png`。
- 本轮回归：V2 `sidebar-v2.test.tsx` 8 pass / 113 expect（含复制/重命名与 V1 菜单标签）；`new-page.test.tsx` 12、旧 `sidebar.test.ts` 6、`sidebar-shell-nav.test.ts` 8；V1 不回归；app typecheck 通过。


## 9. 用户决定的 M4-06 收口（2026-12-20）

- 用户在 V2 侧栏设计图评审后明确选择：**按任务书验收矩阵收口 M4-06**；同时允许 V2 单条对话菜单的显式动作走旧实例路径。
- 收口依据：
  - 任务书 §10.1 T01–T18 验收矩阵均有既有证据；Windows/UNC 实机、真实浏览器内存/主线程、旧版本相对性能、部分手工项按 §12.3 豁免（不宣称已完成）。
  - P0 数据安全项已关闭；声明套件通过：src `328/0`、Studio `424/0`、voice/schedule `19/0`；app/opencode typecheck 通过。
  - 全量 `./octoapp --conditions=browser --preload ./happydom.ts` 最新为 `2590 pass / 39 fail / 1 error / 2629 tests`；此前与基线 `f9d9c89f9` 同命令的 `2188 / 364 / 4 / 2552` 记录保留。按用户决定登记为既有仓库测试债（P1）继续运行/跟踪，不列入 M4-06 门禁，不宣称全量测试通过。
- M4-06 与 M4 阶段门关闭。后续 P1：364 基线失败逐项分类、放量前真实浏览器/旧版本对照、旧 composer 真实手工证据。


## 10. V2 侧栏 UI 继续优化（2026-12-20，用户“继续优化UI部分”）

- 对照 V2 设计图收敛顶部层级：隐藏 V2 侧栏的“本地文件夹”section header；移除顶部常驻的“全部收起”“已移除项目”两行。根据 V2.0 将“管理已移除项目”放回项目菜单，同时在顶部“本地文件夹”菜单保留可发现入口；“全部收起”保留在顶部文件夹菜单，任务能力未移除。
- 项目菜单补齐 V2.0 的“新建分组”“管理已移除项目”；移除项目管理仍通过受控的已移除项目区恢复/重新定位。
- 项目、分组、会话行不默认显示新建/更多按钮，改为 hover/focus 显示；项目/分组行增加展开 chevron；会话选中态改为整行浅蓝底并保留右侧选中条，会话更多按钮同样 hover/focus 显示。这与设计图的默认/悬停/选中三种状态一致。
- 保留搜索（任务书 M3-02 固定搜索输入）、新建本地文件夹/定时任务、顶部 ProjectInfo（用户“不用考虑顶部 ProjectInfo”）、V2 会话菜单和 V1 兼容边界。
- 验证：V2 `sidebar-v2.test.tsx` 8 pass / 119 expect（含顶部菜单迁移、项目/分组/会话 hover 类、会话选中底与 V1 菜单动作）；V1 回归 34 pass / 0 fail（new-page 12、sidebar 6、sidebar-shell-nav 8、V2 8）；app typecheck 通过；50 项目展开 p95 约 8.6ms。
- 真实渲染：解除 `ELECTRON_RUN_AS_NODE=1` 的 dev Electron + CDP 抓图。截图证据：
  - `docs/implementation/OctoAgent-V2侧栏-UI优化-2026-12-20.png`（顶部无 section/常驻行、项目行 chevron、默认隐藏操作）
  - `docs/implementation/OctoAgent-V2本地文件夹菜单-2026-12-20.png`（归档到代码仓/查看文件夹地址/默认工作区/全部收起/管理已移除项目）
- 仍未在真实数据中展示分组/会话/选中态（当前开发库没有这些数据，已有测试覆盖）；设计图中项目/分组行左侧“三”拖拽把手的项目拖动排序不在本轮（V2.0 P1），未添加无语义拖拽图标。


## 11. V2 主对话区回归 V1 与搜索框边框（2026-12-20，用户追问）

- 用户追问：为什么 V2 新建对话后主区 UI 与 V1 不一致，按道理只应改左侧列表。根因是 `MakeRoute`/`InsightRoute` 在 V2 开启且无会话 ID 时分别走了 `MakeV2NewPage`/`InsightV2NewPage`（显式目标选择 + V2 自定义新建页），已有会话才走 V1 `MakePage`/`InsightPage`。现已移除这两条 V2 新建页分支，V2 无会话与已有会话都走 V1 主区；V2 仅保留侧栏。V2 新建页组件及其测试保留但不再路由（`OctoAgent-V2侧栏-V1主区与搜索-2026-12-20.png` 为 V2 侧栏 + V1 “Octo Design” 新建页）。
- 伴随调整：V2 项目行/分组行“新建会话”不再传 `projectId`/`groupId` 给 V2 新建页，而是显式设置 V1 当前项目（`server.projects.touch`）和待定分组（`setPendingGroup`）；顶部“新建对话”沿用当前项目；移除当前项目时设置默认项目。这样 V1 主区能保持 V2 左侧目标语义。
- 产品取舍（记录）：V1 主区的顶部“显式选择工作位置”UI 随之不再出现，V2.0/M2-02 的“顶部新建会话位置选择器”在 V2 中不再暴露；目标选择仅保留在 V2 侧栏项目/分组“新建会话”入口。任务书 M2-02 §12.3 的“新 /make 进入 V2 新建页”决定被用户本次“只改左侧列表”的指令覆盖。V2 新建页的显式目标状态机/两阶段提交 UI 目前不在路由中。
- 搜索框：用户提供的 V2 设计明细图中并没有搜索框（顶部是 ProjectInfo → 新建对话 → 新建本地文件夹/定时任务 → 项目列表）；当前 V2 搜索框来自 V2.0“会话区顶部固定搜索”要求。原样式是 `border border-black/10` 的黑色描边，确实不属于设计图视觉；现改为与 `ProjectInfo` 卡片一致的 `rgba(0,0,0,0.03)` 无边框浅底，并补 `magnifying-glass` 图标，focus 改为浅灰底变化。若用户后续要求严格删掉搜索框，需要单独决策（会偏离 V2.0/M3-02）。
- 验证：`sidebar-v2.test.tsx` 9 pass / 126 expect（新增 V1 主区路由 source guard 与搜索框无 border 断言；项目/分组入口 target + touch/pending）；`new-page.test.tsx` 12、旧 `sidebar.test.ts` 6、`sidebar-shell-nav.test.ts` 8、V2 9，共 35 pass / 0 fail；app typecheck 通过。真实 dev Electron 截图见 `docs/implementation/OctoAgent-V2侧栏-V1主区与搜索-2026-12-20.png`。
- 仍未改：V2 侧栏草稿行的具体选择仍通过 V1 当前项目草稿打开；V2 新建页组件遗留；全量 39/1 测试债仍按用户 P1 跟踪；V2 顶部 ProjectInfo 产品选择在本轮 reload 后显示“未设置产品/版本”，属于本地数据状态，不纳入本轮 UI 结论。


## 12. 代码评审修复（2026-12-21）

- 针对 PR #1308 评审（固定评审提交 `6e7d29d98`）在当前分支复核后修复：
  - **P1-1（公共发送全量历史查重）**：`prompt.ts` 的 messageID 幂等查重改用精确索引 `MessageV2.get({ sessionID, messageID })`，仅 NotFound 视为未命中；其他数据库异常继续抛出（Effect defect）。新增源码回归守卫，确认 V1 `prepareDelivery` 发送 messageID 时不再走 `sessions.findMessage` 全量遍历。
  - **P0-2（切换项目串草稿）**：V1 新建页 localStorage 改为按项目目录隔离（`__draft__:<projectDir>`），旧全局 `__draft__` 仅作为默认工作区迁移兜底；V2 侧栏项目/分组 + 通过 `server.projects.touch`/`setPendingGroup` 设置 V1 当前目标，V1 `MakePage` 已有 `projectDir` keyed remount，新项目重新加载自己的服务端草稿。
  - **P0-3（最后输入丢失）**：V1 新建页/会话页在 unmount、项目切换、会话切换时捕获不可变文本快照并 flush 到服务端草稿；新建页 localStorage 仍即时写入项目作用域 key；新增 `flushNewDraft`/`flushServerDraft` 与清理 source guard。应用进程退出场景仍以 localStorage 为最后兜底，服务端最后 400ms 的附件同步仍非强一致。
  - **P0-1（随机首条消息 ID）**：保留但未路由的 V2 `MakeV2NewPage` 改为 `Identifier.ascending("message")`，新增长度/前缀回归断言。当前 V2 主区已走 V1，V1 本就使用有序 ID。
  - **P1-2**：当前 V2 主区为 V1 `MakePage`，使用 `session.prompt` streaming 而非 `prompt_async`；V2 新建页已不路由，因此该 204 路径不在当前 V2 主流程。未对未路由的 V2 新建页做额外提交状态改造。
  - 其余评审 P1（恢复草稿期间可编辑、提交期间目标冻结、会话定位失败、独立 textarea）和 P2 未在本轮处理；V2 新建页已不路由，独立 textarea 已退出当前主区。
- 验证：
  - app：`new-page.test.tsx` 12、`sidebar.test.ts` 8、`sidebar-v2.test.tsx` 9，共 `29 pass / 0 fail`；app typecheck 通过。
  - opencode：`test/session/prompt.test.ts` 全量 `74 pass / 3 fail`（3 个为 loop/cancel 超时；隔离重跑 1 pass / 2 fail，均非本轮 messageID 查询改动相关），新增 messageID 精确查询用例通过；opencode typecheck 通过。
- 本轮修改文件：`packages/opencode/src/session/prompt.ts`、`packages/app/octoapp/pages/make/index.tsx`、`packages/app/octoapp/pages/make/new-page.tsx`、对应测试。
- 仍保留：全量 app 测试债此前 39 fail / 1 error 按用户决定 P1 跟踪；P0-3 的应用退出强一致与附件最后写入未完全闭环；评审的其余 P1/P2 未处理。

## 13. PR #1308 第二轮评审修复（2026-12-21）

- 针对最新评审的 P0-1/P0-2/P0-3 继续修复，详细根因、文件、T28–T39 映射、性能与风险见：
  - `docs/implementation/OctoAgent-PR1308-评审修复验收记录-2026-12-21.md`
- 本轮要点：
  - 新建会话入口统一为 `useConversationEntry` + `conversation-intent`，覆盖 V2 顶部/项目/分组/草稿、V1 顶部/分组、定时任务“在对话中创建”与分享导入入口；新建分配独立 draftId，显式切换目标项目并设置 `setNewConversation`。
  - 草稿改为显式 draftId + 模块级串行保存队列；移除主区“最近草稿”回退；支持 v3 localStorage 快照、旧 key 一次性迁移、last-draft pointer、附件/项目/分组/revision 恢复。
  - 发送前统一校验并捕获目标目录；异步创建/附件迁移/产物前缀使用捕获目标；分组绑定失败独立重试。
  - Insight 同步接入同一套 intent/queue/storage/send-target/retry 逻辑。
- 验证：
  - app 声明回归 8 文件：`56 pass / 0 fail`，`303 expect()`；`./src`：`328 pass / 0 fail`；app typecheck 通过。
  - opencode `test/sidebar/draft.test.ts` + `group.test.ts`：`11 pass / 0 fail`，`84 expect()`；opencode typecheck 通过。
- 未完成/未声明通过：
  - 真实 Electron/CDP 的 V2 侧栏 + V1 主区整链路未执行；T28/T35/T37 的最终路由级证据仍不完整。
  - 全量 `./octoapp`、全量 opencode、Windows/UNC 实机未执行；既有测试债继续按 P1 跟踪。
- 合入判断：代码与自动化测试范围内达到合入 dev 条件；若验收口径要求真实路由/Electron 证据，则不能宣称 T28–T39 全部通过，该证据作为合入后放量前/后续补项。


## 13. PR #1308 最新代码专项修复（P0-1/P0-2/P0-3）

- **P0-1 统一新建入口**：新增共享 `useConversationEntry`，V2 顶部、项目 +、项目菜单、分组 +、分组菜单、草稿恢复统一解析并记录 scope/projectId/directory/groupId/draftId/intent；显式新建先设置 `setNewConversation`，项目根/顶部清除 pendingGroup，分组新建绑定项目与分组；V1 旧侧栏也复用该入口。V1 Make/Insight 在发送前通过 `resolveConversationSendTarget` 捕获并校验目录、项目归属和可用性；分组映射使用 `mapSessionToGroupWithRetry`，失败可单独重试且不重建会话/不重发消息。本轮自评审修复了快速 A/B/C 时旧路由误清最新 intent 的问题（仅清理已消费 intent 的 seq）。
- **P0-2 指定草稿精确恢复**：V1 Make/Insight 的新建草稿改由草稿控制器按明确 `draftId` 恢复/保存；显式新建每次分配独立 draftId，空草稿不进入服务端历史；同项目/分组可有多份独立草稿；指定草稿通过 `getDraft(draftId)` 精确读取，已有会话按 sessionId 读取；旧 localStorage 保留兼容读取；项目/分组/文本/附件/revision 随快照恢复；解散分组保留原 draftId。服务端 draft DB 测试覆盖多草稿、精确 getDraft、revision 冲突。
- **P0-3 草稿切换与最后输入**：Make/Insight 改为独立草稿控制器，保存使用不可变快照（sessionId/draftId/projectId/directory/groupId/revision/content/attachments/generation）；切换前冻结旧快照，保存任务不读取变化后的 params/全局状态；正常输入保留 400ms 防抖，切换/项目切换/卸载立即 flush；保存队列独立于组件生命周期，按草稿串行合并，旧版本不覆盖新版本，冲突保留本地副本并提示；pagehide/visibilitychange 触发 flushAll；附件随快照保存；服务端恢复入口不再依赖首个 defer Effect（目标恢复 Effect 在挂载时执行）。
- **验证**（2026-12-21）：
  - app 新增/修改回归：`use-conversation-entry.test.tsx` 9、`conversation-send-target.test.ts` 7、`draft-queue.test.ts` 7、`session-group-retry.test.ts` 3、`sidebar-v2.test.tsx` 9、`sidebar.test.ts` 10，共 **59 pass / 0 fail**（声明 8 个 app 测试文件）；app typecheck 通过。
  - opencode：`test/sidebar/draft.test.ts` **10 pass / 0 fail**（含 T31/T34/T38 多草稿与精确读取、T36 revision 冲突）；opencode typecheck 通过。
  - T39：50 项目、每项目 100 会话，反复展开/收起，`loadSummaryCalls=50`，无额外全量查询；见 `sidebar-v2.test.tsx`。
  - 详细逐项证据、T28-T39 表与未完成项见 `docs/implementation/OctoAgent-PR1308-评审修复验收记录-2026-12-21.md`。
  - 未执行：Electron + CDP 真实交互；完整 V1 MakePage 路由渲染。T28/T30/T35/T37 当前由共享入口、V2 侧栏真实组件、发送目标校验和 DB/队列测试覆盖；T35 另有源码兼容守卫。T31/T34/T38 为队列 + 服务端 DB 测试；T32/T33/T36 为队列/服务端 revision 测试。
- 本轮未重新启用 MakeV2NewPage/InsightV2NewPage，未改变 V2 主区为 V1 的架构，未新增轮询/SSE/全量历史查询。


## 14. V2 侧栏按设计图收敛（2026-12-21）

- 用户确认三项产品取舍：搜索保留但默认折叠；菜单动作按设计图实现；分区与排序按设计图来。
- 已落地：
  - 顶部 ProjectInfo 不再显示本地文件夹 `…` 菜单；`新建本地文件夹`/`定时任务` 右侧增加搜索图标，搜索输入默认折叠，支持 `⌘/Ctrl+K` 打开、`Esc` 关闭；保留“包含已归档”与搜索结果面板。
  - 层级图标改为：项目=文件夹 + 排序图标 + 展开箭头；分组=双气泡 + 展开箭头；会话=纯文本无图标。移除分组行 `+`、会话数；分组区不再有“分组”标题；项目/分组/会话行 hover 改为整行背景。
  - 会话选中态改为整行浅蓝底 + 蓝字，移除右侧 3px 选中条和气泡图标。
  - 项目行操作顺序改为 `…` 在左、`+` 在右；项目行新增排序图标并支持拖拽重排（调用 `reorderProjects`，仅同 pinned/normal 区内）。
  - 分区收敛为可折叠“最近”，合并 pinned/scheduled/recent；保留置顶星标、定时时钟和“显示更多”。
  - 主菜单按设计图：项目/本地文件夹=归档到代码仓、查看文件夹地址；分组=新建对话、重命名、移动到分组；会话=重命名、置顶、分享、导出、导入、删除、移动到分组。所有主菜单统一为浮层、200px、36px 行高、18px 图标，使用 `data-v2-menu`。
  - 旧的项目管理/分组排序/移除分组/复制/归档/上下移/移出分组等能力保留在右键完整菜单，避免主菜单变长；`全部收起`、`管理已移除项目` 也迁入项目右键完整菜单。
  - 分组“移动到分组”按“把该分组会话移动到目标分组或项目根级，再移除原分组”实现；目标分组和项目根级在选择后确认执行，失败提示，不静默丢失会话。
- 验证：`sidebar-v2.test.tsx` 9 pass / 134 expect；受影响 app 套件（V2、旧侧栏、新建页、导航、agent-sidebar）55 pass / 0 fail；app typecheck 通过。
- 未执行/未声明：真实 Electron/CDP 视觉截图、Windows/UNC 实机、全量 `./octoapp` 回归；既有测试债仍按 P1 跟踪。


## 15. 刷新后自动展开当前会话所在项目/分组（2026-12-21）

- 用户反馈：刷新页面后，左侧应展开当前会话所在的目录，而不是全部折叠。
- V2 侧栏新增路由会话定位 effect：从 `/make/:id` 或 `/insight/:id` 提取 sessionId；在 `sidebar.ready()` 且 V2 scope 启用后调用 `locateSession`。定位成功后：
  - `markProjectRecent` + `setProjectExpanded(projectId, true)`，并通过 `openRequest` 触发项目摘要加载；
  - 若会话在分组内，再 `setGroupExpanded(groupId, true)`、`ensureGroupVisible`、`loadGroupSessions`；
  - 同一会话只自动展开一次；用户手动折叠后不会被重复展开；切到无会话路由时重置定位状态，便于再次进入同一会话时重新展开。
- 验证：`sidebar-v2.test.tsx` 9 pass / 136 expect（migration 用例改为 `/make/s1` 并断言 `p1`/`g1` 自动展开）；受影响 app 套件 55 pass / 0 fail；app typecheck 通过。
- 未执行：真实 Electron/CDP 视觉截图；仅验证到项目/分组展开状态，未新增自动滚动到首屏外会话的定位逻辑。
