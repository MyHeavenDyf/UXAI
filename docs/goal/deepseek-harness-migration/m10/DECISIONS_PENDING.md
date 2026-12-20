# M10 待裁决决策点汇总（更新至 2026-12-18 第六十九批；最新实现类提交 `6ae3ae161`，其后为 docs/ci 提交）

> 目的：把六批以来累积的决策点集中到一处，**按阻塞程度排序**，便于一次性答复。
> 纪律：未获答复前按任务书 §16「建议」执行并记录；**新决策点不静默改口径**（见各批报告）。
> 每条给出：选项、建议、**阻塞了什么**、证据位置。

## M11 启动（2026-12-19，第一百四十批）：安全裁决包按任务书 §10 建议执行

> 来源：`docs/goal/OctoAgent_DSH_M11合入收口与多Agent工作台任务书_20261219.md` §2 M11-0-1 / §10.2。
> 本轮用户未逐条答复；按任务书 §10 纪律「未答复前按建议执行并记录」，以下 7 条**按建议口径执行**并在此登记，
> 不静默改口径。实施状态逐条更新。

| 编号 | 决定（按建议） | 实施状态 | 证据 / 受影响文件 |
| --- | --- | --- | --- |
| **D-SEC-6-5**（R-166） | ①+② 组合：只有主进程原生对话框可持久登记根；渲染进程传入的 `baseDir` 只校验（必须是主进程对话框根 / 当前工作区根 / 本次会话授权根），**不写** `authorized-list-roots.json` | **已实施（M11-0-2，第一百四十批）** | `packages/desktop/src/main/ipc.ts` 的 `assertWorkspaceRoot`；8 个处理器改用；harness R1/R2；R-166 状态更新 |
| **R-164** | 限制 `local:` 协议在**已授权工作区根**内（词法根 + realpath 根，拦符号链接逃逸）；预览所需历史产物/临时目录纳入允许根 | 决定已记录，实现待 M11-0-3 | `packages/desktop/src/main/windows.ts`、`preview-sandbox.ts` |
| **D-SEC-5-1** | ②：终端输出中的本地路径走 `open-path` 白名单（不恢复 `file:` 任意打开） | 决定已记录，实现待 M11-0-4/0-13 相关项 | `open-link` / `open-path` 现有守卫 |
| **D-SEC-6-6** | ①：`list-directory` 纳入 `currentWorkspaceRoots()` 口径，与文件 IPC 一致 | 决定已记录，实现待 M11-0-4 | `packages/desktop/src/main/ipc.ts`、`list-directory.ts` |
| **D-SEC-1-1** | 上传端点纳入 `OCTO_AUTH_INJECT_URLS`（或服务端加 CORS）；埋点临时纳入 + 长期服务端 CORS | 决定已记录，实现待 M11-0-4 | 非鉴权域 CORS 清单 |
| **D-SEC-4-1** | ①：7 处无 sandbox iframe 一并改严格沙箱 | 决定已记录，实现待 M11-0-4 | 7 个 iframe 文件（见任务书 §2 M11-0-4） |
| **D-SEC-4-2** | `OWN_AI_SANDBOX` 严格化**在 GUI 回归 F 通过后**执行 | 决定已记录，暂缓实施（按建议顺序） | `preview-sandbox.ts` |

> 说明：M11-0-1 要求「7 条均有明确结论或按建议执行记录」；本表即该记录。R-166 已实现并由测试验证（见 `m11/README.md`），
> 其余 6 条的决定口径冻结，实施前不再重开。R-164 的修复必须按本决定「限制在已授权工作区根」实施，不采用「先严格沙箱」分支。

## M11 新登记决策点（待裁决，按 M11 任务书 §10.2 补齐）

> 以下条目此前只存在于 M11 任务书或 M10-C-4 计划中，未进本文件；按 M11-0-16 要求补登。
> 未答复前按建议执行并记录（任务书 §10 纪律）；涉及不可逆/安全/授权事项仍停下。

| 编号 | 问题 | 建议 | 阻塞 |
| --- | --- | --- | --- |
| **D-C4-1** | 我方更细的步骤状态（失败/阻塞/取消/检查点/里程碑）如何与 DSH 4 档（pending/in_progress/completed/deleted）共存 | 全部落 overlay；DSH 状态只表达 4 档 | C-4 S2 |
| **D-C4-2** | `octo_plan_*` 9 个工具：薄包装还是下线 | 薄包装（保留审批/证据/签收语义），逐步下线 | C-4 S2 |
| **D-C4-3** | 计划（plan）与 Team 的关系 | 一个 Team 承载当前会话的全部任务（D11 一致） | C-4 S2 |
| **D-C4-4** | `apply_patch` 是否恢复 | 暂不恢复（保持 `tool-fs.applyPatch=false`） | C-4 S2 |
| **D-C4-5** | dispatch→`ctx.jobs` 的迁移语义：`ctx.jobs` 是进程内作业注册表，而 dispatch 需要跨重启的幂等/消息收据恢复 | **已按建议实施（第二百二十五～二百二十六批）**：混合路径默认开启（`OCTO_DISPATCH_JOBS=0` 可关闭）；runtime 0.3/0.2.2 全量各 739/9/0；默认开启 `m8-dispatch-crash` 7/0；若后续 DSH 作业生命周期持久化，再评估全量替换 | C-4 S2 / G2 |
| **D-C4-6** | DSH 任务板模式是否默认切换为 `write` | **已切换（第二百三十三批）**：DSH 默认 `write`，in-tree 强制 `off`，`OCTO_RUNTIME_TASK_BOARD=off` 保留 legacy 回退；B06 legacy mapping 显式 pin off，M2 6c 改为 board-aware `interruptBoardPlan`；runtime 0.3/0.2.2 全量各 740/9/0；server DSH 312/1/10（同基线）；task-plan/task-registry 写路径与 S3 仍待收敛 | C-4 S2 / G2 |
| **D-C4-7** | M11-B-3 要求 3 的「task-plan/task-registry 只读索引/cache」与 D-C4-1 的 overlay 保留如何同时满足 | **已按建议执行（第二百六十批）**：接受当前带 `withBoardWrite` 守卫的 overlay/cache 口径——DSH 任务板是 task/step 状态的唯一权威，产品 `task-plan`/`task-registry` 行仅作为 overlay/cache 由 board adapter 写入，直接产品状态写被拒绝；双写/CAS/冷会话/真实 DSH 集成通过。字面 no-step-row/物理 overlay 表拆分后置为 G2 后优化，不作为 G2 阻塞（要求 5 明确保留 overlay/read-model）。S3：无其他死编排，保留表按 overlay/read-model 记录，无需表迁移。 | 无（S2/S3 按此口径收口；用户可覆盖） |
| **D-A4-1** | 个人助手/`get-mac-address` 的隐私处置 | 保持个人助手默认关闭；`get-mac-address` 仅在个人助手启用时可达；dev 引入的 perf 遥测按 D-I4-1 生产默认关；既有 app tracker 非本次 dev 引入、不在 A-4 范围；后续启用个人助手需单独隐私评审 | M11-A-4 |
| **D-I4-3** | 其余冲突处置顺序 | 按 M11-A-3 顺序执行 | dev 集成 |
| **D05** | `needs-operator` 是否后端持久化 | 产品决定；若持久化需 API/存储/跨会话。**M11-0-13 按「保留纯前端」执行并记录**：刷新即丢；跨会话聚合归 M10-H-2（未做） | AT-17 / AT-11 |
| **R-94 处置** | 修复压缩策略重测 vs 显式接受 DOWNGRADE | 建议修复并重测 | 发布 |
| **发布范围** | 合入 dev / tag / 发布 / 签名 / Windows | 需用户显式授权 | G4 |
| **正式集成** | 是否授权把 dev 合入本分支/合入 dev | 需用户显式授权（试合并 ≠ 正式集成） | G1 |
| **D-R165-1** | DSH Studio 画布会话的 board 持久化：`studio_board*` 表外键指向 in-tree `SessionTable`，DSH 会话没有该行 | **不执行（用户指示 2026-12-20）**：不需要 shadow Session / FK 改造 / DSH board 支持；不再阻塞，也不计入剩余工作 | R-165 剩余项 |
| **D-I18N-1** | 16 个非中英 locale 的 `task.*` / `schedule.*` 翻译策略（M11-0-7） | 执行口径：语言加载器以 `en` 为基础字典，缺失 key 回落英文（不是中文）；M11 不逐 locale 补 16 份翻译。与 M10 D-15「② 回落中文」不同，已显式登记 | 无（已记录执行口径） |

