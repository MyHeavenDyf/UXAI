# 主线同步矩阵：`origin/dev` → `exp/harness-base-switch`

> 本文是**只读分析产物**：未修改任何源码、未解决任何冲突、未提交。文中「事实」均可由第 0 节命令复现；「判断 / 建议」单独标注，不与事实混写。

> **⚠️ 口径更新（M10-I-1，2026-12-18）**：第 0–6 节的基准是**陈旧的 `origin/dev` 引用** `e0b2600b4`（2026-12-16），其中的 **132 / 179 / 309 / 319 / 67 / 23** 等数字**已不成立**，仅作历史记录保留。当前口径见 **§7**（`origin/dev` = `a21551ee0`，落后 **195**、领先 **283**）。每次 fetch 后请用 `docs/goal/deepseek-harness-migration/scripts/dev-sync-recompute.sh` 重算，结果追加到 `dev-sync-history.tsv`。

---

## 0. 复现命令

```bash
# 基准
git rev-parse HEAD                      # cfc4031debd8d84b7ed5336be3b7ed0b958f66d3
git rev-parse origin/dev                # e0b2600b407f1862f8b5d6fa01d6a4070348f06a
git merge-base HEAD origin/dev          # aab55d6d88e9ed2ba8537ca394c9fbf941b05c84

# 提交数
git log --oneline HEAD..origin/dev | wc -l            # 132（dev 独有）
git log --oneline origin/dev..HEAD | wc -l            # 179（DSH 分支独有）
git log --format='%H%x09%P' HEAD..origin/dev | awk -F'\t' '$2 ~ / / {m++} $2 !~ / / {n++} END {print m, n}'   # 36 merge / 96 单亲

# 两侧改动文件集合与交集
git diff --name-only HEAD...origin/dev      > dev_files.txt     # 309
git diff --name-only origin/dev...HEAD      > head_files.txt    # 319
comm -12 <(sort dev_files.txt) <(sort head_files.txt)           # 67 个重叠文件

# 两侧规模
git diff --stat HEAD...origin/dev | tail -1      # 309 files, +40736 / -2564
git diff --stat origin/dev...HEAD | tail -1      # 319 files, +78979 / -959

# 重叠文件是否已一致（blob 级）
for f in $(cat overlap.txt); do
  [ "$(git rev-parse HEAD:$f)" = "$(git rev-parse origin/dev:$f)" ] && echo same || echo diverge
done

# 冲突预演（不落工作区、不改 index）
git merge-tree aab55d6d HEAD origin/dev > mergetree.txt
grep -cE '^(changed in both|added in both)$' mergetree.txt
grep -c '^+<<<<<<< ' mergetree.txt

# modify/delete 冲突（双向）
while read -r f; do git cat-file -e "HEAD:$f" || git cat-file -e "aab55d6d:$f" && echo "MODIFY/DELETE $f"; done < dev_files.txt

# 是否已有 patch 等价的移植
git cherry -v HEAD origin/dev | grep -c '^-'      # 0
```

---

## 1. 概览统计（事实）

| 指标 | 数值 |
| --- | --- |
| `origin/dev` 独有提交 | **132**（96 个单亲提交 + 36 个 merge；36 个 merge 中 **20 个**相对第一父无文件差异） |
| DSH 分支独有提交 | 179 |
| merge-base | `aab55d6d88e9ed2ba8537ca394c9fbf941b05c84` |
| dev 侧改动文件 | **309** 个（`+40736 / -2564`） |
| DSH 侧改动文件 | **319** 个（`+78979 / -959`） |
| **重叠文件（交集）** | **67** 个 |
| ├ 两侧 blob 完全一致（已同步） | **26** 个 |
| └ 两侧分叉（需人工合并） | **41** 个（`merge-tree`：`changed in both` 37 + `added in both` 4） |
| 预演冲突 | **23 个文件 / 57 个冲突块** |
| dev 侧新增文件（merge-base 无） | 135 个，其中 **120 个在 HEAD 上不存在**（纯新增，合并无冲突） |
| dev 侧改动但 HEAD 未触碰的文件 | **242** 个（可干净合并，但存在语义风险） |
| modify/delete 冲突 | **0**（双向均为 0：dev 没有改 HEAD 删掉的文件，反之亦然） |
| `git cherry` 已有 patch 等价的 dev 提交 | **0**（96 个单亲提交全部 `+`）——说明 DSH 分支的 dev 内容是**人工改写移植**，不是 cherry-pick |
| 96 个单亲提交中触及重叠文件的 | **42** 个 |

---

## 2. 能力域分类（事实）

132 个提交 = 96 个单亲提交（按能力域分类）+ 36 个 merge（不单独归类，仅计入概览）。

