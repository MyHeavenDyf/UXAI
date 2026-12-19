# 最终验收报告（阶段 0–9 + 第六/七/八/九轮评审整改）

> **⚠️ 口径更新（2026-12-18，M10-J-6）**：本文是**阶段 0–9 与第六至九轮评审**的验收记录，日期为 2026-12-15。
> 其中「改动未提交、未推送」（§末）等表述**仅描述当时状态**；此后 M8 / M9 / M10 的批次**已在本地提交**
> （`3c0271eca` M10-0 批、`f64ae0e70` M10-A 批），**仍未推送、未合入 dev、未发布**。
> 当前完成度以 `PROGRESS.md` 第十五轮、`TEST_MATRIX.md` §30–§31 与 `m10/AT_CHECKLIST.md` 为准；
> 本文的「PARTIAL」结论**继续有效**（M10-E…M10-H、M10-J 其余项未完成）。

> **M11 口径（2026-12-19，第一百五十二批）**：M11 进行中，**DoD 未满足、不发布**；当前状态以 `m11/README.md`、`m11/AT_CHECKLIST.md` 与 `RELEASE_CHECKLIST.md` §15 为准。M11-0-14 的最终 SHA 全量复验/重打包/GUI 尚未执行；dev 仅试合并（未授权正式集成）。


- 分支：`exp/harness-base-switch`
- 验收 HEAD：第九轮用户实测修复提交（`git log -1`；第八轮基线 `99afdfdb0` + 任务 UI 计划 `bf40afedc`；运行时代码与 soak 启动点无功能性差异）
- 日期：2026-12-15
- 用户已确认的范围（沿用）：仅 macOS x64；不要求 ARM64 / Windows；不要求正式签名、公证、安装升级回滚；Studio 不迁移 DSH；不要求更大规模真实负载压力；不打 tag / 不合并 `dev`（本分支独立演进）。

## 1. 结论

阶段 0–9 的实现与第六轮评审的 P0/P1 已完成，并通过构建、单元/集成/分块回归、真实 provider 的 Electron UI E2E、随包 DSH/Node 的 unsigned `.app` 启动，以及 **8 小时 soak（77,790 turn / 0 失败 / 518 重启）**。soak 的 R-56 判定为**降级（中）**：宿主侧无持续泄漏，但 DSH 重启峰值随会话累计历史增长（详见 §5）。

**可发布产物**（unsigned）：
- `packages/desktop/dist/mac/Octo Agent Dev.app`（1.6 GB）
- `packages/desktop/dist/octo-desktop-mac-x64.zip`（573 MB）
- `packages/desktop/dist/octo-desktop-mac-x64.dmg`（733 MB，`hdiutil` 生成；挂载验证含 DSH / Node / 8 插件 / 许可文本）
- 内含 DSH 0.2.2-rc.5、Node 24.19.0、8 个 OctoAgent 插件与 `runtime-manifest.json`；用随包 Node 启动随包 DSH 成功（`--version` = 0.2.2-rc.5）。

**风险/限制**：
1. R-53：顶层交互会话的工具集取 profile 默认 preset；**委派 preset 的 persona + 整工具策略已对齐**（D-091）。已按用户要求**显式签收**（D-093）：上游 `dsh-sdk-protocol` 的 client→server 只有 8 个方法，`session/prompt` 参数仅 `{sessionId, contentBlocks}`，无 preset/创建方法；解除条件为 DSH 暴露会话创建时 preset。
2. R-56（**已降级为中**）：8h soak 完成，77,790 turn / 0 失败 / 518 重启。判据①通过（host 整点中位数 363.3→412.1，+13.4%）；判据②不通过（DSH 进程峰值 753.2/中位 577.0=1.31，前 10 次均值 366 MB → 后 10 次 675 MB）。根因：DSH 重启需装载累计会话历史，峰值随历史增长，非宿主泄漏。后续：验证 compaction/checkpoint 使 resume 内存与历史解耦、长会话轮转/归档。详见 §5。
3. R-33 / R-38 / R-48：用户已接受的范围（仅 x64、体积、压缩摘要差异）。