> 既有 M11-A-2 条目 D-I4-2 / D-I4-4 / D-I5-1 / D-I5-2 / D-TM-1 连带、D13 / R-119、D14、D4/D5/D7/D8/D9/D10/D11、
> D14/D15/D16/D-DRIFT-1/D-C3-1/2/D-C6-1 已在下方 C 节与 D1–D11 执行记录中登记，不重复。

## M11-B-1 裁决记录（2026-12-19，按任务书 §10 建议执行）

用户未逐条答复；按「未答复前按建议执行并记录」纪律冻结以下口径，S2 按此实施：

| 编号 | 裁决（按建议） | 说明 |
| --- | --- | --- |
| **D-C4-1** | 我方更细步骤状态（失败/阻塞/取消/检查点/里程碑）**全部落产品 overlay** | DSH 任务板状态只表达 4 档（pending/in_progress/completed/deleted）；不扩 DSH 语义 |
| **D-C4-2** | `octo_plan_*` 9 个工具**改为薄包装**（保留审批/证据/签收语义），逐步下线 | 不一次下线；模型侧保留产品语义 |
| **D-C4-3** | **一个 Team 承载当前会话的全部任务** | 与 D11 一致（goal 每 session 单例；多任务由任务板承载） |
| **D-C4-4** | **暂不恢复 `apply_patch`** | 保持 `tool-fs.applyPatch=false`；待写面口径评审 |

## M11-A-2 集成决策包记录（2026-12-19，按任务书 §3 建议执行）

用户已答「D-TM-1/2/3=拉取 dev 新代码」；以下按任务书 §3 建议冻结实现口径（未答复项按建议执行并记录），
具体冲突处置在 M11-A-3 执行：

| 编号 | 执行口径 |
| --- | --- |
| **D-TM-1** | 先做语义评审；若采纳 dev 的全局 SSE 回放/订阅时序，需恢复 `event-replay.ts` / `memory/config-reload.ts` / `GLOBAL_REPLAY_SCOPE`，并同步修正 D-I4-4、回归 `m10-sse` / `Last-Event-ID`；未完成前不正式集成 |
| **D-TM-2** | **取并集**：保留本分支 `Last-Event-ID` / `x-opencode-workspace` / `x-opencode-idempotency-key` / `Link` / `X-Next-Cursor` / `X-Opencode-Invalid-Messages`，加 dev `x-octo-trace-id`；不可单侧覆盖 |
| **D-TM-3** | `forkRuntimeSession` 补 `title` 参数 + `setProjectionTitle`，否则「分支·标题」失效 |
| **D-TM-4** | 以本分支为准：`model:null` 清除（已确认） |
| **D-I4-1** | ③：取 dev API 形状 + 保留生产默认关（已确认） |
| **D-I4-2** | ①：取 dev 性能写法 + 保留本分支 `metaError` / `sessionLoadError` / `error()` / `reconnect-resync` + dev 分页；单一实现，禁止双套 |
| **D-I4-3** | 按 M11-A-3 顺序执行（安全/不可回退 → SSE/CORS → 前端核心 → 定时任务 → Design/Insight → 服务端其它 → 生成物） |
| **D-I4-4** | 与 D-TM-1 联动：若恢复 `event-replay` 则随之；否则只移植 `reason` + 触发来源语义 |
| **D-I5-1** | 先修 T1/T4（或书面接受）；采集点迁到 DSH `runtime/model-bridge.ts`；`enabled` 默认**关**（隐私/成本） |
| **D-I5-2** | 随 dev 引入 `dialog-memory.tsx` + 手动增改 API；合入后回归 DSH 记忆路径；跨项目跳转按 dev 当前回退状态 |
| **R-88-A…E** | D-TM-4（model:null）、D-I4-1（perf 默认）、递归索引上限/schedule 历史/fork title 按 M10-I-2/I-3 建议并记录 |


## ✅ 2026-12-19 用户裁决（第三批，第一百三十四批）

用户答复：`D12-1=①不挂；D-I4-1=③；D-TM-1/2/3=拉取 dev 新代码；M10-J-3（缺脱敏副本）；GUI 环境=本机环境自测就行`

| 编号 | 裁决 | 落地动作 |
| --- | --- | --- |
| **D12-1** | **① 不挂任何 DSH 终端包** | D12① 只接通自有 `TerminalPanel`（宿主 `/pty` 已是自有实现）；**尤其不挂模型可见的 `dsh-tool-terminal`** |
| **D-I4-1**（R-88-B） | **③** | **取 dev 的 API 形状 + 保留「默认关」产品语义**——适配 `createPerfLogger(client, { directory, identity })` 与 `perfLogStats`/`perfConnectionKey`/`disposePerfLogger`，把 `long-task.ts` 的 `perfLogEnabled()` 改为读 dev 的等价开关；**两侧测试都保住**（真正集成时执行） |
| **D-TM-1 / D-TM-2 / D-TM-3** | **拉取 dev 新代码** | 三个冲突面**采纳 dev 侧实现**：N-1 全局 SSE 回放/订阅时序、N-2 CORS 允许头集合、X-6 `ForkInput.title`。**⚠️ 见下方风险提示** |
| **GUI 环境** | **本机环境自测就行** | 已用 **CDP（`127.0.0.1:9222`）**完成首次 GUI 自测（`m10/M10-GUI_self-test.md`）：AT-13 首次启动**实机达成**；主进程安全改动需**重新打包**后再回归 |
| **M10-J-3** | 仍缺输入 | **脱敏会话副本尚未提供**，该项继续 BLOCKED |