| 域 | 提交数 | 触及重叠文件的提交 | 代表提交 | 主要文件 | 与 DSH 改动重叠 |
| --- | --- | --- | --- | --- | --- |
| **A. 会话性能 / SSE / 日志 / 正确性** | **13** | 12 | `7905656fc` fix(octoagent): 按用户侧卡顿任务书修复 P0（Prompt 打点/SSE/日志/实例抖动/子会话竞态）<br>`ec01b29ad` fix(octoagent): 按 PR1261 评审意见修复 EventReplay/Logger/SSE 等正确性阻塞项<br>`767ff376c` fix(octoagent): 修复 PR1261 评审遗留问题并补充分层性能日志<br>`7961337d2` fix(octoagent): 修复心跳 SSE id、Logger 滚动降级，并为会话查询加目录复合索引<br>`2e3fbae81` perf(octoagent): 新目录首条消息冷启动关键路径拆分与多目录调度收敛<br>`a64bea085` fix(session): 兼容历史负数 Token 修复消息读取 400 | `packages/opencode/src/session/{prompt,llm,processor,message-v2,session,session.sql,session-category-query}.ts`、`src/server/event-replay.ts`、`src/server/routes/instance/{event,httpapi/event}.ts`、`src/project/{bootstrap,instance-store,instance-runtime}.ts`、`src/util/{perf,event-loop,debug-abort}.ts`、`packages/core/src/util/log.ts`、`packages/app/octoapp/context/{global-sdk,global-sync,sync}.tsx`、`packages/app/octoapp/utils/{perf-log,long-task,child-session-restore,inflight-cache}.ts` | **是（25 个重叠文件，含 4 个冲突文件）** |
| **B. 附件与资产 / 文件扫描** | **9** | 9 | `2fa74a239` fix(artifact): 默认只排除依赖缓存目录并支持配置<br>`b74f5c456` fix(artifact): Session 级递归达到深度上限时返回 truncated<br>`ac06734bf` feat(make): @ 搜索透传截断状态并补强递归扫描<br>`80e36d090` fix(make): 防止文件列表竞态并完善递归扫描<br>`1e08b8edb` fix(make): 修复多会话切换时项目文件列表重复请求<br>`6ed60b121` / `7e814d3ff` / `f1cdf86ce` 定时任务附件统一 | `src/server/routes/instance/{artifact,artifact-shared}.ts`、`httpapi/{groups,handlers}/artifact.ts`、`src/config/config.ts`、`packages/core/src/util/file-attachments.ts`、`packages/app/octoapp/pages/make/utils/{artifact-file-api,artifact-refresh}.ts`、`pages/make/components/{addon-menu,mention-popover,design-files}`、`packages/app/octoapp/pages/insight/lib/upload.ts` | **是（24 个重叠文件；artifact.ts 3 块、handlers/artifact.ts 2 块、config.ts 1 块）** |
| **C. 权限与审批（子代理派发）** | **3** | 0 | `9bdf8388f` feat(design): DMG 深评按批次派子代理 critic_batch (SPEC-DES-012)<br>`0cb3ad3e7` feat(design): octo_code 同样放行派发 critic_batch<br>`53c9a1407` fix(design): critic_batch 权限改回黑名单写法 | `src/agent/agent.ts`、`src/agent/prompt/{critic_batch,octo_code,octo_design}.txt`、`test/agent/agent.test.ts` | **否（0 重叠，全部为 dev 新增/未触碰文件）** |
| **D. 业务 UI（Studio / Insight / Make / Design / Schedule）** | **22** | 9 | `807ef50f8` feat(schedule): 定时任务侧栏分区与会话头部编辑入口<br>`5cc5556a2` fix(schedule): create tasks and route history jumps by surface<br>`4aa243cae` fix(schedule): 定时任务模型必选，默认模型解析失败不再留空会话<br>`b3b432b7c` feat: Design add 创建分支对话（session fork）<br>`2960a4161` / `0c344439d` / `59e6482df` fix(studio): 画布 @引用 / 导入 / 样式<br>`98c987a04` feat: Design 增加分享按钮 | `packages/app/octoapp/pages/studio/**`（board 全套）、`pages/make/**`、`components/schedule-*.tsx`、`components/{agent-sidebar,sidebar-shell,session-context-menu,grouped-sidebar}.tsx`、`hooks/use-schedule-sessions.ts`、`src/schedule/{schedule,worker,projectors}.ts`、`src/server/routes/instance/{schedule,studio,session}.ts`、`httpapi/{groups,handlers}/{schedule,studio,session}.ts`、`packages/core/src/studio*.ts`、`migration/20261216085006_session_forked_from/**` | **是（31 个重叠文件；schedule-create-dialog.tsx 10 块、其测试 6 块、schedule-content.tsx 2 块、schedule.ts 2 块、worker.ts 2 块）** |
| **E. 记忆 Memory** | **24** | 4 | `4b871db34` fix(memory): 跨作用域迁移冲突保护、元数据敏感信息防护、clear 锁竞争与会话缓存竞态<br>`87c1c0486` fix(memory): 迁移可恢复事务、clear 保留墓碑并异步化、锁初始化协议、记忆入口显式开关<br>`3f64efc74` fix(memory): 迁移恢复防复活、文件系统异常语义、journal 路径安全、项目切换数据隔离<br>`05fac2bae` fix(memory): 切换记忆开关不再中断进行中的会话<br>`04959a874` feat(memory): 记忆支持手动新增/编辑与用户保护，新增独立记忆对话框 | `src/memory/{persist,store,worker,extract,item,config-reload}.ts`、`src/server/routes/instance/memory.ts`、`httpapi/{handlers,groups}/instance.ts`、`httpapi/errors.ts`、`src/config/config.ts`、`src/server/routes/global.ts`、`packages/app/octoapp/components/{dialog-memory,memory-dialog-store,settings-tabs,sidebar-shell-nav,dialog-settings}.tsx`、`i18n/{en,zh}.ts`、`test/memory/**` | **是（6 个重叠文件：config.ts、routes/global.ts、agent-sidebar.tsx、httpapi-bridge.test.ts、sdk gen ×2）** |
| **F. 模型与 Provider（含 model-status）** | **14** | 3 | `d3a3b7e5f` feat(model-status): 请求生命周期采集 + 状态管理器与状态机<br>`64459d012` feat(model-status): Provider 健康探测 + 状态路由 + SDK<br>`5c5d3d09e` fix(model-status): 关闭 PR #1270 评审 P1 全部问题并完成 P2<br>`8c0b4a472` fix(model-status): 关闭综合评审问题（探测准确性、误标红、前端白屏与断连）<br>`2791796d4` fix(model-status): 模型 ID 严格匹配、403 分类、流式读取与快照重试<br>`b0820bb57` fix(make): 排序子会话并修复 Provider 远程目录阻塞 | `src/model-status/**`（14 个新模块）、`src/config/model-status.ts`、`src/provider/provider.ts`、`src/plugin/model-headers.ts`、`src/session/{llm,processor,compaction}.ts`、`src/project/bootstrap.ts`、`src/server/routes/instance/model-status.ts`、`httpapi/{groups,handlers}/model-status.ts`、`packages/app/octoapp/context/model-status*.{ts,tsx}`、`components/model-status-indicator.tsx`、`utils/model-key.ts`、`packages/core/src/flag/flag.ts`、`docs/goal/model-status-awareness/**`（15 篇） | **是（10 个重叠文件：config.ts、flag.ts、httpapi/{api,server,index}.ts、global-sdk.tsx、schedule 两个测试、sdk gen ×2）** |
| **G. SDK 与协议（横切）** | 0（无专属提交） | — | 11 个提交触及 `packages/sdk/js/src/v2/gen/*`（`64459d012`、`807ef50f8`、`04959a874`、`4b871db34`、`b3b432b7c`、`59e6482df`、`f30d5696e`、`2fa74a239`、`ac06734bf`、`5cc5556a2`、`8c0b4a472`） | `packages/sdk/js/src/v2/gen/{sdk.gen,types.gen}.ts` | **是（生成物，两侧均大改；types.gen.ts 7 个冲突块）** |
| **H. 构建打包与桌面** | **3** | 1 | `fc06919e0` fix(desktop): preload 的 mcpConfigWrite 改为按需兜底，避免注入块重复定义导致打包报错<br>`75e0522c2` fix(octoagent): global-sync 不再新增 solid-js import，避免与打包注入块重复声明<br>`7143fcbd7` fix(studio): 视频资源打包后不加载问题修复 | `packages/desktop/src/{preload/index,preload/types,main/renderer-media,main/windows}.ts`、`packages/app/octoapp/context/global-sync.tsx` | **是（1 个：global-sync.tsx，2 个冲突块）** |
| **I. 其他（welink / 云推送 / 分享 / 杂项）** | **8** | 4 | `4c8979df3` / `25edeb427` feat: 更新云推送功能，增加 ws 助手连接能力<br>`396852e3a` / `42d01abec` / `7dabe0820` feat: add welink 通信接口<br>`a6d991e23` / `441f0a4c5` / `ae7ef10a6`（单亲提交，标题为 Merge branch 'dev_ghy' into dev_od） | `packages/app/octoapp/utils/personal-assistant.ts`、`pages/make/{personal-assistant-runner,lib/electron-api,utils/{auto-archive,question-bridge,reply-text,share-utils}}.ts(x)`、`components/settings-cloud-sync.tsx`、`packages/desktop/src/{main/ipc,preload/*}.ts` | **是（1 个：pages/make/index.tsx）** |