### 1.1 发布判定（2026-12-15，第十轮后）

**GO（内部/试点发布，unsigned macOS x64）**：

- 底座阶段 0–9 完成；DSH 默认 runtime、回滚开关、会话能力矩阵、审批/问题转发、打包与随包资源均通过。
- 本轮用户实测的三类缺陷已修复并有回归：流式不渲染（D-101）、提交后文本消失（D-103）、第二条消息 500（D-102）。
- R-64 已关闭（D-104）：同 Workspace 双 Provider 并发首轮由集成测试证明各自路由正确。
- R-65 已关闭（D-105/106/108/109/111）：Task API/UI、Pending Receipt、12 步 DAG、Host kill、取消中止、双 Workspace、App 重启、文件传输入口回归全部验收通过。
- R-63 已关闭（D-099/D-113）：side-effect 步骤经 tool bridge 强制校验 host 记录的 `runtime_evidence`（plan/step/fence/命令/exitCode），模型不能自签；失败的验证会拒绝完成。
- 任务进度已按 DSH 习惯移到输入框上方（D-112），标题栏恢复文件传输入口；`/goal` 与 Pause/Resume 已实现（D-114）。
- 打包 UI E2E：标准 12/12、逐字流式 12/12、Pending Receipt 14/14、任务进度 dock 14/14、App 重启 12/12；`test/runtime` 181 pass / 14 skip / 1 既有环境失败；app 相关 300 pass。

**NO-GO（面向真实用户广泛生产/自动执行高风险操作）**，剩余缺口：

1. **真实用户 DB 迁移演练未执行（用户阻塞）**：用户暂未提供真实 DB 副本；现有迁移验证仅覆盖合成/夹具数据。正式迁移前需一份真实 DB（只读）演练迁移、回滚与计数对账。
2. **R-56 已降为低并签收**：recovery 25k/50k = resume 735/1,379ms、RSS 375.9/456.8MB，线性有界（50k 包线 resume ≤1.5s、RSS ≤480MB 通过）；无宿主持续泄漏。后续低优先级做 >50k 轮转/归档与 compaction 复测。
3. R-58（DMG 标准命令在本机失败，当前用 `hdiutil`）、R-53（顶层 preset 已签收）按原记录。

> R-65、R-63 已关闭；真实业务任务演练已通过。广泛生产仅剩“真实用户 DB 迁移演练”一项（用户暂无副本）。

## 2. 需求与决策落实

- DSH 为默认 Runtime（D-062），`OPENCODE_RUNTIME=in-tree` 显式回滚，不静默回落（P0-05）。
- 每个 Workspace 独立 DSH 进程（D-069），LRU + busy 保护（D-075）。
- 会话能力：fork/share/export、revert/编辑/删除的读模型覆盖层（D-066/067）、归档/置顶/排序/删除/Todo/Children/Diff 能力矩阵（D-089）、审批转发（D-067）、幂等提交持久化 + 跨进程互斥（D-072/D-078/D-090）、事件分页（D-084）。
- 长程任务：验收证据 + Fence 必填 + fail 状态机（D-074/D-083）、Auto Continue 状态机（D-076）。
- 后台入口：Schedule 走 DSH，headless permission 权威（D-070/D-087）；Agent persona 注入（D-079/D-082）；user-question 接入产品 dock（D-080）；preset 工具策略（D-091）。
- 打包：manifest 驱动资源定位、构建链 stage/verify、afterPack 落盘（D-073/D-081/D-092）。
- 模型路由：runtime 注册全部已配置 provider（D-100），并按 `directory + provider + model` 路由（D-104，关闭 R-64）。

## 3. 验证证据

### 3.1 构建与类型

- 根构建：`bun turbo build --continue` → **9/9 successful**。
- 类型检查：`packages/opencode`、`packages/app`、`packages/desktop` 的 `bun typecheck` 全通过。