### ⚠️ D-TM-1/2/3「拉取 dev 新代码」的风险提示（不阻塞记录，但需知悉）

- **D-TM-2（N-2 CORS 允许头集合，安全相关）**：dev 侧是 6 个 allow 头（含 `x-octo-trace-id`）+ 2 个 expose；
  **本分支 R-131/R-142 的多头条（`Last-Event-ID` / `x-opencode-workspace` / `x-opencode-idempotency-key`）与
  5 个 expose 头（`Link` / `X-Next-Cursor` / `X-Opencode-Invalid-Messages`）在单侧覆盖后会丢失**
  ⇒ **可能打断 SSE 断点续传、工作区路由与提交幂等**。集成时需逐条核对这 8+5 个头是否被 dev 侧覆盖或需要补回。
- **D-TM-1（N-1 全局 SSE 时序）**：dev 是「先建立实时订阅、再确定回放边界」+ `Last-Event-ID`；
  本分支是 `EventBuffer.Frame` + `eventResponse()` + 心跳合并——**语义不同**，单侧覆盖后需回归
  `m10-sse` / `Last-Event-ID` 相关用例与 R-71 相关行为。
- **D-TM-3（X-6 `ForkInput.title`）**：采纳 dev 后**契约接受 `title`**，但 runtime 路径 `forkRuntimeSession`
  仍不接受该参数 ⇒ **必须同时补 runtime 的 `title` 支持**，否则仍是静默丢弃。

> 真正集成仍需**另行授权**（当前 `M10-I-4=授权试合并`）。

---

## ✅ 2026-12-19 用户裁决（第二批，第一百二十八批）

用户答复：`推送=授权；D-SEC-6-4=①；D-SEC-1=①；D-SEC-3②=②；D-SEC-4=①+②；D-SEC-5=①；D-TM-4=本分支；D12=①`
（**D-TM-1 / D-TM-2 / D-TM-3 留空**）

| 编号 | 裁决 | 落地动作 |
| --- | --- | --- |
| **推送** | **授权** | 推送 `exp/harness-base-switch` 到 `origin`（**`dev` 仍不动**） |
| **D-SEC-6-4** | **①** | 自动登记「当前工作区根」为已授权根 + 相对路径按工作区根解析（消除 110 处调用点的回归面） |
| **D-SEC-1**（R-155/156） | **①** | 恢复 `webSecurity: true`（根因）+ `onHeadersReceived` 收紧到鉴权 URL + 去掉 `webviewTag` |
| **D-SEC-3②**（R-158） | **②** | mock 默认值改为「**仅显式 `true` 才开**」（① 已于第四十五批实施） |
| **D-SEC-4**（R-159） | **① + ②** | 预览 iframe：长期一律严格沙箱（去 `allow-same-origin`、改 `postMessage`）+ 过渡期按来源分级 |
| **D-SEC-5**（R-160/161/162） | **①** | `open-link` 协议白名单、`open-path` 的 `app` 白名单或去掉、`wslPath` 去 shell 插值（**需 Windows+WSL 验证**） |
| **D-TM-4**（R-88-A） | **本分支** | `model: null` 语义**以本分支为准（null 清除）**；仅在真正集成 dev 时生效（当前只授权试合并） |
| **D12** 终端面板 | **① 接通** | 接通终端面板（不删自有产品面） |

**仍未裁决（用户留空，按纪律不擅自执行）**：
- **D-TM-1**（N-1 全局 SSE 回放/订阅时序重构，8 块）——建议「先语义评审，不建议单侧覆盖」；
- **D-TM-2**（N-2 CORS 允许头集合，安全相关）——建议「合并两侧集合并评审」；
- **D-TM-3**（X-6 `ForkInput.title` 合并后仍被 runtime 静默丢弃）——建议「runtime 补 title 支持或明确不支持」。
> 三者都是** dev 集成**决策；**真正集成尚未授权**（`M10-I-4=授权试合并`），故留待集成时裁决。
> 既有 `D-I4-1…4`（perf 遥测默认值 / `sync.tsx` 合并策略 / 其余冲突处置顺序 / `instance-store.ts`）同样未获答复，留待集成时裁决。

---

## ✅ 2026-12-19 用户裁决（第一百一十五批）

用户答复：`D-12=①；D-12-1=①；D-SEC-2=①；D-SEC-6=按设计稿修（6-1=接受；6-2=接受；6-3=保留）；R-153=接受；D17=接受；D-CORS-1=接受；D-AT08-1=①；D6=确认不做；M10-I-4=授权试合并；M10-J-3=授权`

| 编号 | 裁决 | 落地动作 |
| --- | --- | --- |
| **D-12** | **①** 主会话直通 preset（`PresetDefinition{ id, plugins: [] }`）+ 注册完成前不放行首条 prompt | **✅ 已实施并验证（第一百一十八批）**：profile 0.3 分支写入直通 preset 行 + registry patch；**0.3 与 0.2.2 全量均 640/9/0**。**「注册完成前不放行」由构造保证**（声明式行，profile 加载即注册）。**剩余**：AT-24 实机项、`test/server`+`app` 在 0.3 上重跑、M10-B-6 护栏落账 → 然后才算 G3 |
| **D-12-1** | **①** `system-prompt.personaPrefix` patch 为 `''`（保持 0.2.2 行为） | **✅ 已实施（第一百一十八批）**：profile 0.3 分支写入该 patch 行；0.3 全量 640/9/0 |
| **D-SEC-2**（R-157） | **①** `prepareSidecarEnv` 同时设 `OPENCODE_SERVER_USERNAME` / `OPENCODE_SERVER_PASSWORD` | 实施 + 单测；**GUI 全路径冒烟仍 BLOCKED**（本环境无 GUI） |
| **D-SEC-6**（R-163/R-164） | **按设计稿修**；6-1=接受（白名单外一律拒绝）、6-2=接受（`add-skill` 改主进程弹窗选目录）、6-3=保留（显式授权通道） | 第一批 B(`write-file`)+A(9 个)；第二批 C(探测)+D(`add-skill`)；**第三批 E 属 D-SEC-5，未裁决 → 暂不做** |
| **D-AT08-1** | **①** `plans` 上界改为作用于**已加载窗口**（③「丢弃显式回报」已于第二十五批实施） | 实施 + 相邻套件 |
| **R-153** | 接受（`UI_PARITY` 只有静态 + 自动化证据） | 账本标注，不改代码 |
| **D17** | 接受（`test/server` 剩余 5 条 UI fallback 为已知项） | 账本标注 |
| **D-CORS-1** | 接受（预检 `allowHeaders` 缺两头的非可利用项） | 账本标注 |
| **D6** | **确认不做**（会话搜索） | 保持「明确不做」登记 |
| **M10-I-4** | **授权试合并** | 在**临时 worktree** 试合并 `origin/dev`，产出冲突报告；**不提交到 dev、不推送合并结果** |
| **M10-J-3** | **授权** | 需提供**脱敏会话副本**（本仓库当前没有，见 §待补输入） |