合计：13 + 9 + 3 + 22 + 24 + 14 + 3 + 8 = **96**（另 36 个 merge）。

---

## 3. 重叠文件清单（按风险排序）

### 3.1 高风险：两侧分叉且预演冲突（23 个文件 / 57 个冲突块）

排序依据：冲突块数量 × 两侧改动量 × 语义影响面。

| # | 文件 | 冲突块 | dev 侧 | DSH 侧 | 风险说明（事实依据） |
| --- | --- | --- | --- | --- | --- |
| 1 | `packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts` | **4** | +66 / -14 | **+332 / -6** | DSH 运行时路由核心被重写；dev 侧改动 import `@/util/perf`（`elapsedMs/PerfPrefix/PerfTrace/perfInfo/perfWarn/traceIDFrom`），而 `src/util/perf.ts` **在 HEAD 上不存在** |
| 2 | `packages/sdk/js/src/v2/gen/types.gen.ts` | **7** | +508 / -90 | +747 / -165 | 生成物，两侧各自重新生成；`sdk.gen.ts` 另有 +281/-3 vs +573/-0 差异（0 冲突块但必然语义分叉）。按 AGENTS.md 应重新生成而非手解 |
| 3 | `packages/app/octoapp/components/schedule-create-dialog.tsx` | **10** | +268 / -58 | +76 / -20 | 两侧各自演进定时任务创建对话框；dev 侧引入附件图标 / `showScheduleCreatedToast` / `usesTime()` 分支，HEAD 侧为移植版 |
| 4 | `packages/app/octoapp/context/global-sdk.tsx` | **3** | +160 / -21 | +149 / -20 | SSE 连接层；两侧心跳看门狗（`HEARTBEAT_TIMEOUT_MS` / `server.heartbeat`）均已存在，dev 侧新增 `connected` 信号（供 model-status 订阅失效）与 model-status 接线 |
| 5 | `packages/opencode/src/config/config.ts` | **1** | +100 / -17 | +10 / -0 | 配置 schema 枢纽，被 A/B/E/F 四域同时触及；dev 侧新增 `artifact.recursive_limit`、`model_status`、`Config.updateGlobal` 与 `perfInfo` 打点（同样依赖不存在的 `@/util/perf`） |
| 6 | `packages/opencode/src/server/routes/instance/artifact.ts` | **3** | +20 / -2 | +30 / -5 | `truncated` 字段两侧均已有，dev 侧补注释与 `artifact.recursive_exclude` 配置读取 |
| 7 | `packages/opencode/src/server/routes/instance/httpapi/handlers/artifact.ts` | **2** | +41 / -63 | +48 / -63 | 两侧删除量一致（-63），新增部分分叉 |
| 8 | `packages/app/octoapp/components/schedule-create-dialog.test.tsx` | **6** | +226 / -0 | +183 / -0 | `added in both`：两侧各自新增同名测试文件 |
| 9 | `packages/app/octoapp/components/schedule-content.tsx` | **2** | +134 / -50 | +47 / -14 | 定时任务列表页（surface 分类 / 立即运行防重复） |
| 10 | `packages/opencode/src/schedule/worker.ts` | **2** | +14 / -5 | +32 / -2 | 执行器：附件渲染统一、默认模型解析失败不留空会话 |
| 11 | `packages/opencode/src/schedule/schedule.ts` | **2** | +116 / -1 | +141 / -1 | 两侧都大幅扩展 schedule 服务 |
| 12 | `packages/app/octoapp/context/global-sync.tsx` | **2** | +109 / -20 | +138 / -40 | 同步层；既是 A 域（事件/去重）又是 H 域（solid-js import 打包）冲突点 |
| 13 | `packages/app/octoapp/utils/perf-log.ts` | **2** | +193 / -0 | +201 / -0 | `added in both`，前端打点工具 |
| 14 | `packages/app/octoapp/utils/long-task.ts` | **2** | +35 / -0 | +36 / -0 | `added in both` |
| 15 | `packages/opencode/src/server/routes/instance/session.ts` | **1** | +1 / -1 | **+475 / -74** | dev 侧仅 1 行（fork 相关），HEAD 侧为 DSH 会话路由大改；单行改动落在被重写文件上，需确认落点 |
| 16 | `packages/opencode/src/server/routes/instance/artifact-shared.ts` | **1** | +222 / -6 | +222 / -6 | 两侧 numstat 完全相同但 blob 不同（1 处冲突）→ 高度相似，属易合并项 |
| 17 | `packages/opencode/src/server/routes/instance/schedule.ts` | **1** | +68 / -0 | +71 / -0 | — |
| 18 | `packages/opencode/src/server/routes/instance/httpapi/server.ts` | **1** | +3 / -1 | +9 / -1 | RELEASE_CHECKLIST 记录历史上此文件曾冲突（同时保留 RuntimeApi 与 ScheduleApi） |
| 19 | `packages/opencode/src/server/routes/instance/httpapi/index.ts` | **1** | +6 / -1 | +13 / -1 | 同上，路由注册 |
| 20 | `packages/app/octoapp/pages/make/index.tsx` | **1** | **+583 / -255** | +323 / -195 | 两侧改动量最大的前端文件；B/D/I 三域都改它 |
| 21 | `packages/app/octoapp/pages/make/components/insight-turn.tsx` | **1** | +30 / -1 | +12 / -15 | 思考过程显示 bug（`aa434e149`）落点 |
| 22 | `packages/app/octoapp/context/sync.tsx` | **1** | +116 / -25 | +168 / -50 | 会话同步层 |
| 23 | `packages/app/octoapp/components/schedule-sidebar-section.test.tsx` | **1** | +238 / -0 | +237 / -0 | `added in both` |