### 3.2 测试

- `test/runtime`（含真实 DSH；`OCTO_TOOL_BRIDGE_TEST=1` 才会跑 4 个 tool-bridge 用例）：**172 pass / 8 skip / 0 fail**（655 断言）。
- `test/server`：257 用例 / **12 fail**（与基线 12 一致；偶发 OAuth 超时单跑通过）。
- 分块回归（私有 bun 1.3.13，`~/dsh-spikes/phase9g`）：**43 块 / 3,549 用例 / 132 失败**（`agent` 块 JUnit 复跑修正为 63/2；同 42 块 vs 基线 3,441 / 138 → 3,519 / 132）。
  - 无回归：`runtime` 181/0、`server` 257/12（基线 12）、`schedule` 30/0、`question` 20/0、`root` 21/0；`agent` 单独 JUnit 复跑 63/2 = 基线。
  - 新增 +1 均为并发/时序噪声：`config`、`studio` 单跑 3/3 通过；`session` 的 5 条新增失败在**本分支未改动**的 `test/session/prompt.test.ts`（`git diff origin/dev` 为空），其中 4 条停 soak 后通过，`loop waits while shell runs` 仅在 load≈4 时失败（50ms 时序断言）。
  - 真实修复：`control-plane 16→10`、`format 1→0`、`mcp 8→7`、`tool 3→2`。
  - `snapshot` 块基线与本轮均被 Bun/JUnit 报告器 SIGILL 中断（exit 134，无数据，R-26/R-49）。

### 3.3 Electron UI E2E（随包资源 + 真实 provider）

```
PASS app boots into the main UI
PASS onboarding uses the isolated workspace
PASS renderer exposes the server connection
PASS session created through the product API      (slug: dsh-ses_…)
PASS new-chat entry exists
PASS seeded session is listed and opened
PASS composer exists
PASS prompt accepted by the product API           (204)
PASS assistant answer is committed                ("E2E_OK")
PASS assistant answer appears in the UI
PASS answer is not duplicated
PASS history survives a reload
SUMMARY {"passed":12,"total":12}
```

- 运行：2026-12-15 00:12 CST，`OCTO_E2E_PACKAGED=1` + 真实 provider（`octo-bench` / `volcengine/deepseek-v4.1-flash`），资源取自 `dist/mac/Octo Agent Dev.app/Contents/Resources`（含许可资产），日志 `/tmp/e2e-final3.log`。
- "answer is not duplicated" 的旧断言依赖 `[data-component="user-message"]`，而 renderer 并不存在该属性；用户 prompt 本身含有 `E2E_OK`，旧断言会误报/偶发通过。已改为排除**与提交文本完全相同**的用户叶子节点（`e2e.mjs`）：修正后 assistant 侧仅 1 个叶子（`<p>E2E_OK</p>`，位于 `data-component="markdown"`），12/12 稳定通过。

注：provider/model 配置在隔离的**全局** `opencode.json`（renderer 的模型选择器读全局 provider），会话模型选择预置在 `workspace:model-selection`；应用不设 `OPENCODE_RUNTIME_DSH_BIN`，通过 `OPENCODE_RESOURCES_PATH` 使用随包 DSH/Node。

### 3.3.1 预签收复跑（soak 运行期间，HEAD `40f964347`）

soak 尚未结束，但为提前发现回归，已在与 soak 相同的运行时代码上完成一次完整复跑：

| 项 | 结果 | 证据 |
|---|---|---|
| 根构建 | `bun turbo build --continue` → 成功（9/9） | `/tmp/prefinal-build.log` |
| typecheck | opencode / app / desktop 均通过 | `/tmp/prefinal-tc-*.log` |
| `test/runtime` | **172 pass / 8 skip / 0 fail**（655 断言，137.75s） | `/tmp/prefinal-*.log`（命令见 `TEST_REPORT.md`） |
| 打包 UI E2E | **12/12**（打包资源 + 真实 provider） | `/tmp/prefinal-e2e2.log` |