**仍未裁决**：D-SEC-1（R-155/156）、D-SEC-3②（mock 默认值）、D-SEC-4（R-159）、D-SEC-5（R-160/161/162）、D12（终端面板）。

### 试合并后新增（第一百一十六批，详见 `m10/M10-I-4_trial-merge.md`）

| 编号 | 问题 | 建议 |
| --- | --- | --- |
> **编号更正（第一百二十七批）**：本小节原用 `D-I4-1…4`，与**既有** dev 集成决策 `D-I4-1…4`
> （`m10/M10-I-4_M10-I-5.md`：perf 遥测默认值 / `sync.tsx` 合并策略 / 其余冲突处置顺序 / `instance-store.ts`）**撞号**，
> 现改名为 **`D-TM-1…4`**（Trial Merge）。**R-88-B（perf 遥测默认值）已由既有 `D-I4-1` 覆盖，本小节不再重复**。

| 编号 | 问题 | 建议 |
| --- | --- | --- |
| **D-TM-1** | **N-1 全局 SSE 回放/订阅时序重构**（8 块）：本分支 `EventBuffer.Frame` + `eventResponse()` + 心跳合并 vs dev `GLOBAL_REPLAY_SCOPE` + `MemoryConfigReload` +「先建立实时订阅再确定回放边界」+ `Last-Event-ID` | 需先做语义评审再定侧（**不建议单侧覆盖**） |
| **D-TM-2** | **N-2 CORS 允许头集合**（**安全相关**）：本分支 R-131/R-142 多头条 vs dev 6 项 + `x-octo-trace-id` | 合并两侧集合并评审（**不可单侧覆盖**） |
| **D-TM-3** | **X-6 / R-88-E**：`ForkInput.title` 已被自动合入契约，但 runtime 路径静默丢弃 | runtime 路径补 `title` 支持，或明确「runtime fork 不支持标题」 |
| **D-TM-4** | **R-88-A**（`model: null` 语义相反，试合并确认为真实冲突）：ours `null` 清除 vs dev `null → undefined`（保留原值） | **以本分支为准（null 清除）** |

> 说明：`M10-I-4` 授权的是**试合并**；真正集成仍需在上述裁决 + 5 个 R-88 取舍点定案后另行授权。

**重跑确认（第一百三十一批，新基线 `origin/dev = 876429e37`）**：**30 文件 / 100 块**（上轮 30 / 97），
**冲突文件集合零变化**，`src/runtime` **仍 0 冲突**；**X-1…X-6 与 N-1…N-10 全部仍成立**。

- **N-9 可从待裁决清单移除**（仅 3 行注释冲突，断言本体两侧一致）；
- **⚠️ R-88-B（既有 `D-I4-1`：perf 遥测默认值）的取舍成本已显著升级**：dev 重写了 `perf-log.ts`（+653 行，**API 形状分叉**：
  theirs `createPerfLogger(client, { directory, identity })` + `perfLogStats/perfConnectionKey/disposePerfLogger`，
  ours `createPerfLogger(client, directory?)` + `perfLogEnabled`），并**新增约 1000 行测试钉住新 API**
  ⇒ 取 ours 会打断 dev 约 1000 行测试；取 theirs 会打断 ours 的 `long-task.ts` 与 `perf-log.m10.test.ts`。
  **建议重新裁决**（原建议①「生产默认关」是在旧基线下给出的）。

### 实施中发现的新决策点（第一百三十批）

| 编号 | 问题 | 建议 |
| --- | --- | --- |
| **D12-1** | D12①「接通终端面板」**不需要**任何 DSH 终端包（宿主 `/pty` + 前端 `TerminalPanel` 都是自有实现）。是否额外挂 DSH 的终端包？其中 **`dsh-tool-terminal` 是模型可见的终端工具**（0.3 另有 `node-pty`） | **① 不挂任何 DSH 终端包**（只用自有 `/pty` + 面板；模型侧不变，已有 `bash`）。② 挂 `dsh-api-terminal-controller` + `dsh-terminal`（与自有 `/pty` 功能重叠，有双实现风险）。③ 全部挂载（含 `dsh-tool-terminal`）——**模型获得持久终端工具**，与 M10-B-6 关掉 `tool-cordis` 的口径相反，**不建议** |

> 现状复核见 `m10/M10-D12_plan.md`：**`TerminalPanel` 已完整实现但没有被任何文件引用**（这正是 D12① 要接的）；
> D12① 的实施需等 M10-C-1 的 app 改动落地后进行（避免冲突）。

### 实施中发现的新决策点（第一百一十七批）

| 编号 | 问题 | 建议 |
| --- | --- | --- |
| **D-SEC-6-4** | D-SEC-6① 落地后，`readFileBuffer`（**57 处调用**）/ `writeFileBuffer`（**53 处**）指向**未登记为授权工作区根的项目目录**时会被拒；且这些处理器现在**要求绝对路径**（相对路径按主进程 cwd 解析会被拒）。已授权工作区根登记表 `authorized-list-roots.json` **目前只由主进程原生对话框写入**，用户没经对话框选过的项目目录不在其中 | **① 自动登记「当前工作区根」，并把相对路径按工作区根解析**（保持产品行为；6-1 的意图是拦「渲染进程可控的**任意**路径」，不是拦用户当前打开的项目）。② 维持现状（需用户先经对话框授权目录）。③ 只自动登记工作区根、不改相对路径 |

> **D-SEC-2① 已实施**（env 注入 + 单测），但**端到端 401/200 未验证**、**GUI 全路径冒烟 BLOCKED**（本环境无 GUI）。
> **D-SEC-6 第一/二批已实施**（desktop 271 pass / 0 fail）；**E 组未做**（D-SEC-5 未裁决）。

---

## ⚡ 现在只差这两个答复（其余 11 条可随后逐条回）

| 编号 | 一句话 | 建议 | 若照建议执行会发生什么 |
| --- | --- | --- | --- |
| **D-12** | DSH 0.3 会在**每个会话**挂 agent preset：主会话的 system prompt 与工具面会被改写，且首条 prompt 可能因 preset 未注册/无 default 而失败（`agent-preset/no-default` / `not-found`） | **①** 主会话直通 preset（`PresetDefinition{ id, plugins: [] }`）+ 注册完成前不放行首条 prompt | 立即按 `M10-B-3_spike-runbook.md` 跑 spike（AT-24），再执行 `M10-B-2_plan.md` 的 14 项改造 → G3 → M10-C-1/C-4 → M10-E…H |
| **D-12-1** | 0.3 的 sdk-app 会给主会话加 `system-prompt.personaPrefix`（*"You are a coding agent powered by the {{model}} model."*，order 0，每次组装都读） | **①** patch 为 `''`（保持 0.2.2 行为） | profile 多一行 patch；否则直通 preset 下主会话 prompt 会多出这句前缀（另需注意 `personaSuffix` 与 `toolOrder`） |

**回复示例**：`D-12=①；D-12-1=①`