（表中 23 行即全部 23 个预演冲突文件；`schedule-sidebar-section.test.tsx` 与 `schedule-create-dialog.test.tsx` 均为 `added in both`。）

### 3.2 中风险：两侧分叉但预演可自动合并（18 个文件，0 冲突块）

自动合并不代表语义正确，需逐个复核：

`packages/app/octoapp/components/agent-sidebar.tsx`（dev +65/-1 vs HEAD +54/-1）、`components/schedule-history.tsx`、`context/global-sync/queue.test.ts`（+204/-1 vs +204/-1，numstat 相同但 blob 不同）、`pages/insight/components/conversation-header.tsx`、`pages/make/components/addon-menu/index.tsx`（+43/-38 vs +3/-0）、`pages/make/components/design-files/design-files-panel.tsx`（+63/-20 vs +42/-20）、`pages/make/components/mention-popover/index.tsx`（+56/-43 vs +5/-2）、`packages/core/src/flag/flag.ts`（+5 vs **+38**）、`packages/opencode/src/bus/index.ts`、`src/command/index.ts`、`src/server/routes/global.ts`（+30/-13 vs +19/-1）、`src/server/routes/instance/httpapi/api.ts`、`httpapi/handlers/studio.ts`、`src/server/routes/instance/studio.ts`（+2/-11 vs +4/-0）、`src/session/message-v2.ts`（+93/-18 vs +76/-17）、`test/schedule/schedule.test.ts`（+83/-2 vs +34/-0）、`test/server/httpapi-bridge.test.ts`（+230/-3 vs +2/-1）、`packages/sdk/js/src/v2/gen/sdk.gen.ts`（+281/-3 vs +573/-0）。

### 3.3 零风险：两侧 blob 完全一致（26 个文件，已同步）

`components/schedule-icons.tsx`、`components/skills-content.tsx`、`components/titlebar-simple.tsx`、`constants/agent.ts`、`context/global-sync/bootstrap.ts`、`context/global-sync/queue.ts`、`context/global-sync/session-meta.{ts,test.ts}`、`hooks/use-schedule-sessions.ts`、`pages/insight/sidebar.tsx`、`pages/make/components/addon-menu/{styles.css,types.ts}`、`pages/make/components/mention-popover/styles.css`、`pages/make/sidebar.tsx`、`pages/make/utils/artifact-file-api.{ts,test.ts}`、`pages/make/utils/artifact-refresh.{ts,test.ts}`、`utils/child-session-restore.{ts,test.ts}`、`utils/inflight-cache.ts`、`src/schedule/projectors.ts`、`src/server/routes/instance/httpapi/groups/schedule.ts`、`httpapi/handlers/schedule.ts`、`test/server/artifact-shared.test.ts`、`test/server/session-messages.test.ts`。