E2E 的"answer is not duplicated"断言进一步加固：不再依赖不存在的 `data-component="user-message"`，而是轮询 `[data-component="markdown"]` 中答案出现次数（SSE 重渲染期间保持稳定）。soak 完成后的最终复跑见 §3.3.2。

### 3.3.2 soak 完成后的最终 HEAD 复跑（2026-12-15 07:10 CST）

| 项 | 结果 | 证据 |
|---|---|---|
| 根构建 | `bun turbo build --continue` → 成功（9/9） | `/tmp/final-build.log` |
| typecheck | opencode / app / desktop 均通过 | `/tmp/final-tc-*.log` |
| `test/runtime` | **172 pass / 8 skip / 0 fail**（655 断言，142.10s） | 真实 DSH，命令见 `TEST_REPORT.md` |
| 打包 UI E2E | **12/12**（打包资源 + 真实 provider，流式/模型修复后） | `/tmp/e2e-final4.log` |

E2E 的"answer appears in the UI"已改为要求**助手侧**出现（旧断言会被用户 prompt 中的同 token 误满足）；"not duplicated"要求 `data-component="markdown"` 中恰好 1 次，并轮询到稳定。本次 `{"scope":"markdown","count":1}`。

**用户实测缺陷修复（2026-12-15，D-094）**：干净安装只有 provider、没有顶层 `model` 时，`GET /session` 因启动 DSH 失败返回 500，侧栏不可用。已修复为：列表降级返回产品会话（200），首个 prompt 携带 UI 选中的 `model` 启动 runtime；新增 `test/runtime/model-bootstrap.test.ts`（2 pass）；`memory.test.ts` 增加上下文注入过滤（3 pass）。产物已重新打包，并用真实用户配置（无顶层 `model`）实测打包 app：`/session` **200**（返回既有会话）、`/experimental/session` **200**。

### 3.4 可发布产物（unsigned）

- `CSC_IDENTITY_AUTO_DISCOVERY=false bun run package:dev -- --dir` → `dist/mac/Octo Agent Dev.app`
- `Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`（840 MB）
- `Resources/node/bin/node`（234 MB，universal）
- `Resources/runtime-manifest.json`、`Resources/runtime-plugins`（8 个）
- `app.asar` 246 MB（未重复包含 DSH）
- 随包 Node → 随包 DSH：`--version` → `0.2.2-rc.5`
- 打包 `.app` 直接启动（从 DMG 复制后执行，隔离 userData）：窗口渲染主界面（截图 `/tmp/packaged-app-shot.png`），侧车 `dsh runtime { enabled: true }`；仅上报端点未配置的 `record/logger` 请求返回 500（环境性）。
- 随包 runtime 控制面：`node scripts/verify-packaged-runtime.mjs`（packages/desktop）→
  `PACKAGED_RUNTIME {"node":"24.19.0","dsh":"0.2.2-rc.5","usesPackagedNode":true,"healthOk":true,"sessionItems":0,"rejectsMissingToken":true,"licenseAssets":6,"ok":true}`
  （随包 Node + 随包 DSH + 随包 `octo-runtime` 插件；无 token 返回 401；6 项许可资产齐全）

## 4. 能力矩阵（DSH 会话）

| 能力 | 状态 |
|---|---|
| list/get/messages/prompt/prompt_async/abort/fork/rename/create/export/share | native |
| pin/archive/reorder/todo | product overlay（`runtime_session_meta` / Todo 表） |
| delete | overlay-files（cancel + stopRuntime + 删除日志/映射/投影/任务/资产） |
| children | native（投影 parent） |
| diff | overlay-empty（DSH 无文件快照，返回 `[]`） |
| revert/unrevert/deleteMessage/updateMessagePart | read-model overlay |
| unshare/sharePreview/init/summarize/shell/update.permission | 明确 501 |

## 5. 8 小时 soak 与内存

**结果（2026-12-15 07:03 CST / 23:03Z 完成）：**