**这两个答复为何足够启动**：升级改造面已由 0.3 源码/机器可读 API 目录**静态证实**（`M10-B-2_plan.md` §6–§12：API 形状、profile 行冲突、护栏、N1–N5、选项①机制）；
剩余 4 项**必须实机**（空 plugins 的 mount、注册竞态、升级前会话 `preset=null` 的恢复、`startupWaitMs` 时延），已全部写进 spike 手册的验证清单。

---

## 0. 任务书 §16 决策点 D1–D11 的执行记录（**本轮补登**）

> 纪律：「D4–D11 未获答复前，按任务书 §16 的『建议』执行并记录」。此前只记录了本轮新增的决策点，
> **D4–D11 的「按建议执行」没有落账**（2026-12-18 自查发现）——本节补齐。

| 编号 | 决策 | 任务书建议 | 本轮实际执行 | 状态 | 证据 |
| --- | --- | --- | --- | --- | --- |
| **D1** | 是否升级到 DSH `0.3.0-rc.2` | — | 升级（必做） | **已确认（用户）** | 任务书 §16；`m10/M10-B-1.md`、`M10-B-2_plan.md` |
| **D2** | 工作台建在 DSH 原生还是自有 task-plan | — | 原生 | **已确认（用户）** | `m10/M10-E-H_plan.md` 单一事实源表 |
| **D3** | 合入判断与工作台验收是否分离 | — | 分离（G1 只看可靠性/安全/主线回归） | **已确认（用户）** | `m10/DOD_STATUS.md` |
| D4 | dev 集成节奏 | **立即并行**（M10-I），固定双方 SHA + 每周同步 + 每次 fetch 后重算 | 已执行：M10-I-1（脚本 `dev-sync-recompute.sh` + `dev-sync-history.tsv`）、I-2（`UI_PARITY.md`）、I-3（R-88 五点建议）；I-4/I-5 出预案未集成 | **按建议执行，待答复** | `m10/M10-I-1.md`、`M10-I-2_M10-I-3.md`、`M10-I-4_M10-I-5.md` |
| D5 | 性能与长历史 | R-94 立项研究；R-92/R-93 维持不优化但按 M10-J-2 口径复测 | 已执行：M10-J-2 分项复测完成（启动不随历史变重；冷首轮 50k ≈7.9s）；**8h soak 进行中**；R-94 表述建议修订（R-141） | **按建议执行，待答复** | `m10/M10-J-2.md`、`TEST_MATRIX.md` §33/§36 |
| D6 | DSH GUI 独有能力补齐范围 | 优先：会话搜索、终端、统计/日志、交付卡；暂缓：语音、LiveShare、插件市场、连接器 | **部分偏离建议**：① 会话搜索**明确不做**（base `openAt: never` 关闭内容搜索 + 跨会话检索权限口径未定，与「优先」建议不一致，**需用户确认**）；② 终端**待裁决 D12**（实测接通可能不依赖 G3）；③ 统计/日志/交付卡**推迟到 G3 之后**（M10-C-1）；④ 暂缓项未做 | **偏离建议，待答复** | `m10/M10-C-3_C-6.md`、`M10-C-1.md`、`M10-D-6_D-8_D-10.md` |
| D7 | 历史会话迁移是否产品化 | 产品化（CLI 或设置页），否则删死代码 | 已执行：**CLI**（`bun run migrate:sessions`，含 `--remigrate`）；未做设置页；账本「只有测试调用」表述待授权更新 | **按建议执行，待答复** | `m10/M10-0-7.md`、`M10-migrate-restart.md`、`M10-migrate-remigrate.md` |
| D8 | 分享能力（当前 501） | 暂不补，UI 隐藏并保留导出；LiveShare 列入 D6 候选 | 已执行：M10-C-2 隐藏 share/unshare、sharePreview 改「解释限制」并保留导出链接 | **按建议执行，待答复** | `m10/M10-C-2.md` |
| D9 | 升级与合入评估的先后 | 先在 0.2.2 上完成 M10-0/M10-A 并达到可合入状态，升级作为后续批次 | 已执行：M10-0（8 条）与 M10-A（10 条）完成并通过全量回归；升级待 **D-12** 裁决 | **按建议执行，待答复** | `m10/README.md`、`TEST_MATRIX.md` §30–§35 |
| D10 | 原生缺口处置原则 | 能用原生扩展解决的不自建；确需自建只做薄适配层并声明单一事实源，禁止双写 | 已执行：M10-C-5（单侧判定、无双写）、`M10-E-H_plan.md`（10 项单一事实源声明 + 6 条双写守卫） | **按建议执行，待答复** | `m10/M10-C-5.md`、`M10-E-H_plan.md` |
| D11 | 原生 goal「每 session 单例」与产品「多任务」语义冲突 | 多任务由任务板（`team/task`）承载，goal 只承载「当前长程目标」；并行多目标按 session 拆分 | 已在 `M10-E-H_plan.md` 采纳；**产品映射（一个会话多任务如何映射）待确认** | **按建议执行，待答复** | `m10/M10-E-H_plan.md` §1/§3 |

**需用户注意的偏离**：**D6** 的「优先会话搜索」被本轮结论「明确不做」取代（安全/权限口径未定 + base 关闭内容搜索），
若用户坚持补齐，需要先决定跨会话内容检索的权限范围与索引落盘，并改 `profile.ts`（与 M10-B-2 的 profile 改动同批）。

---

## A. 阻塞级（不答复则后续阶段无法启动）

| 编号 | 决策 | 选项 | 建议 | 阻塞 | 证据 |
| --- | --- | --- | --- | --- | --- |
| **D-12** | DSH 0.3 在**每个会话创建/恢复时挂载 agent preset**，OctoAgent 主会话会被 `octo-agent-persona`（`complete:true`，整段替换 system prompt）与 `octo-agent-tools`（工具掩码）改写；且 preset 异步注册 → **首条 prompt 可能 `agent-preset/not-found`** | ① 主会话直通 preset（无 persona/无 tools）+ 注册完成前不放行首条 prompt；② 不挂 registry（放弃 `agent_preset` 委派，与 D2 冲突）；③ 接受默认 preset 作用于主会话 | **①** | **M10-B-2…B-6（升级）、G3、M10-C-1、M10-C-4、M10-E…H** | `m10/M10-B-1.md` §4 N1；`m10/M10-B_decisions.md`；**实施计划草案 `m10/M10-B-2_plan.md`（14 个调用点已盘到 file:line）** |；**第六十批源码核实**（`m10/M10-B-2_plan.md` §8）：N1 机制成立且更具体——`agentPresets.mount(ctx, id?)`**每个 Agent 必挂 preset**（不传 id 用 default）、`resolve` 无 default 时抛 `agent-preset/no-default`、`select` 在会话 preset 固定后抛 `agent-preset/locked`、`register` 异步且失败可见于 roster；⇒ 选项①需：**default 必须在任何会话创建前就绪** + 注册一个**子插件列表为空**的直通 preset；**新增子决策 D-12-1**：sdk-app 的 `system-prompt.personaPrefix`（order 0，全局前缀）会进主会话 prompt——patch 为空 / 改成产品前缀 / 接受默认句，并注意 `personaSuffix` 与 `toolOrder`（含 `'<unlisted-tools>'`）；**第六十四批**（`m10/M10-B-2_plan.md` §11）：选项①机制已全部静态证实——`PresetDefinition{id, plugins:[]}` 空数组类型合法；registry `config.default` **字段名未变**（0.2.2 必填 → 0.3 可选，我们始终配置）；未配置 default 时抛 `agent-preset/no-default`；`recordComposition` 在会话日志未记录时**自动补记 `agent-preset/selected`**（计划 #13 成立）；registry 另注册 `selectable` 投影（`unrecorded|recorded|started`）→ 剩余全是运行时行为（空 plugins 的 mount、注册竞态、首条 prompt 时序） |