其中 12 个是 merge-base 之后 dev 新增、HEAD 侧以**相同内容**落地的文件（`schedule-icons.tsx`、`session-meta.*`、`use-schedule-sessions.ts`、`artifact-file-api.test.ts`、`artifact-refresh.*`、`child-session-restore.*`、`inflight-cache.ts`、`artifact-shared.test.ts`）——与 HEAD 上的移植提交 `23f2ff8d8 port(app)`、`a2f614ae7 port(make)`、`3fe9b16d4 feat(schedule): 移植 dev 日程后端/UI` 一致。

---

## 4. 必须移植的安全 / 数据正确性修复

> 「落在已改写文件上」= 该提交触及 3.1/3.2 中的重叠分叉文件，**必须按能力合并，不能整文件覆盖**。

| # | 修复 | 提交 | 关键文件 | 是否落在 DSH 已改写文件 | 依据 |
| --- | --- | --- | --- | --- | --- |
| 1 | **Memory 跨作用域迁移冲突保护、元数据敏感信息防护、clear 锁竞争与会话缓存竞态** | `4b871db34` | `src/memory/{persist,store}.ts`、`src/server/routes/instance/memory.ts`、`httpapi/{handlers,groups}/instance.ts`、`httpapi/errors.ts`、`test/memory/{concurrent-writer,lock-holder}.ts` | **否**（仅 `sdk.gen/types.gen` 与 `httpapi-bridge.test.ts` 重叠） | 上述 memory 文件不在 HEAD 改动集合中；且 HEAD 的 `src/runtime/memory.ts`、`src/runtime/context.ts`、`src/project/bootstrap.ts`、`src/session/prompt.ts` 仍 `import @/memory/{store,persist,extract}` 与 `memory/worker` → **in-tree 记忆在 DSH 路径下仍在使用** |
| 2 | **Memory 迁移可恢复事务、clear 保留墓碑并异步化、锁初始化协议** | `87c1c0486` | `src/memory/{persist,store}.ts`、`routes/instance/memory.ts`、`components/{dialog-memory,memory-dialog-store,settings-tabs,sidebar-shell-nav}.tsx` | **否** | 同上；`dialog-memory.tsx` / `memory-dialog-store.ts` / `settings-tabs.ts` 在 HEAD 上不存在（dev 新增，120 个之一） |
| 3 | **Memory 迁移恢复防复活、文件系统异常语义、journal 路径安全、项目切换数据隔离**（含路径安全） | `3f64efc74` | `src/memory/persist.ts`、`routes/instance/memory.ts`、`httpapi/handlers/instance.ts` | **否** | 同上 |
| 4 | **切换记忆开关不再中断进行中的会话** | `05fac2bae` | `src/config/config.ts`（**重叠分叉，1 冲突块**）、`src/memory/config-reload.ts`（dev 新增，HEAD 无）、`src/server/routes/global.ts`（**重叠分叉**）、`httpapi/handlers/global.ts` | **部分落在已改写文件** | `config.ts` 与 `routes/global.ts` 两侧都改；`config-reload.ts` 需随提交一并引入 |
| 5 | **会话查询目录复合索引 + 心跳 SSE id + Logger 滚动降级** | `7961337d2` | `migration/20261215071249_session_project_directory_updated_idx/**`（dev 新增）、`src/session/session.sql.ts`、`src/server/event-replay.ts`、`packages/core/src/util/log.ts` | **否**（`session.sql.ts`、`util/log.ts` HEAD 未改） | 迁移与索引在 HEAD 上完全不存在；注意 DSH 另有 `src/runtime/read-model.sql.ts` / `session-map.sql.ts` 一套表，索引收益需按实际查询路径复核 |
| 6 | **兼容历史负数 Token 修复消息读取 400** | `a64bea085` | `src/session/message-v2.ts`（**重叠分叉，0 冲突块**）、`test/server/session-messages.test.ts`（两侧已一致） | **是（落在已改写文件）** | `message-v2.ts` dev +93/-18 vs HEAD +76/-17；测试文件两侧 blob 已相同，说明测试已移植而实现未移植 |
| 7 | **PR#1261 评审阻塞项：EventReplay / Logger / SSE 正确性** | `ec01b29ad` | 22 个文件，其中 8 个重叠：`global-sdk.tsx`、`global-sync.tsx`、`global-sync/bootstrap.ts`、`pages/make/index.tsx`、`utils/child-session-restore.*`、`utils/perf-log.ts`、`src/server/routes/global.ts` | **部分落在已改写文件** | `bootstrap.ts` 与 `child-session-restore.*` 两侧已一致；`global-sdk.tsx`(3 块)、`global-sync.tsx`(2 块)、`make/index.tsx`(1 块)、`perf-log.ts`(2 块)、`routes/global.ts` 需合并。**EventReplay 部分见第 5 节** |
| 8 | **PR#1261 评审遗留 + 分层性能日志** | `767ff376c` | 22 个文件，11 个重叠 | **是** | 触及 `httpapi/handlers/session.ts`(4 块)、`httpapi/server.ts`、`httpapi/index.ts`、`message-v2.ts`、`sync.tsx`、`global-sdk.tsx` |
| 9 | **用户侧卡顿任务书 P0：Prompt 打点 / SSE / 日志 / 实例抖动 / 子会话竞态** | `7905656fc` | 31 个文件，10 个重叠 | **是** | 同上，另含 `src/util/{perf,event-loop,debug-abort}.ts`（HEAD 均不存在）、`src/cli/cmd/serve.ts`、`src/mcp/index.ts`、`src/skill/index.ts`、`src/tool/registry.ts` |
| 10 | **PR#1264 评审阻塞项与调度边界** | `5caec588c`（配合 `2e3fbae81`） | `context/global-sync.tsx`（**2 块**）、`context/sync.tsx`（**1 块**）、`context/global-sync/queue.{ts,test.ts}`（已一致）、`src/file/index.ts`、`src/project/{bootstrap,instance-store}.ts` | **部分落在已改写文件** | `queue.ts` / `queue.test.ts` / `bootstrap.ts` 两侧 blob 已一致（已移植）；`global-sync.tsx` / `sync.tsx` 需合并；`file/index.ts`、`project/*` HEAD 未改 |
| 11 | **定时任务：模型必选、默认模型解析失败不留空会话 / 立即运行防重复** | `4aa243cae`、`966329e0e` | `src/schedule/worker.ts`（**2 块**）、`src/project/bootstrap.ts`、`components/schedule-content.tsx`（**2 块**）、`components/schedule-create-dialog.tsx`（**10 块**） | **是** | 落在 DSH 已移植的 schedule 实现上 |
| 12 | **Session fork（`forked_from` 列 + 分支对话）** | `b3b432b7c` | `migration/20261216085006_session_forked_from/**`（dev 新增）、`src/session/{session,session.sql}.ts`、`routes/instance/session.ts`（**1 块，HEAD +475/-74**）、`httpapi/handlers/session.ts`（**4 块**） | **是（不能整文件覆盖）** | HEAD 已有 DSH 侧 fork：`src/runtime/session-view.ts::forkRuntimeSession`、`src/runtime/adapter.ts::fork`、`src/runtime/capability.ts` 中 `"session.fork": "native"`、`src/runtime/control.ts::/session/fork` → 语义需对齐而非照搬 |
| 13 | **附件/资产：排除目录可配置、递归深度/数量上限 `truncated`、文件列表竞态与去重** | `2fa74a239`、`b74f5c456`、`ac06734bf`、`80e36d090`、`1e08b8edb`、`f30d5696e` | `artifact-shared.ts`（1 块）、`artifact.ts`（3 块）、`httpapi/handlers/artifact.ts`（2 块）、`config.ts`（1 块）、`pages/make/utils/artifact-*`（已一致） | **部分** | `artifact-file-api.*` / `artifact-refresh.*` / `artifact-shared.test.ts` 两侧已一致；后端 3 个文件需合并 |
| 14 | **子代理派发权限（critic_batch）** | `9bdf8388f`、`0cb3ad3e7`、`53c9a1407` | `src/agent/agent.ts`、`src/agent/prompt/{critic_batch,octo_code,octo_design}.txt` | **否（0 重叠）** | 但 DSH 子代理派发路径为 `src/runtime/agent-bridge.ts` / `tool-bridge.ts` / `profile.ts`（`tool-subagent`）→ 需确认是否仍经过 `agent/agent.ts` 权限表 |
| 15 | **桌面打包：preload `mcpConfigWrite` 按需兜底 / global-sync 不再新增 solid-js import** | `fc06919e0`、`75e0522c2` | `packages/desktop/src/preload/{index,types}.ts`、`context/global-sync.tsx`（**2 块**） | **部分** | preload 两侧均未改；但 HEAD 已改 `packages/desktop/scripts/{stage-runtime-resources,verify-packaged-runtime,verify-runtime-resources}.ts`、`electron-builder.config.ts`、`src/main/runtime-env.ts` → 合并后必须回归打包 |