```
SOAK {"minutes":480,"turns":77790,"failures":0,"restarts":518,"peakRssKb":1448168}
```

- 运行时代码：启动于 `c26fd4ca0`；之后 HEAD 只增加 docs/scripts/packaging，`git diff c26fd4ca0..HEAD -- packages/opencode/src packages/desktop/src packages/octo-*` = **0**。
- **77,790 turn / 0 失败 / 518 次 runtime 重启**（3 个会话轮转，每 150 turn 重启）；日志仅 3.6 KB（ERROR 级，fetch-debug 已抑制）。
- 采样：479 个每分钟 `ps` RSS + 91 个每 5 分钟 `vmmap` physical footprint；汇总 `~/dsh-spikes/soak8h-r3-final.txt`，判定 `node packages/opencode/script/soak-acceptance.mjs --footprint /tmp/soak8h-r3-footprint.tsv`。**2026-12-16 第九轮评审（P1-36）注**：`soak-acceptance.mjs` 已增加 `--log` 必查项（须有 SOAK 汇总、failures=0、turns>0、restarts>0 且无 `MEASURE_FAILED`），上述旧结论仅测了内存采样、不能证明 soak 未崩溃；且 479/91 的采样间隔在 `soak-monitor.sh` 中无法由默认参数复现，发布前须用新脚本重跑并附 log。

**`ps` RSS（仅供参考，非判据）：** DSH 首 356.7 / 末 1,194.7 / 均 810.4 / 峰 1,298.9 MB；host 首 956.1 / 末 942.9 / 均 848.8 / 峰 1,119.2 MB。宿主 RSS 在 80min 时曾从 1.10 GB 回落到 0.55 GB（JSC 收缩），证明 RSS 非单调。

**physical footprint（MB，判据依据）：**

| 整点小时 | host 中位 | DSH 中位 |
|---|---|---|
| 0 | 363.3 | 374.9 |
| 1 | 410.5 | 461.3 |
| 2 | 414.6 | 538.0 |
| 3 | 407.5 | 535.8 |
| 4 | 412.0 | 625.0 |
| 5 | 408.9 | 653.0 |
| 6 | 412.1 | 683.7 |

host 首/末/均/峰：363.4 / 397.9 / 404.0 / 437.1（采样峰 633.1）；DSH：324.8 / 496.0 / 551.2 / 753.2（采样峰 829.1）。

**按 R-56 判据判定：**

**第九轮用户实测缺陷修复（2026-12-15，D-101/D-102）**：