## B. 影响 G1（底座合入评估）

| 编号 | 决策 | 选项 | 建议 | 影响 | 证据 |
| --- | --- | --- | --- | --- | --- |
| D17 | `test/server` 余 **5 条 UI fallback** 失败：fork 已把 Cloudflare 代理注释掉改 503（baseline/HEAD/dev 三方一致），测试仍断言旧代理 | ① 更新测试为 503 语义（不降断言）；② 恢复代理 | **①**（产品口径确认后） | G1 的「主线回归」清洁度 | `m10/M10-J-4.md` |
| D-CORS-1 | legacy Hono 栈的实例静态白名单**不参与预检**（根 `CorsMiddleware` 短路并回显任意头），与 Effect 栈的 deny-by-default 不一致 | ① 让根中间件尊重实例白名单；② 统一两栈预检实现 | **②** | 跨源浏览器客户端的 CORS 语义一致性 | `m10/M10-CORS.md` | —— **第二十六批已修掉可利用部分**（origin 白名单统一为 `isAllowedCorsOrigin`）；预检 allowHeaders 口径仍待裁决
| R-153 | `UI_PARITY.md` **实机验收环境 BLOCKED**（无 GUI / 无浏览器自动化） | ① 提供具备 GUI 的环境或人工走查；② 接受「静态 + 自动化」证据 | 需用户决定是否接受 ② | G1 的「`UI_PARITY.md` 无 P0 回归」 | `UI_PARITY.md` 末节 |

## C. 影响后续阶段（不阻塞当前批次）

| 编号 | 决策 | 选项 | 建议 | 阻塞 | 证据 |
| --- | --- | --- | --- | --- | --- |
| D-C1-1 | M10-C-1（挂 `session-stats` / `turn-outline` / `log-export` / `workspace-changes`）是否推迟到 G3 之后 | ① 推迟；② 现在做（与升级 profile 改动撞同一批行） | **①** | `session.summarize` / `session.diff` 仍为 unsupported / overlay-empty | `m10/M10-C-1.md` |
| D-C3-1 | MCP OAuth 是否接线（产品侧已有 route + CLI `mcp auth`，app 无 UI） | ① 接线（含 app UI）；② 不接线 | 待裁决 | 能力可达性 | `m10/M10-C-3_C-6.md` |
| D-C3-2 | cwd 切换是否接线（DSH `set()` 不校验工作区边界、不改权限预设） | ① 接线并补边界校验；② 不接线 | **②**（安全口径） | 委派子会话的工作区语义 | 同上 |
| D-C3-3 | 会话搜索是否接线（base `openAt: never` 关闭内容搜索 + 权限口径未定） | ① 接线；② 明确不做 | **②** | — | 同上 |
| D-C6-1 | `/capabilities` 的 `exposed`（产品已开放）维度：宿主声明哪些能力算已开放 | 需产品口径 | 先声明再消费 | app 若改读能力端点（R-144） | 同上 |
| D-AT08-1 | `plans` 1000 上界与 AT-08 冲突（>10000 或游标不前进时「继续加载」永远到不了第 1001 条且 UI 无提示） | ① 上界改为作用于**已加载窗口**；② 与分页上限对齐（10000）；③ 丢弃时显式回报截断 | **① 或 ③**（**③ 已于第二十五批实施**：丢弃显式回报；①/② 仍待裁决） | AT-08 完全达成 | `m10/M10-AT-05_AT-08.md` |
| D-AT05-1 | `events.ts` 对缺失 `revision`/`index` 兜底 `0`，可能致**误去重丢帧** | ① 透传 `undefined`（缺失即不去重）；② 保持 | **①** | 重复 chunk 去重的安全性 | 同上 |
| D-DRIFT-1 | preset 漂移观测的 app 入口 | ① settings 新增「运行时诊断」节；② 不做 | **①**（只读诊断，对应 R-44） | 漂移可见性 | `m10/M10-C-3-drift.md` |
| D-R137-1 | 重迁 `--force` 有损（回滚删除迁移后在 DSH 跑过的轮次）/ 备份保留策略 / 运行中应用互斥 / 设置页入口 | 逐项 | 保留备份 + 强制「应用关闭后运行」提示 | 旧迁移会话的修复体验 | `m10/M10-migrate-remigrate.md` |
| D12 | 终端面板是否提前接通（实测显示 in-tree `/pty` 已挂载、前端就位，**可能不依赖 G3**） | ① 接通；② 继续按闸门推迟；③ 删除死代码 | **①**（不删自有产品面） | 终端可用性 | `m10/M10-D-6_D-8_D-10.md` | —— **第三十五批只读 spike 已澄清技术半**：`m10/M10-D-8_spike.md`：DSH 0.2.2 与 0.3.0-rc.2 **都**带 `dsh-terminal` / `dsh-terminal-panel` / `dsh-api-terminal-controller` / `dsh-client-ui-sidebar-terminal` / `dsh-tool-terminal`（0.3 另有 `node-pty`），宿主侧已有 `src/pty/*` + `PtyRoutes`（ticket + origin 校验）→ **不依赖 G3**；**但安全前置未满足**（服务端默认不鉴权、ticket 签发端点同样无鉴权、R-155/R-156 开放）→ 建议在鉴权默认值与 D-SEC-1 有结论前不开放 |
| D13 | `read-model.ts:417 listProjections` 是否删除（唯一调用方是测试断言） | ① 保留待 M10-C-3 接线；② 测试内改查表后删除 | **①** | 死代码清理彻底性 | 同上；**M11-0-12 按建议保留**（C-3 会话搜索按 D6 不做） |
| D14 | 定时会话识别去标题前缀（需改 `src/schedule/worker.ts`，且会改变既有断言） | ① 事件载荷补 sessionID；② 保持前缀 | **①**（后续） | 侧栏分区准确性 | 同上；**M11-0-12 已按①实施**：worker 会话创建后立即写 session_id + `schedule.run.session` 事件；前端去掉标题前缀兜底；旧测试已按新口径更新 |
| D15 | 15 个非中英 locale 的 `task.*` 翻译 | ① 补翻译；② 明确「非中英回落中文」 | **②**（先明确口径） | i18n 完整性 | `m10/M10-D-1_D-2_D-4.md` |
| D16 | 任务文案两份真相（`context/agent-task.ts` 硬编码 vs 组件 key 映射）是否统一 | ① 统一到 i18n；② 保持 | **①** | 维护成本 | 同上 |
| D-I4-1 | `perf-log.ts` / `util/perf.ts` 遥测默认值（dev 改为生产默认开） | ① 生产默认关（保留本分支 opt-in）；② 采纳 dev | **①** | dev 集成 | `m10/M10-I-4_M10-I-5.md` |
| D-I4-2 | `sync.tsx` 合并策略（dev 内联乐观更新 vs 本分支纯函数 + M10-0-6） | ① 以 dev 性能写法为准 + 保留 `metaError`/`sessionLoadError`；② 保留本分支 | **①**（单一实现，禁止两套并存） | dev 集成 | 同上 |
| D-I4-4 | `instance-store.ts` 的 dev 改动依赖本分支已删除的 `event-replay`（R-71）与不存在的 `util/perf` | ① 只移植 `reason` + 触发来源语义；② 恢复 `event-replay` | **①** | dev 集成 | 同上 |
| D-I5-1 | 是否引入 model-status（62 个 dev 独有文件，默认 `enabled:true`、**每 60s 外发探测**） | ① 引入并把采集点迁到 DSH `runtime/model-bridge.ts`；② 不引入 | **先裁决再动**（隐私/成本） | 模型状态能力 | 同上 |
| D-I5-2 | `dialog-memory.tsx` 是否移植 | ① 核对 API 语义后移植；② 不移植 | **① 的前置是语义核对** | Memory 弹窗 | 同上 |
| D-20 / D-21 / D-22 / D-23 | 动作函数返回契约 `{ok, plan, reason?}`（已改）/ `plans` 1000 上界（已加）/ `ok:false` 只提示不 replay（已采用）/ 事件流提示落点 toast（已采用） | 已实现，待确认 | — | 需确认无外部消费方 | `m10/M10-D-3_D-5_D-7.md`、`M10-D-9.md` |