---

## 5. DSH 分支可能已覆盖或已不需要的能力

| 能力 | 判断 | 依据（可复现） |
| --- | --- | --- |
| **EventReplay（`src/server/event-replay.ts`）及其「离线缺口」修复** | **已不需要（按 DSH 现状）** | 该文件在 HEAD 上**不存在**：`git cat-file -e HEAD:packages/opencode/src/server/event-replay.ts` 失败。历史：`3fe9b16d4` 移植时引入（+155），`3a860f0c1`（第九轮评审）删除（-155）。`docs/goal/deepseek-harness-migration/RISK_REGISTER.md` R-71：「`event-replay` 在 2026-12-16 第九轮评审中确认是**只写不读的死代码**，已删除」；`FINAL_ACCEPTANCE.md` 同样记录。dev 侧 `a4e2048b3` / `ec01b29ad` / `7961337d2` / `7905656fc` 对 EventReplay 的修复因此无落点。**但**「离线缺口」的语义需对照 DSH 侧 `src/runtime/adapter.ts::replay(sessionId, fromSeq, limit)` 与 `src/runtime/event-bridge.ts`（durable `stream` 记录作为 catch-up deltas）重新确认 |
| **dev 的 in-tree 性能打点层（`src/util/perf.ts`、`src/util/event-loop.ts`）** | **未引入，需决策** | 两个文件在 HEAD 上不存在且无历史（`git log --diff-filter=AMD HEAD -- …` 为空）。但 dev 侧 `httpapi/handlers/session.ts`、`config/config.ts` 的改动**直接 import** `@/util/perf`；HEAD 侧对应能力是 `packages/app/octoapp/utils/perf-log.ts`（前端）+ `packages/opencode/script/{measure-runtime,soak-acceptance.mjs,benchmark-*}.ts`（后端） |
| **Schedule 后端与 UI** | **大部分已覆盖** | HEAD 提交 `3fe9b16d4 feat(schedule): 移植 dev 日程后端/UI`；`schedule/projectors.ts`、`httpapi/{groups,handlers}/schedule.ts`、`use-schedule-sessions.ts`、`schedule-icons.tsx` 等两侧 blob 已一致。剩余分叉集中在 `schedule-create-dialog.tsx`(10 块)、`schedule-content.tsx`(2 块)、`schedule.ts`(2 块)、`worker.ts`(2 块) |
| **Make 对话 UI / 文件列表 / 子会话恢复** | **大部分已覆盖** | HEAD 提交 `a2f614ae7 port(make): 移植 dev P1 对话 UI 修复`；`artifact-file-api.*`、`artifact-refresh.*`、`child-session-restore.*`、`addon-menu/{styles.css,types.ts}`、`mention-popover/styles.css`、`design-files` 部分两侧已一致 |
| **App 事件 / 同步层 P0 修复** | **大部分已覆盖** | HEAD 提交 `23f2ff8d8 port(app): 移植 dev P0 事件/同步修复`；`global-sync/{bootstrap,queue,session-meta}.*`、`inflight-cache.ts`、`long-task.ts`（除 2 块）、`child-session-restore.*` 两侧已一致 |
| **in-tree opencode 运行时的修复（`session/prompt.ts`、`llm.ts`、`processor.ts`、`project/instance-store.ts`、`file/*`、`mcp`、`skill`、`tool/registry`）** | **不能整体视为已不需要** | DSH 保留了 in-tree 路径：`ROLLBACK.md` / `RELEASE_CHECKLIST.md` 记录 `OPENCODE_RUNTIME=in-tree` 回滚模式在打包 `.app` 上实测可用；`ARCHITECTURE.md` §4 记录「Studio 仍走 in-tree（用户决定）」；`src/runtime/memory.ts` / `agent-bridge.ts` / `tool-bridge.ts` 仍 import `@/session/llm`、`@/agent/agent`、`@/memory/*`。这些文件 HEAD 未改 → dev 修复可干净合并且仍有效 |
| **model-status 采集点（`session/llm.ts`、`session/processor.ts`）** | **原样移植会漏采 DSH 流量** | dev 侧采集写在 `src/session/llm.ts`（`ModelStatus.track.begin/sent/firstToken/end/attemptFailed`）与 `src/session/processor.ts`（`track.end` / `track.retrying`）。DSH 侧模型调用走 `src/runtime/model-bridge.ts`（AI SDK `streamText` + `Provider`）与 `src/runtime/model-stream.ts`，**不经过 `session/llm.ts`** → 采集点需重新落位 |
| **Memory 后端（`src/memory/*`）** | **仍需要** | 见第 4 节 #1–#3：DSH 运行时仍直接依赖 in-tree memory 模块 |
| **welink / 云推送 / Design 分享 / auto-archive** | **DSH 分支无对应能力，纯新增** | 相关文件均为 dev 新增且 HEAD 不存在（`utils/personal-assistant.ts`、`pages/make/{personal-assistant-runner,utils/{auto-archive,question-bridge,reply-text,share-utils}}`、`components/settings-cloud-sync.tsx`、`result-viewer/dialog-share-artifact.tsx`）；唯一重叠为 `pages/make/index.tsx`(1 块) 与 `packages/desktop/src/{main/ipc,preload/*}`（HEAD 未改） |