- **流式文本不渲染**：根因是同一 Workspace 存在两个 child store（客户端 `/var/...` 与事件 `/private/var/...`），事件只写进其中一个。`global-sync` 改为按解析后的目录把事件扇出到全部别名 store；`directoryTargets` 单测 3 例（app 侧 57 pass / 0 fail）。打包 UI E2E（慢速 stub）`STREAM_UI` 从 `[]` 变为出现 `E2E_OK`，store 内 `message[ses]` 同时有 user 与 assistant，commit 后 DOM 文本连续 11.5s 保持不消失。
- **第二条消息 500**：composer 每条消息都带 model，重复 `sessionSelectModel` 在过期 catalog 上触发 `session/model-unavailable`。改为仅模型实际变化才 select，并把该错误与 `session/not-found` 一样按可恢复处理（模型切换仍由 `promptRuntimeSession` 的 route 重启完成，D-097）；`needsSessionModelSelect` 单测 3 例。
- **流式文本提交后消失**：DSH 消息 id 是 UUID，不是单调递增；提交后的 assistant 行被 id 排序排到 user 行前面，`assistantMsgs` 向后扫描不到。UI 改为先按 `time.created` 排序再收集本轮 assistant。慢速 stub（`STR → STREAM → STREAMING`，800ms/块）打包 UI E2E：DOM 1.25s 出现 `STR`、2.0s `STREAM`、随后 `STREAMING`，提交后连续 11.5s 文本不变。
- **R-64 关闭**：runtime 按 `directory + provider + model` 路由（D-104）；新增 `provider-routing.integration.test.ts`：同 Workspace 两个 Provider、两个会话并发首轮 → 两个 PID、两个 stub 各自只收到本会话提示词、回答分别来自对应 Provider（1 pass / 14 expect）。
- **R-65 阶段 B 完成（D-105）**：`/agent-tasks` 列表/详情/SSE、continue（幂等）/cancel（真正 abort DSH）/force/approve（人工签收含 approver）；`task-plan` 单测 22 pass，HTTP API 测试 1 pass / 9 expect，OpenAPI parity 通过。
- **R-65 阶段 C–D 完成（D-106）**：Titlebar 统一入口（Agent 任务 / 文件传输双 Tab）、计划详情（进度/步骤/副作用确认/签收/里程碑）、Session 内 Task Plan Card；app 相关测试 293 pass / 0 fail，打包 UI 探针 17/17 PASS（含会话内卡片）。
- **Pending Receipt 完成（D-108）**：`GET /session/:id/receipt` 双后端；DSH 发送改 `prompt_async`（messageID 兼幂等 key）；会话内状态条 submitting/queued/reconciling/unknown/retry/failed；UI E2E 注入失败 → 安全重试 → 只发一次（14/14 PASS）；receipt HTTP 1 pass/12 expect，app 测试 300 pass。
- **阶段 E 进程级（D-109）**：SIGKILL DSH 后恢复（safe requeue / side-effect blocked）、产品取消中止真实 DSH 轮（`turn.ended aborted`、最终标记未到达、会话仍可用）；phase-e 2 pass/12 expect。
- **回合耗时修复（D-110）**：实时提交只投影 assistant 事件导致 created=completed（显示 `0 秒`）；`toWithParts` 引入 `boundary`，用最近用户消息时间作为回合起点，多步用上一事件边界；慢速 stub E2E 的 meta 显示 `3 秒`。
- **阶段 E 剩余（D-111）**：双 Workspace 并发 prompt（1 pass/18 expect）；App 进行中回合被 SIGKILL 后同 userData 重启——消息无重复、receipt `queued` 保留、第二轮正常回答（12/12）；Task Center 文件传输 Tab 回归（19/19）。R-65 关闭。
- **第十轮（D-112/113/114/115）**：任务进度移到输入框上方（dock 探针通过）；D-099 可信 evidenceId 实现（task-plan 3 例 + control-plane 用例）；`/goal` 命令与 Pause/Resume（task-plan 29 pass）；显示去重/验证摘要收敛、Receipt 状态条移到输入框上方、SSE 重连刷新解决重启状态不一致（app 233 pass，dock 14/14）。R-63 关闭。
- **真实业务任务演练（2026-12-15）**：真实 provider（`volcengine/deepseek-v4.1-flash`）+ `/goal` 命令，模型实际调用 `octo_plan_create/claim/complete`：2 步计划（sideEffect echo + verify）创建并执行，side-effect 步骤完成带可信证据 `evd_a44b8f66-…`，最终 `accepted`；drill 10/10 PASS。
- **与 dev 的 P0 对齐（D-116）**：移植 dev 的 SSE 心跳/退避/generation、queue/重连补拉、session-meta、activeDirectory、sync 错误态；保留目录别名 fan-out 与历史错误处理。app 312 pass；标准打包 E2E 12/12。P1 make 页差异（子会话/文件/产物刷新）记 R-70，未移植。
- **dock 即时出现与按钮样式（D-117/D-120）**：改为“无计划且页面可见”每 2s 发现轮询（不再依赖本地 busy）；候选会话含子会话并沿 parentID 匹配；真实 provider `/goal` UI drill 中 **4s** 出现 dock（不切换会话），主按钮 `rgb(10,89,247)` 白字，步骤齐全，drill 12/12；合成 dock E2E 15/15。
- **dev P1 对话 UI 对齐（D-119）**：移植 child-session 去重/恢复、文件列表竞态、artifact 自动刷新、mention 截断、addon/design-files；app 329 pass，标准 E2E 12/12，dock 15/15；R-70 关闭。日程 UI 已移植（R-71 关闭：schedule agent 字段、Schedule.update、schedule.updated、侧栏/标题栏/对话框/历史（event-replay 已按第九轮评审作为死代码删除）；SDK 重新生成；opencode schedule 30 pass，标准 E2E 12/12）。
- 标准打包 UI E2E（真实窗口 + 打包资源）**12/12 PASS**：真实回答渲染、不重复、刷新保留。