## D. 最小答复集（**第四十六批更新**，共 13 条；若只想回几条）

**A 组｜阻塞后续阶段（必答）**

1. **D-12**（DSH 0.3 每会话挂 agent preset 的处置）——不答复则 M10-B-2…B-6、G3、M10-C-1/C-4、M10-E…H 全部停摆。建议 **①**（主会话直通 preset + 注册完成前不放行首条 prompt）。

**B 组｜决定 G1 能否收口**

2. **R-153**——是否接受「静态 + 自动化」的 `UI_PARITY` 证据（本环境无 GUI / 无浏览器自动化）。
3. **D17**——`test/server` 余 5 条 UI fallback：fork 已改 503、测试仍断言旧代理；决定 server 能否全绿。
4. **D-CORS-1**——根 `CorsMiddleware` 预检回显 `Access-Control-Request-Headers` 是否统一为显式 `allowHeaders`
   （origin 已白名单且未开 credentials → **非可利用**，仅为口径）。
5. **D-AT08-1**——`plans` 上界：①作用于已加载窗口 / ②与分页上限对齐（10000）；**③「丢弃显式回报」已实施**（R-151 部分缓解）。

**C 组｜桌面端安全与开关（建议与一次 GUI 回归一起处理）**

6. **D-SEC-1**（R-155 / R-156）——会话级 `ACAO: *` + token 注入 + `webSecurity: false` + `webviewTag: true`。建议 **① + ②**。
7. **D-SEC-2**（R-157）——per-launch 随机密码未接到鉴权（桌面端本地服务实际不鉴权）。建议 **①**
   （证据已补齐：渲染进程认证链路完整，见 `m10/M10-SEC-2_auth-paths.md`）。
8. **D-SEC-3**（R-158）——mock API 开关读错来源 → 正式包可能返回假数据。建议 **① + ②**
   （同类排查：20 个注入键中仅此一处不一致）。
9. **D-SEC-4**（R-159）——原型预览 iframe 沙箱同时开 `allow-same-origin` + `allow-scripts` → 预览内容可取本地服务凭据 → shell。建议 **①（长期）+ ②（过渡）**，且 **D-SEC-2 先落地**。
10. **D-SEC-5**（R-160 / R-161）——`wslPath` shell 插值（Windows+WSL 注入）、`open-link` 无协议校验、`open-path` 的 `app` 可执行任意程序。建议 **①**。
11. **D-SEC-6**（R-163）——`download-resource` / `copy-file-to` 两个 IPC 处理器缺路径与 URL 校验 → 任意文件读/写 + SSRF（兄弟处理器已有校验约定，属漏加）。建议 **①**。

**D 组｜产品口径**

12. **D6 偏离**——会话搜索「明确不做」vs 任务书建议「优先」。
13. **D12**（终端面板）——技术半已澄清（**不依赖 G3**），但**安全前置未满足**（R-157 + D-SEC-1 未决）。

**答复格式建议**：直接回「编号=选项」即可，例如

```
D-12=①；R-153=接受；D17=…；D-CORS-1=…；D-AT08-1=①；D-SEC-1=①+②；D-SEC-2=①；D-SEC-3=①+②；D6=接受；D12=暂缓
```

未答复的条目继续按「建议」执行并登记（**本轮已全部登记，未静默改口径**）。

## 附. 第七批状态（历史记录）

- **M10-J-2 的 8 小时 soak 已启动**（`measure-runtime.ts --soak-minutes 480` + `soak-monitor.sh sample`，产物 `/tmp/soak-m10-r7*`）；
  期间**不跑其他重负载**（避免污染内存曲线）。2 分钟冒烟已验证驱动可用（2211 turn / 0 失败 / 14 重启 / 峰值 RSS 574 MB）。
- 上述决策点**均未实现**，仅登记。

## E. 安全架构（**本轮新增，需裁决**）