---

## 6. 建议处理顺序（建议，非事实）

1. **先合「干净且必须」的正确性修复**（第 4 节 #1–#3、#5）：memory 事务/锁/路径安全 + 会话查询索引。它们不落在重叠文件上，可整提交移植，收益最高、风险最低。
2. **再处理 3.3 已一致文件的确认**：确认 26 个 blob 一致文件无需动作（避免重复劳动），并据此确认 `port(app)` / `port(make)` / `移植 schedule` 三个提交已覆盖的 dev 提交范围。
3. **按能力合并「落在已改写文件上」的必须项**（#4、#6、#10、#11、#13）：`config.ts`、`routes/global.ts`、`message-v2.ts`、`global-sync.tsx`、`sync.tsx`、`schedule/*`、`artifact*`。逐条按能力合并，**禁止整文件覆盖**。
4. **决策 dev 性能打点层（`src/util/perf.ts`、`event-loop.ts`）**：先决定是否引入该模块，再合并 `httpapi/handlers/session.ts`(4 块) 与 `config.ts`——否则 dev 侧改动会因缺失依赖而无法编译。
5. **单独评审 Session fork（#12）**：对照 `runtime/session-view.ts::forkRuntimeSession` / `capability.ts` 的 `"session.fork": "native"`，决定 `forked_from` 列与 migration 是否仍需要；`routes/instance/session.ts`（HEAD +475/-74）与 `handlers/session.ts` 必须按 DSH 语义合并。
6. **处理 model-status（14 个提交、34 个新增代码文件：`src/model-status` 12 个模块 + 3 个路由 + `config/model-status.ts` + 12 个测试 + 前端 6 个；另有 15 篇 `docs/goal/model-status-awareness/` 文档）**：先确定采集点从 `session/llm.ts` 迁移到 `runtime/model-bridge.ts` 的方案，再决定是否整体引入；`config.ts` 的 `model_status` schema、`flag.ts`（HEAD +38 vs dev +5）、`httpapi/{api,server,index}.ts` 路由注册需与 DSH 的 RuntimeApi 并存（RELEASE_CHECKLIST 已记录同类历史冲突）。
7. **最后合并 SDK 生成物与打包链路**：`types.gen.ts`(7 块) / `sdk.gen.ts` 应在服务端 API 定稿后按 AGENTS.md 重新生成（`./packages/sdk/js/script/build.ts`），不手解；随后回归 `packages/desktop` 打包（`stage-runtime-resources` / `verify-packaged-runtime`）。
8. **全程保留 in-tree 回滚路径**：合并后需复跑 `OPENCODE_RUNTIME=in-tree` 回滚模式与 Studio in-tree 路径，确认第 5 节中「不能整体视为已不需要」的 in-tree 修复未被 DSH 改动破坏。