- ① host 最后一完整小时中位 / 第一完整小时中位 = 412.1 / 363.3 = **1.134 ≤ 1.2 → 通过**。
- ② DSH 进程峰值：最大 753.2 / 中位 577.0 = **1.305 > 1.25 → 不通过**；前 10 次重启峰值均值 365.9 MB，后 10 次 674.6 MB（**+84%**），随重启序号明显上升。
- ③ `ps` RSS 仅参考。

**判定：R-56 降级为「中」（不关闭）。** 解释与后续：

- 宿主侧**没有持续泄漏**：hour 1 后稳定在 407–415 MB（hour 1 的 363→410 跳变与当时并发的 UI E2E/打包验证窗口吻合）。
- DSH 每次重启的峰值随**会话累计历史**增长：3 个会话各约 2.6 万 turn，重启 resume 时需装载完整事件日志/投影；这是"长会话无界历史"问题，不是跨进程泄漏。
- 后续修复项：① 验证 DSH compaction/checkpoint 是否让 resume 的内存与历史长度解耦；② soak/长会话增加轮转或归档；③ 真实工作负载下复测（本次为 stub provider）。
- 对比旧树：74,049 turn / 0 失败 / 493 重启 / 1.25 GB 峰值；本次 77,790 turn / 0 失败 / 518 重启 / 1.38 GiB（脚本 `peakRssKb`），量级一致，但 DSH 重启峰值随历史增长是新发现。
- **恢复基准（第七轮工作包 A，`script/benchmark-recovery.ts`）**：100 / 1k / 10k / 25k / 50k turns 的单会话 resume = 97 / 122 / 392 / 735 / 1,379 ms，DSH RSS = 226.7 / 258.7 / 325.1 / 375.9 / 456.8 MB；300,003 事件迁移 2.76s。曲线证实增长来自重启装载历史。

## 6. 发布方式（不签名）

```bash
cd packages/desktop
CSC_IDENTITY_AUTO_DISCOVERY=false bun run package:dev -- --dir   # .app
# electron-builder 的 DMG 步骤在本机 macOS 26.6.2 上因 dmgbuild 失败（R-58），
# 用 hdiutil 从 .app 生成：
hdiutil create -volname "Octo Agent Dev" -srcfolder "dist/mac/Octo Agent Dev.app" \
  -ov -format UDZO dist/octo-desktop-mac-x64.dmg
open dist/octo-desktop-mac-x64.dmg
```

正式渠道构建使用 `bun run release:mac-x64`（需签名凭据，本次按用户决定未执行）。

---

## 7. 第十一轮最终验收（2026-12-17）

> 依据 `docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md` §7 的三级 DoD。
> 分支：`exp/harness-base-switch`（本轮实现）+ `exp/harness-integration`（与 origin/dev 的本地集成）。
> **未推送、未合入 dev、未发布。**

### 7.1 L1 代码与回归证据（Agent 可自主达成）