| 编号 | 决策 | 选项 | 建议 | 影响 | 证据 |
| --- | --- | --- | --- | --- | --- |
| **D-SEC-1** | 桌面主窗口安全（R-155 会话级 `ACAO: *` + **R-156 `webSecurity: false` / `webviewTag: true`**）：`windows.ts:235-243` 的 `onHeadersReceived` **无 URL 过滤**，对所有响应回 `Access-Control-Allow-Origin: *`；`onBeforeSendHeaders` 对匹配 URL 的 xhr/other/webSocket 注入 `uiplustoken` + `Cookie`；`local:` 协议响应也带 `ACAO: *`。窗口内任何内容因此可读任意跨域响应、已认证响应与本地文件 | **① 恢复 `webSecurity: true`（R-156，根因）+ 把 `onHeadersReceived` 收紧为在 `webRequestAuthUrlPatterns` 范围内回显必要 origin、`local:` 响应改白名单**；② 保留 `webSecurity: false` 但把 token 注入限定为 `main_frame`/同源，并把 `webviewTag` 关掉（止血）；③ 维持现状，书面确认「该窗口不渲染不可信内容」并把 R-155/R-156 记为已知风险 | **①**（根因）+ ②（过渡止血）——但**需产品确认窗口内容模型与跨域取数清单**，且需 GUI 环境回归 | 桌面端跨域取数（insight 等）可能受影响；未裁决前 R-155 保持开放 | `m10/M10-CORS.md` 补做三；`RISK_REGISTER` R-155 |
| **D-SEC-2** | 桌面端 per-launch 随机密码未接到鉴权（R-157）：`sidecar.ts:116-122` 只设 `OCTO_SERVER_PASSWORD`（无消费方）、`Server.listen` 的 `ListenOptions` 无 `password`、`AuthMiddleware` 只读 `OPENCODE_SERVER_PASSWORD` → 桌面端本地服务实际不鉴权 | ① 本轮补上 env 映射（`prepareSidecarEnv` 同时设 `OPENCODE_SERVER_USERNAME` / `OPENCODE_SERVER_PASSWORD`）并在**有 GUI 的环境**回归；② 先补渲染进程全路径带 Basic 的证据（SSE `/event`、SDK、insight、任务中心）再改；③ 维持现状并登记为已知风险 | **①**（最小改动、收益最大）——但**必须先有 GUI 回归环境**，否则可能把应用取数全部打成 401 | 桌面端所有本地服务调用（含 PTY ticket → shell）；未裁决前 R-157 保持开放、终端面板（D12）不应开放 | `m10/M10-D-8_spike.md` §6；`RISK_REGISTER` R-157；**第三十七批补充证据 `m10/M10-SEC-2_auth-paths.md`**：渲染进程认证链路**已完整**（`renderer/index.tsx:317-330` 连接带 password → `utils/server.ts:27-32,46-51` SDK 自动加 Basic → `agent-task-client.ts:30-34` 同；主进程健康检查与 FastuiExport/SkillRefresh 已带凭据；app 内未见绕过 SDK 的裸 fetch）→ **第五十二批把第 1、2 项也核实完**：SSE 携带 client headers ✅；主进程 `skill-refresh.ts:33-35` / `fastui-export.ts:71-73` / 健康检查 / fetch 代理均带 Basic ✅、`fastui-prepare` / `fastui-devserver` 不访问 sidecar ✅ → **选项①可行性已充分确认**；**第五十三批又排除一项**（`download-resource` 唯一调用方是「另存为」：`destPath` 来自原生保存对话框、`url` 为远端资源；`result-materialize` 未在 preload 暴露）→ **残留 1 项待 GUI 冒烟**（内嵌/第三方页面直接取数，开启鉴权是收敛） |
| **D-SEC-3** | 桌面端 mock API 开关读错来源（R-158）：构建期注入 `import.meta.env.MOCK_API`、代码却读运行时 `process.env.MOCK_API`；`.env.beta` 的 `MOCK_API=false` 失效 → 打包后 `/pipeline/rest.root/workflow/*` 返回 mock 假数据 | ① 改读 `import.meta.env.MOCK_API`（与注释/构建配置一致，使 `.env.beta` 生效）；② 再把默认值改为「仅显式 `true` 才开」（prod 无 `.env.prod` → 未设置时仍会开启）；③ 维持现状并登记为已知问题 | **① 已于第四十五批实施**（构建期开关生效 + 运行期可覆盖，3 条单测先红后绿，desktop 246 pass / 0 fail）；**② 仍待裁决**（默认值改为「仅显式 true 才开」属行为变更，需确认没有内部用户依赖默认开启）；两者均需 GUI 回归 | 正式包域/产品/版本列表可能展示假数据；R-158 现为「部分已修」 | `m10/M10-SEC-3_mock-gate.md`（§6 实施记录）；`RISK_REGISTER` R-158 |
| **D-SEC-4** | 原型预览 iframe 沙箱同时开 `allow-same-origin` + `allow-scripts`（R-159）：预览内容与渲染进程同源且可执行脚本，可读 `parent.api.awaitInitialization()` 的 `{url, username, password}` → 本地服务（R-157 不鉴权）→ PTY ticket → shell | ① 预览 iframe 一律 `allow-scripts`（去掉 `allow-same-origin`），跨文档通信改 `postMessage`；② 按来源分级（自家 AI 未分享保留宽松；分享/导入/外链用严格沙箱）；③ 维持现状并书面确认内容可信 | **①（长期）+ ②（过渡）**；且 **D-SEC-2 应先落地** | 预览功能可能受影响（依赖同源访问的预览需改造）；未裁决前 R-159 保持开放 | `m10/M10-SEC-4_preview-sandbox.md`；`RISK_REGISTER` R-159 |
| **D-SEC-5** | 主进程 IPC 的外部程序与 shell 调用缺输入校验（R-160 / R-161）：`wslPath` 的 `sh -lc` 插值未转义（Windows+WSL 命令注入）；`open-link` 未校验协议、`open-path` 的 `app` 参数可执行任意程序 | ① 本轮修：`open-link` 加协议白名单（http/https，必要时 mailto）、`open-path` 的 `app` 改白名单或去掉、`wslPath` 去掉 shell 插值；② 先确认合法用法（是否需要 file://、自定义协议、指定应用）再改；③ 维持现状并登记 | **①**（但 `wslPath` 需 Windows+WSL 验证） | 渲染进程可控的外部程序/协议启动；未裁决前 R-160/R-161 保持开放 | `m10/M10-SEC-5_ipc-process-calls.md`；`RISK_REGISTER` R-160 / R-161；**第四十四批补登 R-162**（ZIP 导入 Windows 分支 PowerShell 单引号插值，`ipc.ts:1848-1853`；zip-slip 未实测） |
| **D-SEC-6** | **IPC 文件/网络原语普遍缺校验（R-163，系统性）**：已读确认 **9 个**处理器接受渲染进程任意路径/URL 且无校验（`download-resource` / `copy-file-to` / `write-file-buffer` / `set-uploads-dir` / `save-prototype-image` / `read-file-buffer` / `stat-file` / `delete-file` / `rename-file`），另 `save-upload-image` 的 `sessionId` 未净化；**M9-27 已为 `list-directory` 建立了可复用的边界**（`list-directory.ts` 的 `authorize`：词法根 + realpath 根） | ① 把 `list-directory.ts` 的 `authorize`（已授权工作区根 + 符号链接感知）复用到这 9 个处理器，`sessionId` 走 `sanitizeSessionSegment`，`url` 拒绝 `file:`/非 http(s) 并对回环与内网定策略；② 先梳理各处理器的**直接调用方**再收紧；③ 维持现状并登记 | **①**（边界实现已存在，属漏加）——但「是否允许本机服务 URL」与各处理器的合法落点需产品确认 | 渲染进程可控的任意文件读/写与 SSRF；未裁决前 R-163 保持开放 | `m10/M10-SEC-6_ipc-file-primitives.md`（§7 实施记录、**§8 `local:` 协议按设计全盘读 R-164**）；`RISK_REGISTER` R-163 / R-164；**第五十批补登 R-164**：`local:` 协议（`windows.ts:401-470`）无根目录约束 + `ACAO: *` → 第三条任意读通道；修复属产品口径（是否限制在已授权工作区根、预览能否承受），并入本决策点 |**第四十九批已实施两项无口径的遍历修复**（`save-upload-image` 的 `sessionId` 净化、`get-pattern-index` 的 `theme`/`category` 拒绝），其余仍待裁决 |