---

## 附：本文件的边界

- 未执行任何合并、冲突解决、提交、删除；仅创建本文件。
- 冲突块统计来自 `git merge-tree <merge-base> HEAD origin/dev`（旧式三参数形式，只读，不写工作区与 index）。
- 「已同步 / 已一致」判断基于 blob SHA 相同，不等于语义等价的完整证明；仍建议对 3.3 列表做一次抽样 diff 复核。

---

## 7. M10-I-1 重算（2026-12-18，事实）

**复现方式**：`docs/goal/deepseek-harness-migration/scripts/dev-sync-recompute.sh`（只读；fetch 后重算并把一行追加到 `dev-sync-history.tsv`）。

| 指标 | 旧口径（§0–§6，陈旧引用） | **当前口径（2026-12-18 fetch）** |
| --- | --- | --- |
| 本分支 HEAD | `cfc4031de` | **`02bd77c9c`**（M9 第十四轮） |
| `origin/dev` | `e0b2600b4` | **`a21551ee00d6ae2aa6e43f13475f5aeac0e58e86`** |
| merge-base | `aab55d6d8` | `aab55d6d8`（未变） |
| 落后（dev 独有提交） | 132 | **195** |
| 领先（本分支独有提交） | 179 | **283** |
| dev 侧改动文件（`HEAD...origin/dev`） | 309 | **399** |
| ├ `packages/app/octoapp` | — | **183** |
| └ `packages/opencode/src` | — | **98** |
| 两侧重叠文件（相对 merge-base 都改过） | 67 | **79** |

**自旧基准以来的新增 dev 提交**：`e0b2600b4..a21551ee0` = **63 个**（44 个单亲 + 19 个 merge）；按前缀粗分：`fix` 21 / `feat` 17 / `style` 3 / `perf` 2 / `Revert` 1。

**新增提交的主要能力域**（来自提交标题，事实）：`model-status`（模型闲忙状态感知，10+ 提交，含速度采样/在途无响应/指示灯）、`memory`（记忆弹窗交互、提示组件、重复标题校验）、`schedule`（「在对话中创建」路由修复）、`studio`（涂鸦编辑、主体识别、画布样式/撤销）、`insight`（按需加载 mention 文件）、`provider`（服务端落盘最近使用模型）、`permission`（中断的 ask 补发事件、未知 requestID 返回 404）、`perf(desktop)`（markdown 解析卸主进程、持久化写去抖、异步化 stat/list）、Design 资产库与 Session 切换性能、关闭分享入口。

**与 M10 的关系（判断）**：
1. `model-status` 与 `memory` 两条线在 dev 仍在收敛（工作区存在已修改的《模型闲忙状态感知系统——质量收敛与最终合入长程任务书》），按任务书 §12 M10-I-5 的口径**按任务书集成而非简单搬运**。
2. `packages/app/octoapp/context/sync.tsx` 与 `global-sync/queue.ts` 同时在重叠文件列表中，且属 PR #1264 冲突文件（M10-I-4）；本轮 M10-0-6 会修改 `sync.tsx`，集成时需一并处理。
3. `permission` 的「未知 requestID 返回 404」与本分支 `approval`/`question` 桥的 requestID 处理存在语义交集，集成时需复核。

**未执行（明确标注）**：本节**未**重做能力域逐提交分类表（§2/§3 的旧表仍基于 `e0b2600b4`）、**未**重做 `merge-tree` 冲突预演、**未**解决任何冲突、未合并。`UI_PARITY.md`（M10-I-2）与 R-88 五个取舍点（M10-I-3）**未执行**。

### 7.1 后续重算（2026-12-18 16:24 / 16:42，事实）

dev 在本轮期间继续前进（`a21551ee0` → `4d1b78a07`，新增 14 个提交），本分支也从 `02bd77c9c` 前进到 `3c0271eca`（M10-0 八条）。
按纪律「每次 fetch 后重算」，用同一脚本重算（记录见 `dev-sync-history.tsv` 第 2、3 行）：

| 指标 | 14:45（§7） | **16:24 / 16:42（最新）** |
| --- | --- | --- |
| 本分支 HEAD | `02bd77c9c` | **`3c0271eca`** |
| `origin/dev` | `a21551ee0` | **`4d1b78a07dbd5fc49582b20ecdb2efa65be15257`** |
| 落后 / 领先 | 195 / 283 | **209 / 284** |
| 差异文件 | 399（UI 183 / src 98） | **409（UI 183 / opencode src 102）** |
| 重叠文件 | 79 | **82** |

> 16:42 那次运行 `git fetch origin dev` **失败**（网络），沿用 16:24 已 fetch 的 `origin/dev` 引用；16:24 那次为成功 fetch。
> §7 的 195/399/98/79 自此**失效**，以本节为准。模块级差异与 6 条新核验的编译/语义冲突见 `UI_PARITY.md`（M10-I-2）。