| DoD | 状态 | 证据 |
|---|---|---|
| B01–B18 修复或有可复查反证；blocking 级 P0/P1 清零 | **达成** | 复现测试全部翻转；`TEST_MATRIX.md` §2/§6/§8/§9/§10 |
| 不静默重复副作用、跨会话越权、误停其他会话、丢失历史 | **达成** | B01/B02/B03/B07/B12/B17/B18 + M2 委派验收 |
| 复现测试、类型检查、可运行单测/集成通过 | **达成** | `bun typecheck` 通过；`test/runtime` 真实 DSH 300 pass / 0 fail |
| 主线差异逐项有处理决定与证据 | **达成** | `DEV_SYNC_MATRIX.md`、`TRIAL_MERGE_CONFLICTS.md`、D-115 |
| 账本状态与实际一致 | **达成** | PROGRESS / RISK_REGISTER / TEST_MATRIX / RELEASE_CHECKLIST 同步 |

### 7.2 L2 真实环境验证（受凭据与平台限制）

| DoD | 状态 | 说明 |
|---|---|---|
| Goal 与多 Agent 真实执行、并行、验收、失败修复、三次异常恢复 | **达成** | `m2-delegation.integration.test.ts`（7 例）+ `m3-recovery.integration.test.ts`（三次崩溃） |
| 关键对话信息与 dev 一致；多 Agent/多 Plan UI 数据来自真实执行态 | **达成** | B13 实时/历史一致；B11 面板按真实执行态显示 |
| 主线集成、双后端、旧数据迁移、in-tree 回退 | **达成（集成树）** | 合并提交 `e1b9dbfeb`；`in-tree` 回退由 A/B 脚本验证可用 |
| AT01–AT20 中属 L2 的项目 | **部分** | 真实模型矩阵、长时 soak、Windows 打包未完成 |
| 性能包线 | **部分** | 50k resume 达标；RSS 超基线 21%；本地请求相对值不达标（见 RELEASE_CHECKLIST §12.3） |

### 7.3 L3 合入、灰度与回滚（需用户显式授权）

| DoD | 状态 |
|---|---|
| 推送远程、合入 dev、CI 最终 SHA 与 artifact hash、桌面打包、灰度与回滚手册 | **未执行**（未获授权；本轮仅本地提交与 unsigned `.app` 验证） |

### 7.4 完成判定

- **L1 全部达成**；L2 中环境可得部分完成（真实 DSH、stub provider、macOS arm64 打包），
  其余标 BLOCKED（真实 provider、Windows、长时 soak）。
- 因此当前判定为：**PARTIAL（可合入候选，待用户决策）**——不是 DONE。
- **用户决定（2026-12-17）**：不授权合入 dev（不合入、不推送）；**不灰度放量**；**不做签名公证**；
  两项性能预算（R-92/R-93）**本轮不优化，登记为遗留事项**；后续基线分支为 `exp/harness-base-switch`。
- 仍待用户决策：性能两项代价（§12.3）的接受与否、集成分支与特性分支的关系。
- 合入事实已核实并写入 `MERGE_RECOMMENDATION.md`：候选分支 `exp/harness-integration`，
  `origin/dev` 是其祖先、**合并树无冲突**、相对 dev 224 个提交。

## 8. 第十三轮 M8 增量（2026-12-17）

| 项 | 状态 | 证据 |
|---|---|---|
| M8-0…M8-E（必修项与产品体验） | 已完成 | 任务书 §11；`TEST_MATRIX.md` §28 |
| 兼容矩阵与 501 应答的 `supported` 列表一致 | 已完成 | `test/runtime/capability.test.ts` |
| 范围内打包（macOS arm64 unsigned，DMG 除外） | 已完成 | `RELEASE_CHECKLIST.md` §13 |
| 真实 DSH 回归 + 进程级故障注入 | 已完成 | `test/runtime` 439 pass / 8 skip / 0 fail；7 条故障注入用例 |
| AT 项（AT01–AT20） | 不变 | 真实 provider、8h soak、Windows 仍为 BLOCKED / 未做 |
| 性能包线 | 不变 | R-92 / R-93 仍为遗留（用户决定不优化） |

完成判定仍为 **PARTIAL**：L1 维持达成；M8 的必修项已闭环并有本轮证据，但 R-101…R-105 与范围外事项未解决，且未获合入 / 发布授权（改动未提交、未推送）。
