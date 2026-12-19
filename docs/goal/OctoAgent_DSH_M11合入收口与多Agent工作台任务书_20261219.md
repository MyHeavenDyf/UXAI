# OctoAgent DSH M11 任务书：合入收口、dev 集成与多 Agent 工作台

- 日期：2026-12-19
- 仓库：`MyHeavenDyf/UXAI`　分支：`exp/harness-base-switch`
- 起点 HEAD：`0e1196a99`（2026-12-19 14:01 +0800）。**产品代码最后提交为 `e747a2f3f`（第一百三十七批，M10-C-1）**，其后 4 个提交均为 docs-only。
- 基线截点：本任务书的现状判断以 14:01 HEAD 与 14:07–14:17 只读盘点为基线。**14:24 起工作区出现 C-4 S1 未提交在飞实现**（`packages/octo-runtime/index.js`、`packages/opencode/src/runtime/{control,session-view}.ts`、两条 runtime HTTP 路由、`m10-c4-s1-read-bridge.test.ts` 等，约 +564 行）；本任务书将其视为在飞工作、**不计为已完成**，M11-B-2 先复核/收口/提交该实现。
- 对比基线：`origin/dev` = `876429e37`（2026-12-19 12:43 +0800）；本分支 **ahead 472 / behind 226**；`HEAD...origin/dev` 差异 **416 文件**；两侧重叠 **85 文件**；`packages/opencode/src/runtime` 仍 **0 冲突**。
- 锁定 DSH：`0.3.0-rc.2`（M10-B 已达成 G3）；`0.2.2-rc.5` 仅作回归对照。
- 输入材料：
  1. 2026-12-19 只读盘点四份：当前分支 UI 能力审计、与 `origin/dev` 的 UI 差异审计、后端/运行时/多 Agent 底座与安全审计、DoD/账本/验证与发布审计（结论与证据已并入本任务书及附录）。
  2. M10 任务书与 M10 账本：`docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md`、`docs/goal/deepseek-harness-migration/m10/README.md`、`DOD_STATUS.md`、`REMAINING_WORK.md`、`DECISIONS_PENDING.md`、`AT_CHECKLIST.md`、`M10-C-4_plan.md`、`M10-E-H_plan.md`、`M10-D12_plan.md`、`M10-GUI_self-test.md`、`M10-I-4_trial-merge.md`、`M10-SEC-*.md`。
  3. 分支评审：`docs/review/exp-harness-base-switch_分支评审与下一步计划_20261218.md`。
  4. 仓内账本：`PROGRESS.md` / `TEST_MATRIX.md` / `RISK_REGISTER.md` / `RELEASE_CHECKLIST.md` / `FINAL_ACCEPTANCE.md` / `UI_PARITY.md` / `CAPABILITY_MAP.md`。
- 证据分级：**✅ 本次已核验**（逐条读码/命令复现，行号可复查）｜**◻ 待复现/待实机**（静态判断，需先写复现测试）｜**▲ 未执行或未登记遗留**。
- 结论：**M10 的 0/A/B/C-1/D 主体与桌面安全多批已落地，但 DoD 未达成**：C-4 去重与 M10-E…H 未落地、D12 终端未接、安全残留未清、dev 集成未做、server/打包/GUI 证据过期、账本审计 exit 1。M11 的目标是把分支推进到「**可合入 dev + 可发布 + 多 Agent 工作台可用**」；未满足 DoD 前不得宣称 DONE。

---

## 0. 总体判断

### 0.1 已完成、可作为 M11 基线的部分

1. **DSH 0.3 底座切换（G3）已达成**：0.3.0-rc.2 与 0.2.2-rc.5 的 `test/runtime` 全量均 **643 pass / 9 skip / 0 fail**（652 用例 / 94 文件，exit 0）；AT 清单已在 0.3 上重跑；0.3 `--dir` 打包 `PACKAGED_RUNTIME ok`（7 插件、无 `octo-task-bridge`）。
2. **M10-0 / M10-A 已完成**：删除保护四态、重叠停止令牌、推理档位、`/experimental/runtime` 守卫、提交收据终局、会话加载失败可见、历史迁移 CLI、M9-38 补做；M10-A 的可靠性/安全补强与真实崩溃证据。
3. **M10-C-1 已落地**：四个组合插件挂载、投影/workspace-changes/log-export 控制面与 HTTP 双实现、`session.diff` 改为 `supported`、四个产品入口可达。
4. **M10-D 主体完成**：任务中心 i18n/a11y/窄屏、骨架屏与 loading、子会话恢复失败重试、失败原因透出、步骤虚拟化、plans 上界、SSE 告警与 `Last-Event-ID`、收据卸载清理、perf-log dispose、离线提示、定时任务 hook 单例/去抖/错误信号。
5. **桌面安全多批落地**：D-SEC-1①/3②/4①+②/5①/6-4① 与 R-163 大部分处理器已修；`packages/desktop` 320 pass / 0 fail。
6. **与 dev 的差异已量化**：`UI_PARITY.md` 完成；R-88 五点已有裁决；试合并 30 文件 / 100 块、`src/runtime` 0 冲突（但基线已过期，见 §3.1）。

### 0.2 未完成 / 阻塞（M11 的核心工作）

| 类别 | 现状 |
| --- | --- |
| **安全残留** | R-166（高，实际 **8 个**处理器，含 `download-resource-to-temp` 的未校验 URL）未修；R-164（高，`local:` 全盘读）未修；R-163 残留 `export-zip`/`html-to-pdf`/`run-pixso-build`；R-165（DSH 模式 6 条 server 缺口）未修；R-159 残留 K（`OWN_AI_SANDBOX` 仍宽松）+ 7 处无 sandbox iframe；D-SEC-1-1 非鉴权域 CORS（S3 上传有功能风险）未裁决；D-SEC-5-1/D-SEC-6-5/D-SEC-6-6/D-SEC-4-1/D-SEC-4-2 待裁决。 |
| **M10-C-4 去重** | 仅完成 S0（工具面基线/映射设计）与 S2 设计草案；截至 14:01 **S1 只读桥接无代码**，14:24 起出现**未提交在飞实现**（4 条只读路由 + 控制面/HTTP/测试，约 +564 行，需复核/收口/提交）；S2/S3/S4 未开始；自有 `task-plan`/`dispatch`/`evidence` 仍是唯一事实源；`octo_plan_*` 9 个工具仍暴露；D-C4-1…4 待裁决。 |
| **M10-E…H 工作台** | **完全未开发**（15 个条目全部未执行）；无 Agent Instance 模型、无 Agent Tree/DAG、无 Inspector、无协作时间线、无四视图布局、无交付验收中心、无用量统计/全局任务中心。 |
| **UI 已裁决未实施** | D12① 终端面板未接通（`TerminalPanel` 零消费方、`TerminalProvider` 未挂载、命令零消费方、桌面菜单空转）；D-AT08-1① 未实施（两条 `test.failing`）。 |
| **UI 可达性/一致性** | `/make` 与 `/insight` 能力不对称：Task Plan Dock/收据/子会话恢复提示只在 `/make`；C-1 用量/大纲/变更只在 `/insight`；AT-23 英文界面 `formatElapsed` 返回「秒/分钟/小时」等中文；多个可达面未 i18n；16 个非中英 locale 无 `task.*`。 |
| **dev 集成** | 未合并任何 dev 代码；试合并基线 `af2083df2` 已过期（当前 HEAD 多 12 提交，7 个重叠文件受影响）；D-TM-1/2/3、D-I4-2/3/4、D-I5-1/2 未全裁决；R-125 六条冲突未处置。 |
| **发布** | 8h soak 终判 **DOWNGRADE**（R-94 发布阻断）；0.3 最新 DMG 未产出（R-58 标准路径失败）；CI workflow 从未实跑；M10-J-3/AT-12 缺脱敏副本；AT-24 真实 provider 未做；签名/公证与 Windows 范围待确认。 |
| **账本** | 四向审计 **exit 1**（第一百三十九批未落账）；DOD 第 8 行表格损坏；#9「账本一致」过度声明；新决策点未进 `DECISIONS_PENDING.md`；M10 任务书未跟踪；`RELEASE_CHECKLIST` §14、`FINAL_ACCEPTANCE`、`PROGRESS` 头部、`README` 顶部、`AT` 主表过期。 |

### 0.3 本次盘点新发现的代码/账本问题（M11 必须处理）

1. **`session-resolve.ts` 读取持久化 header 的形状错误**：`packages/opencode/src/runtime/session-resolve.ts:32-44` 按扁平 `entry.id`/`entry.sessionId` 查找，并用 `presetOf(entry)` 取 `agentPreset`；但 0.2.2/0.3 的 `SessionPersistenceSnapshot` 均为 `{ header: SessionHeader, ... }`（`.tmp/dsh03/.../dsh-session-persistence/src/index.ts:51-53`），生产路径从 header 解析 `agentPreset` 实际失效；单测 `m9-preset-rules.test.ts:233-249` 用扁平桩掩盖。直接影响 M10-E-2/E-4。
2. **R-166 实际是 8 个处理器**：除登记的 7 处外，`download-resource-to-temp` 在 `persistent` 时也 `authorizeWorkspaceRoot(baseDir!)`（`ipc.ts:1002-1006`），且 `url` 未过 `assertRemoteHttpUrl`（对比 `download-resource` 有校验）→ 额外 SSRF 面。
3. **C-4 S1 基线无代码，但 14:24 起出现未提交在飞实现**：截至 14:01 仓库无 `c4-s1` 分支/worktree/代码，`octo-runtime` 仅能力探针 `agentTeams`（`octo-runtime/index.js:770`）；14:24 起工作区出现 `/session/team-tasks`、`/session/goal`、`/session/jobs`、`/session/subagent-tree` 的只读桥接与 `m10-c4-s1-read-bridge.test.ts`（未提交）。DOD 写「已派发」不等于已实现；M11-B-2 需先复核/收口/提交该在飞实现，再按本任务书口径补齐。
4. **D-AT08-1① 未实施**：`plan-runtime.at08.test.ts:218,232` 仍有两条 `test.failing`。
5. **C-6 宿主 `exposed` 未声明、`/capabilities` 无产品路由**：`service.ts:868-899` 未注入 `OCTO_RUNTIME_EXPOSED`；`control.capabilities()` 仅测试调用；UI 仍靠 `slug: dsh-` 判定（R-143/R-144）。
6. **`jobController` 不在当前 composition**：仅 `dsh-web-app` 挂载；base/sdk-app 无、profile 未补；`agentTeams` 默认 `defaultEnabled=false` 且无 `setEnabled` 调用方（M10-E 前置）。
7. **M10-B-5 打包源固化未执行**：`stage-runtime-resources.ts:34` 默认 `~/dsh-spikes/S1/a/node_modules`、`:68` Node ≥24.9、`:77` `EXPECTED_DSH=0.2.2-rc.5`；`process.ts` 仍 `MIN_NODE=[24,9,0]`。
8. **账本漂移**：详见附录 F。

---

## 1. 目标、原则与闸门

### 1.1 目标

在 `exp/harness-base-switch` 上，**按本任务书把 M10 未完成项与 M11 新项收口**，直到：

- 分支达到 **G1（可合入 dev）**：安全残留关闭、合入相关 UI/代码补齐、最终 SHA 上全量回归/打包/GUI 复验通过、账本收口、dev 集成就绪。
- 工作台达到 **G2（M10-E + C-4 前置完成）** 与 **M10-F/G/H 可用**。
- 发布达到 **G4（可发布）**：R-94、DMG、CI、J-3、真实 provider、最终重签完成。
- 任何未完成项明确标注 **BLOCKED / 未执行** 及原因；**未满足 DoD 不得宣称 DONE**。

### 1.2 原则

1. **安全优先**：未裁决的安全项先提出并停下相关项；不得以「先合入后补」处理 R-166/R-164 等高危项。
2. **先红后绿**：每条修复先复核行号与结论，写复现测试确认红 → 修 → 跑相邻套件；**不删测试、不降低断言、不把 skip 当通过**。
3. **单一事实源**：M10-C-4 之后，goal/task/dispatch/todo 的权威在 DSH 侧；产品侧只保留审批、证据、签收、副作用处置、提交收据幂等、投影/overlay、权限映射；**禁止双写**。
4. **未知不伪造**：冷会话/未挂载/缺失 usage 显示「未知」或 `live:false`，不得显示为 0/空。
5. **不可回退清单**：dev 集成时，本分支的安全/正确性资产必须保留（见附录 D）；不得用单侧覆盖解决冲突。
6. **授权边界**：不合入 `dev`、不推送、不打 tag、不发布、不签名，除非用户显式授权；试合并 ≠ 正式集成。
7. **账本四向核对**：任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本，随做随清；新决策点先登记再实施。
8. **不删自有产品面**：Make / Insight / Studio / Pattern、模板、资产、Skills、分享导入、Schedule、Ask User 等保留；Studio 保持 in-tree。

### 1.3 闸门

| 闸门 | 定义 | 不满足的后果 |
| --- | --- | --- |
| **G1（可合入 dev）** | M11-0 全部 P0/P1 完成或明确 BLOCKED；安全残留关闭；最终 SHA 上 `test/server` 双口径、runtime 双版本、app、desktop、typecheck、0.3 打包、CDP GUI 回归通过；账本审计 exit 0；M11-A 试合并与决策就绪。 | 不得宣称可合入；不得启动正式合并。 |
| **G2（工作台开工）** | M11-B 完成：C-4 S1/S2 与 M10-E 完成（真实实例数据与事件查询就绪）。 | G2 前不开发 M10-F/G/H 的任何视图；C-4 只做只读/适配，不做 UI。 |
| **G3（升级完成）** | **已达成**（M10-B）。M11 不重做升级，只做回归与遗留（settings-controller、M10-B-5）。 | — |
| **G4（可发布）** | M11-D 完成：R-94 关闭或显式接受；0.3 最新 DMG；CI 实跑；J-3；真实 provider；最终全量/打包/GUI；RELEASE/FINAL/AT/DOD 重签；artifact hash。 | 不得宣称可发布。 |

### 1.4 阶段总表

优先级：**P0** = 合入/发布阻断（数据丢失 / 越权 / 重复执行 / 静默终结）；**P1** = M11 必修；**P2** = 本轮应处理；**P3** = 记录排期。

| 阶段 | 内容 | 条目 | 退出标准 | 闸门 |
| --- | --- | --- | --- | --- |
| **M11-0** | 合入前收口（安全、D12、AT-23、C-1/insight、D-AT08-1、session-resolve、R-165、复验、M10-B 遗留、账本） | M11-0-1…0-16 | 全部 P0 完成；P1 完成或明确 BLOCKED；复验证据齐备 | **G1** |
| **M11-A** | 与 `origin/dev` 集成（M10-I-4/I-5 落地） | M11-A-1…A-7 | 试合并重跑；决策落地；冲突解决；保护清单不丢；全量通过；UI_PARITY 实机回填；正式集成需授权 | **G1** |
| **M11-B** | 去重（M10-C-4 S1–S4）与 Agent Instance（M10-E） | M11-B-1…B-6 | 单一事实源 + 双写守卫 + CAS；实例模型/拓扑/重启恢复；AT-07 | **G2** |
| **M11-C** | 多 Agent 工作台（M10-F/G/H） | M11-C-1…C-7 | 四视图/Inspector/时间线/交付验收/用量/全局任务中心；AT-09/10/11 | G2 后 |
| **M11-D** | 发布前收口 | M11-D-1…D-7 | R-94、DMG、CI、J-3、真实 provider、最终重签 | **G4** |
| **M11-E** | 账本与治理（全程） | M11-E-1…E-5 | 四向审计 exit 0；无静默漏登；决策/风险同步 | 全程 |

**建议执行顺序**：

1. **第一梯队（可并行）**：M11-0 安全裁决/修复 → M11-0-6 D12 → M11-0-7 AT-23 → M11-0-8/9/10/11；同时 M11-B-1/B-2（C-4 S1，与 dev 集成无文件重叠，可并行）。
2. **第二梯队**：M11-0-14 复验/重打包 → M11-0-16 账本 → M11-A 试合并/决策/集成。
3. **第三梯队**：M11-B（C-4 S2–S4 + M10-E）→ G2。
4. **第四梯队**：M11-C（M10-F/G/H）→ AT-09/10/11。
5. **第五梯队**：M11-D 发布收口 → G4。
6. **全程**：M11-E 账本随做随清。

> 说明：M11-A（dev 集成）与 M11-B（C-4/M10-E）在文件面上可并行（`src/runtime` 与 dev 零重叠）；但 **M11-A 的 `sync.tsx`/`global-sdk.tsx`/`perf-log.ts` 等前端冲突与 M11-B 的 runtime 改动互不重叠**，可按团队容量安排。若必须串行，建议先完成 M11-0 安全与复验，再 M11-A，再 M11-B/C/D。

---

## 2. M11-0：合入前收口（G1 前置）

### M11-0-1 / P0：安全裁决包（先裁决，后修复）

**待裁决项**（均只登记在各执行报告，尚未进 `DECISIONS_PENDING.md`）：

| 编号 | 问题 | 建议 | 阻塞 |
| --- | --- | --- | --- |
| **D-SEC-6-5** | R-166：8 个处理器把渲染进程可控目录持久写入 `authorized-list-roots.json` | ① 仅主进程原生对话框可登记；② 登记前校验确为当前工作区/会话工作区；③ 维持并登记风险。**建议 ①+② 组合**。 | R-166 修复 |
| **R-164（无独立编号）** | `local:` 协议可读全盘（`local:///…/.ssh/id_rsa`） | 限制在「已授权工作区根」内，或先完成 D-SEC-4-2（一律严格沙箱）并评审预览兼容性。 | R-164 |
| **D-SEC-5-1** | `open-link` 收紧后，终端输出中的本地路径不再打开 | ① 接受；② 对本地路径走 `open-path` 白名单；不建议恢复 `file:` 任意打开。 | 产品行为确认 |
| **D-SEC-6-6** | `list-directory` 是否纳入「当前工作区根」 | ① 一并纳入（与文件 IPC 口径一致）。 | 目录列举口径 |
| **D-SEC-1-1** | 收紧 CORS 后，非鉴权域（埋点 `beta.ucd.huawei.com`、S3 上传 `VITE_OCTO_UPLOAD_ENDPOINT`） | 上传必须纳入 `OCTO_AUTH_INJECT_URLS` 或服务端加 CORS；埋点临时纳入 + 长期服务端 CORS。 | S3 上传功能风险 |
| **D-SEC-4-1** | 其它 7 处无 sandbox iframe（pdf / insight result-viewer / product-assets / library-dialog ×2 / asset-upload-dialog / pattern preview） | ① 一并加严格沙箱。 | R-159 残留 |
| **D-SEC-4-2** | 是否完成「一律严格」：把 `OWN_AI_SANDBOX` 换成严格值 | 待 GUI 回归 F 通过后再做。 | R-159 残留 K |

**要求**：逐条记录决定、选项、证据、受影响文件；未答复前按建议执行并记录，**不得静默改口径**。把结果同步进 `DECISIONS_PENDING.md`。

**验收**：7 条均有明确结论或按建议执行记录；相关修复项解锁；账本同步。

### M11-0-2 / P0：R-166 修复（8 个处理器 + `download-resource-to-temp` URL 校验）

**位置**：`packages/desktop/src/main/ipc.ts`

- 7 个已登记处理器：`copy-file-to-worktree`（:721）、`write-file-to-worktree`（:763）、`move-pending-upload-to-session`（:796）、`copy-file-to-session-uploads`（:831）、`copy-file-to-project-dir`（:868）、`write-file-to-project-dir`（:908）、`git-command`（:953）。
- **第 8 个**：`download-resource-to-temp` 在 `persistent` 时 `authorizeWorkspaceRoot(baseDir!)`（:1002-1006），且 `url` 未过 `assertRemoteHttpUrl`（对比 `download-resource` 在 :658 有校验）。

**问题**：渲染进程可控目录被持久写入授权根登记表，等于一次授权后对任意文件读/写放行；`download-resource-to-temp` 叠加 SSRF。

**修改方向**：
1. 仅主进程原生对话框可登记根；渲染进程传入的 `baseDir` 不得持久写登记表。
2. 若必须接受会话/项目目录，先校验其确为当前工作区根/会话工作区（可复用 `currentWorkspaceRoots()` 与 `isPlausibleWorkspaceRoot`），且不写入持久表。
3. `download-resource-to-temp` 的 `url` 走 `assertRemoteHttpUrl` 白名单；失败拒绝且不落盘。

**测试（先红后绿）**：
- 渲染进程传入任意 `baseDir` 后，登记表不新增该项；后续对目录外任意路径读/写被拒。
- 合法工作区/会话目录仍可用。
- `download-resource-to-temp` 拒绝非白名单 URL（含内网/回环/非 http(s)）。
- 跑 `packages/desktop` 全量，不新增失败。

**验收**：R-166 关闭（状态更新）；新增回归测试；GUI 文件流程无回归。

### M11-0-3 / P0：R-164 `local:` 协议收敛

**位置**：`packages/desktop/src/main/windows.ts:417-445`；`preview-sandbox.ts`。

**要求**：按 M11-0-1 的裁决执行：
- 若选择「限制在已授权工作区根」：对 `local:` 请求做词法根 + realpath 根校验，拒绝根外路径与符号链接逃逸；预览仍需支持的历史产物/临时目录纳入允许根或单独通道。
- 若选择「先严格沙箱」：完成 D-SEC-4-2（`OWN_AI_SANDBOX` 严格值），确保 `local:` 不再被宽松沙箱读取；同时保留预览所需路径。
- 验证 `local:` 响应 CORS 头仅回可信 renderer origin（已有 D-SEC-1①）。

**测试**：`local://` 根外路径拒绝；工作区/预览路径可用；沙箱属性断言；GUI 预览回归。

**验收**：R-164 按裁决关闭或登记明确残余风险；测试与 GUI 证据。

### M11-0-4 / P0：R-163 残留 + R-159 残留

**R-163 残留**：
- `export-zip`（`ipc.ts:1889-1955`）：`files[].path`/`sourceDir`/`sourceDirs[].dir` 来自渲染进程且无 `authorizeIpcPath` → 加授权根校验。
- `html-to-pdf`（`ipc.ts:1681-1692`）：隐藏窗口加载渲染进程 HTML，未显式设 sandbox → 显式 `sandbox: true`、禁 `nodeIntegration`、限制导航/权限；或改为受限渲染。
- `run-pixso-build`（`ipc.ts:1864-1880`）：`input` 直接传外部脚本 → 校验/限制输入；若无法约束，登记风险并评估禁用。
- `list-directory`（`ipc.ts:1188-1198`）：按 D-SEC-6-6 纳入 `currentWorkspaceRoots()`，统一文件 IPC 与目录列举口径。

**R-159 残留**：
- `OWN_AI_SANDBOX` 仍为宽松值（`preview-sandbox.ts:28`）；按 D-SEC-4-2 处理。
- 7 处无 sandbox iframe（`pdf-renderer.tsx:11`、`insight/components/result-viewer/index.tsx:449`、`assets-content/product-assets.tsx:32`、`addon-menu/library-dialog.tsx:425,438`、`asset-upload-dialog.tsx:104`、`pattern/modules/preview/index.tsx:661`）按 D-SEC-4-1 统一严格沙箱。

**测试**：每条先红后绿；`packages/desktop`、`packages/app` 全量；GUI 预览/导出/PDF 回归。

**验收**：R-163 残留关闭或登记；R-159 K/面 G 关闭或登记；测试与 GUI 证据。

### M11-0-5 / P0：R-165（DSH 模式 6 条 server 缺口）

**位置**：`packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts:341-350` 等。

**已定位**：① `studio_mode` / `studio_creation_id` 在 `createRuntimeSession` 路径丢失（`session-view.ts:211` 只接收 `{directory,title,agent}`；Hono 与 HttpApi 两条创建路径都丢）；② 工作区 id 持久化；③ lifecycle 路由；④ 全局会话列表；⑤ 复合游标分页；⑥ prompt streaming。

**要求**：
- 先修 ①（Studio 画布模式与创建幂等键）；其余 5 条逐条定位、修复或明确标注为已知缺口（需产品/架构确认）。
- 在 DSH 模式与 in-tree 模式下各跑 `test/server`，记录基线与变化；目标：DSH 模式 310/1/11 → 修复后不新增失败，能修的失败数下降。
- 更新 `RISK_REGISTER` R-165 状态与 `TEST_MATRIX`。

**验收**：6 条逐条有结论；`httpapi-bridge.test.ts` 与 `test/server` 结果记录；Studio 画布模式/幂等键在 DSH 模式下有测试。

### M11-0-6 / P0：D12① 终端面板接通（已裁决）

**依据**：用户 D12=①（接通）、D12-1=①（不挂任何 DSH 终端包）。现状：`TerminalPanel` 零消费方（`packages/app/octoapp/pages/session/terminal-panel.tsx:23`）；`TerminalProvider` 只挂在不可达的 `src/app.tsx`；`terminal.toggle/new` 命令只在零消费方的 `use-session-commands.tsx`；桌面菜单 `Toggle Terminal` 空转（`packages/desktop/src/main/menu.ts:77`）；宿主 `/pty` 已挂载（`server/routes/instance/index.ts:229`）；前端 `terminal.tsx` 与 i18n 已就绪。

**要求**：
1. 在 `packages/app/octoapp/octo.tsx` provider 链挂 `TerminalProvider`。
2. 在目标会话布局（`/make/:id`，并评估 `/insight/:id` 是否同步）挂载 `TerminalPanel`；提供可见入口（按钮/菜单/快捷键）。
3. 注册 `terminal.toggle` / `terminal.new` 命令，使桌面菜单与快捷键生效。
4. 确认 `/pty` ticket + origin 校验链路、断线重连、尺寸/拖拽/多标签可用。
5. 不挂 `dsh-terminal*` / `dsh-tool-terminal`（D12-1①）。
6. 测试：组件级（会话页渲染终端入口/面板）；集成级 `/pty`；GUI 实机：打开/新建/关闭/拖拽/尺寸/断线重连。

**验收**：AT-25；GUI 证据；不回归会话页其他功能与提交收据。

### M11-0-7 / P0：AT-23 英文界面中文泄漏与 i18n 补齐

**已核实泄漏**：
- `formatElapsed` 返回「秒/分钟/小时」（`packages/app/octoapp/context/agent-task.ts:369-374`），英文模板 `task.step.elapsed: "Running for {{elapsed}}"`（`i18n/en.ts:1345`）→ 实际显示 `Running for 5 秒`。
- 标题栏文件传输任务中心（`task-list.tsx:62`、`task-item.tsx:8-17`）硬编码中文、无 `aria-live`。
- 上下文用量 tooltip/aria（`context-usage-trigger.tsx:22,36`）。
- 定时任务组件（`schedule-content.tsx` 等）零 `language.t`。
- C-1 会话信息弹窗/导出/入口（`session-insights.tsx:50-190`、`conversation-header.tsx:364-373`、`session-context-menu.tsx:315-335`）。
- 错误 toast（`make/index.tsx:4795-4799`、`insight/index.tsx:1943-1948`）。
- `eventStream.*` 仅 zh/en 本地回落，无 i18n key。
- 16 个非中英 locale 无 `task.*`。

**要求**：
1. `formatElapsed` 改为 i18n 参数化（或返回 `{value, unit}` 由 `t` 渲染）；补英文「运行中步骤」用例。
2. 为上述可达面补 `i18n/en.ts` + `zh.ts` key；英文界面不得出现中文硬编码。
3. 16 个 locale：按 D-15/产品口径补翻译或明确回落策略（至少不得在英文界面泄漏中文）。
4. 补 a11y（文件传输任务中心按钮 `aria-label`/`aria-live`）。
5. 测试：`task-center-a11y-i18n.m10.test.tsx` 扩展；grep/断言英文渲染无 CJK；GUI 英文界面走查。

**验收**：AT-26；英文界面关键路径无中文；测试与 GUI 证据。

### M11-0-8 / P1：`/insight` 覆盖面与 C-1 入口一致性

**事实**：
- `/make` 有 `SessionTaskPlanDock`（`make/index.tsx:6939,7426`）、`SubmitReceiptStatus`（:7009,7487）、`SessionLoadErrorGate`（:6890）；`/insight` 没有 Dock/收据。
- `/insight` 有 C-1「会话信息」入口（`conversation-header.tsx:359-373`）与导出；`/make` 没有「会话信息」，只能右键导出。
- C-1 四入口硬编码中文、无组件测试、GUI 未覆盖；`session-insights.tsx:157` 空态「此会话暂无文件变更」与 C-2「当前无法获取变更」不一致；无工具调用 turn 不产生 `workspace/changes` 摘要。

**要求**：
1. **先确认产品口径**：`/insight` 是否承载 DSH 会话？若是，挂载 Task Plan Dock + 提交收据（抽共享组件，避免两份实现）；若否，记录范围与原因。
2. `/make` 补「会话信息」入口（或把入口抽到共享头部/菜单，两页一致）。
3. C-1 弹窗/导出/入口全部 i18n；空态文案与 C-2 对齐（区分「无变更」与「无法获取」；无工具 turn 场景给出说明）。
4. `Session.Event.Diff` 接一个可达 UI（实时刷新变更）或明确记录不接；补组件测试。
5. GUI 走查四个入口（用量/大纲/导出/变更）。

**验收**：AT-27；C-1 四入口在两页按口径可达；AT-17 在 `/insight` 的覆盖成立或明确范围；测试与 GUI 证据。

### M11-0-9 / P1：D-AT08-1① plans 上界

**位置**：`packages/app/octoapp/components/agent-task-center/plan-runtime.at08.test.ts:218,232`（两条 `test.failing`）；`plan-runtime.ts`。

**要求**：按 D-AT08-1①「`plans` 上界作用于已加载窗口」实现；让两条 `test.failing` 转正（不得删除/降断言）；更新 R-151 与 `M10-D-9` 记录。

**验收**：`plan-runtime.at08.test.ts` 全绿；R-151 关闭或更新。

### M11-0-10 / P1：`session-resolve` 持久化 header 形状修复

**位置**：`packages/opencode/src/runtime/session-resolve.ts:32-44`。

**要求**：
1. 读 `entry.header`（兼容扁平形状，如保留旧测试桩则同时支持两者），取 `header.id` / `header.agentPreset` 等。
2. 新增/改写测试使用真实 `SessionPersistenceSnapshot` 形状（`{ header: {...} }`）；补真实 DSH 集成断言（`agentPreset` 从 header 解析）。
3. 回归 `m9-preset-rules.test.ts`、`runtime/memory.ts` 相关与 `test/runtime`。

**验收**：先红后绿；生产形状测试通过；M10-E-2/E-4 前置就绪。

### M11-0-11 / P1：C-6 `exposed` 与 C-2 可达面

**C-6**：
- `service.ts` 注入 `OCTO_RUNTIME_EXPOSED`（或明确产品开放的集合），使 `exposed`/`exposedDeclared` 在真实 DSH 下有值。
- 增加宿主 HTTP 路由或产品消费方读取 `/capabilities`（当前仅测试调用，R-143）。
- 更新测试与账本。

**C-2**：
- 确认 shell/summarize/share 命令与 diff 空态是否需要在可达面补入口/说明（当前在零消费方的 legacy 页）。
- 若能力判定可改读能力端点，替换 `slug: dsh-` 前缀判定（R-144）；否则记录。
- 复核 `session.summarize` 与可达 `/compact` 口径（`/compact` 走 `session.command`；`session.summarize` 仍 unsupported）。
- 记录明确不做项。

**验收**：R-143/R-144 更新；C-2 可达面处置与说明；测试。

### M11-0-12 / P1：M10-D 收尾

- **D-6**：后端 `schedule/worker.ts` 在会话创建后立即写 `schedule_run.session_id`（或事件带 sessionID），前端去掉 `"Scheduled:"` 标题前缀兜底（`use-schedule-sessions.ts:201-202`）；评估旧测试语义（D14）；把 hook 的 `error/loading` 渲染到 UI；`/schedule` 页改用单一数据源或至少暴露列表错误；「在对话中创建」按 dev 修复/产品口径。
- **D-9**：`loadMore` in-flight 防重；`long-task.ts` PerformanceObserver disconnect；`global-sync` perf logger dispose；`make` `activeReconciler` onCleanup；`eventStream.*` i18n。
- **D-10**：`read-model.ts:417 listProjections`（按 D13 决定删/保留）；`octo-runtime` 会话搜索归 C-3。
- **D-5**：页面接线补自动化测试（或记录受限原因）。
- **D-2/D-4**：真实浏览器 400px 目视 + 读屏走查（CDP）。

**验收**：D-6/D-9/D-10 关闭或明确残余；D-2/D-4 目视记录；测试。

### M11-0-13 / P1：M10-A-1 / M10-0-5 产品语义收尾

- **M10-A-1 / R-120**：忙时切换排队的「切换待生效」UI 提示（composer/dock）；模型切换意图与实际一致性的用户可见反馈。
- **推理档位**：`session/reasoning-effort-unavailable` 等错误码的专门 UI 映射（当前仅通用发送失败 toast）。
- **M10-0-5**：决定 `needs-operator` 是否后端持久化（D-05）；若保留纯前端，明确「刷新即丢」口径与跨会话聚合归属（M10-H-2）；若实现后端持久化，补 API/存储/测试。
- **M10-0-6**：`/make` 「已加载但为空 + 有错误」空态分支包 gate 或明确记录。
- **M10-A-6**：底座「始终允许」/产品 `always` 作用域（R-122/R-123）按裁决记录。

**验收**：R-120 关闭或记录；错误码映射测试；D-05 结论；M10-0-6 分支记录。

### M11-0-14 / P0：重跑与重打包（最终 SHA 上）

**必须重跑/重做**（当前证据早于第 132–137 批）：

1. `test/server`：DSH 模式（基线 310/1/11）与 in-tree（基线 316/1/5）；记录 pass/fail/skip、命令、退出码、SHA。
2. `test/runtime`：0.3 与 0.2.2 全量（基线 643/9/0）。
3. `packages/app` 全量（基线 2054/278/3）与 `packages/desktop` 全量（基线 320/0）。
4. typecheck：`opencode` / `app` / `desktop` / `sdk-js`。
5. 0.3 `--dir` 打包 + `verify-packaged-runtime`；确认 7 插件、无 `octo-task-bridge`。
6. CDP GUI（`127.0.0.1:9222`，重打包后）：
   - AT-13 全路径：首次启动、首条消息、模型切换、长会话恢复、持续运行；
   - D-SEC-2 401/200、D-SEC-1① 受影响面 B/C/F/H；
   - C-1 四入口（用量/大纲/导出/变更）；
   - 终端面板（D12）；
   - AT-23/AT-26 英文界面；AT-27 双页一致性。
7. 记录 artifact hash、SHA、时间；更新 `TEST_MATRIX`。

**验收**：无新增失败（基线失败需逐条说明）；证据入库；未执行项标 BLOCKED。

### M11-0-15 / P1：M10-B 遗留

1. **`dsh-api-settings-controller` 未激活**：定位根因（profile 行/依赖闭包/链接方式）；若无法激活，记录已知偏差并确保自投影兜底有测试覆盖；更新 DOD #3/R-115。
2. **M10-B-5 打包源固化**：
   - `stage-runtime-resources.ts:34` 默认 `~/dsh-spikes/...` → 改为可复现来源（仓库内/显式变量），`:68` Node 门槛改为 `^24.22.3 || >=26.13.1`，`:77` `EXPECTED_DSH` 默认 0.3.0-rc.2。
   - `process.ts` `MIN_NODE=[24,9,0]` → 对齐 0.3 engines。
   - 验证默认环境可打包（或文档化必须变量）。

**验收**：0.3 打包无需人工 env 覆盖（或明确记录变量）；`process.ts` 与 0.3 engines 一致；测试。

### M11-0-16 / P1：账本收口

1. 修四向审计 exit 1（`第一百三十九批` 未落账）；把 M10 任务书、M11 任务书及未跟踪 docs 入库；忽略/移除 `.icons-cache.json`。
2. 修 DOD 第 8 行表格、R-166 行缺列、R-115/R-153 过期状态；DOD #9/#10 表述纠正；`DOD` 头部批次更新。
3. 刷新 `PROGRESS` 头部、`README` 顶部、`RELEASE_CHECKLIST` §14、`FINAL_ACCEPTANCE` 头部/结论、`AT` 主表与 0.3 小节、`TEST_REPORT` 指针。
4. 把 D-C4-1…4、D-SEC-6-5/5-1/6-6/1-1/4-1/4-2、R-164 等补进 `DECISIONS_PENDING.md`；记录本轮新决策（D-I4-2/3/4、D-I5-1/2、D05、R-94 处置、范围/授权）。
5. 将四向核对扩展到 M11（任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本）；可复用 `scripts/m10-fourway-check.py` 的检查项。

**验收**：`m10-fourway-check.py` exit 0；M11 四向审计 exit 0；账本与代码一致；无静默漏登。

---

## 3. M11-A：dev 集成（G1 核心）

> 前提：`M10-I-4` 只授权「试合并」；正式集成/合并需另行授权。当前试合并基线 `af2083df2` 已过期（HEAD 多 12 提交，7 个重叠文件受影响）。

### M11-A-1 / P0：重跑试合并（当前 HEAD vs `origin/dev`）

**要求**：
1. 固定双方 SHA（当前 HEAD `0e1196a99`；`origin/dev` 最新 fetch 后 SHA）。
2. 在临时 worktree 重跑 `git merge --no-commit --no-ff origin/dev` 或 `git merge-tree`，刷新冲突文件/块数；与旧报告（30 文件/100 块）对照。
3. 特别核对 7 个新增重叠文件：`session-context-menu.tsx`、`conversation-header.tsx`、`result-viewer/index.tsx`、`desktop/src/main/ipc.ts`、`windows.ts`、`httpapi/handlers/session.ts`、`instance/session.ts`。
4. 更新 `M10-I-4_trial-merge.md` 或新增 M11 试合并报告；标注 `src/runtime` 是否仍 0 冲突。

**验收**：新冲突清单/块数；新增重叠项；`src/runtime` 冲突结论；报告入库。

### M11-A-2 / P0：集成决策包（先裁决后解冲突）

| 编号 | 问题 | 建议 | 备注 |
| --- | --- | --- | --- |
| **D-TM-1** | 全局 SSE 回放/订阅时序：采纳 dev 需恢复 `event-replay.ts`、`memory/config-reload.ts`、`GLOBAL_REPLAY_SCOPE`；本分支 `event-buffer.ts` 去留 | 先做语义评审；若采纳 dev，则需同步修正 D-I4-4 并回归 `m10-sse`/`Last-Event-ID` | 用户已答「拉取 dev 新代码」，但需处理连带 |
| **D-TM-2** | CORS 头集合（安全相关）：dev 6 头 + `x-octo-trace-id` vs 本分支 8 头 + 5 expose | **取并集**：保留 `Last-Event-ID`、`x-opencode-workspace`、`x-opencode-idempotency-key`、`Link`、`X-Next-Cursor`、`X-Opencode-Invalid-Messages`，加 `x-octo-trace-id` | 不可单侧覆盖 |
| **D-TM-3** | `ForkInput.title` 合并后 runtime 仍静默丢弃 | 给 `forkRuntimeSession` 加 `title` 参数 + `setProjectionTitle`（`session-view.ts:1456,1478-1491`） | 否则「分支·标题」失效 |
| **D-TM-4** | `model:null` 语义 | 已裁决：以本分支为准（清除） | 保持 |
| **D-I4-1** | perf 遥测默认值 | 已裁决：③ 取 dev API 形状 + 保留默认关；需改 dev 测试或开关注入 | 约 1000 行 dev 测试依赖默认开 |
| **D-I4-2** | `sync.tsx` 合并策略 | 取 dev 性能写法 + 保留本分支 `metaError`/`sessionLoadError`/`error()`/`reconnect-resync` + dev 分页 | 单一实现，禁止双套 |
| **D-I4-3** | 其余冲突处置顺序 | 按 M11-A-3 顺序执行 | 待确认 |
| **D-I4-4** | `instance-store.ts` 依赖 `event-replay`/`util/perf` | 与 D-TM-1 一起裁决；若恢复 `event-replay` 则随之；否则只移植语义 | 不能与 D-TM-1 矛盾 |
| **D-I5-1** | 是否引入 model-status（默认 60s 外发探测、T1/T4 未关、DSH 路径漏采） | 合入前先修 T1/T4 或书面接受；采集点迁到 `runtime/model-bridge.ts`；`enabled` 默认值裁决 | 隐私/成本 |
| **D-I5-2** | 是否移植 `dialog-memory.tsx` + 手动增改 API | 随 dev 自动进入；合入后回归 DSH 记忆路径；跨项目跳转按 dev 当前回退状态 | 依赖 `use-session-opener` 等 |
| **R-88-A…E** | 定时任务 model 必选、perf 默认、递归索引上限、schedule 历史、fork title | 已有部分裁决（D-TM-4 等）；其余按 M10-I-2/I-3 建议 | 记录 |

**要求**：逐条写入 `DECISIONS_PENDING.md`；未答复按建议执行并记录；决策与修复项绑定。

**验收**：每条有结论/建议执行记录；阻塞解除。

### M11-A-3 / P0：冲突解决与不可回退清单

**要求**：
1. 按风险从高到低解冲突：安全/不可回退 → SSE/CORS → 前端核心 → 定时任务 → Design/Insight → 服务端其它 → 生成物。
2. **不可回退清单**（必须保留本分支资产）：`preview-sandbox`、`window-cors`/`webSecurity:true`/无 `webviewTag`、`list-directory` 授权、`ipc-file-guard`/`ipc-path-guards`/`ipc-process-guard`/`workspace-roots`、`opencode-host`、`message-order`、`session-load-error`、`submit-receipt`、`agent-task-center`、`event-stream`/`reconnect-resync`、`child-session-restore` 增强、`use-schedule-sessions` 增强、`message-part` 节流、`local.tsx` 模型 ID `/` 处理。
3. 生成物：`sdk/types.gen.ts` 重新生成（`./packages/sdk/js/script/build.ts`），`bun.lock` 重装；不手工合并。
4. 每个冲突文件记录处置（取哪侧/并集/重写），并补测试。

**验收**：无未解冲突；保护清单逐项核对；生成物一致；测试通过。

### M11-A-4 / P1：dev 独有功能与依赖引入

按决策执行：
- 引入 dev 编译依赖：`util/perf.ts`（11 个 importer，决定 gate）、`event-replay.ts`、`memory/config-reload.ts`、`provider/recent-model.ts`、`core/src/util/file-attachments.ts`、`OCTO_DISABLE_MODEL_STATUS`。
- 功能：model-status（indicator/refresh/SSE + DSH 采集）、Memory 弹窗/手动增改、Design fork/接续自、Studio 新能力、定时任务 dev 改进、`@` mention 虚拟化、递归索引可配置、markdown 懒渲染、renderer-media、persist 去抖、log 有界等。
- 隐私/合规：个人助手默认关闭、`get-mac-address`、分享（默认隐藏）、埋点外发单独裁决。
- 更新 `UI_PARITY.md` 的处置决定。

**验收**：引入项有测试；未引入项有明确记录；DSH 路径覆盖（尤其 model-status 采集）。

### M11-A-5 / P0：编译/测试/回归

1. `bun install`；`bun typecheck`（opencode / app / desktop / core / sdk-js）。
2. `test/runtime`（0.3 与 0.2.2）；`test/server`（DSH 与 in-tree）；`packages/app` 全量；`packages/desktop` 全量。
3. dev 新增测试（model-status / memory / perf-log / fork / schedule）与回归：`m10-sse`/`Last-Event-ID`、`preview-sandbox`、`message-order`、`child-session-restore`、`use-schedule-sessions`、`perf-log.m10.test.ts`。
4. 基线对比：记录失败数，不允许新增失败；旧失败需逐条说明。

**验收**：全量结果 + 命令 + 退出码 + SHA；无新增失败。

### M11-A-6 / P1：`UI_PARITY` 实机走查与回填

**要求**：用 CDP（`127.0.0.1:9222`）按模块走查：模型状态（圆点/Tooltip/刷新/SSE）、Memory（侧栏入口/弹窗/增改/搜索）、Design（fork/接续自/分享）、资产与预览、定时任务、Insight、Studio、个人助手（默认关闭）、Desktop（视频/目录授权/窗口安全）。把「实测」栏回填 `UI_PARITY.md`；修复/登记 P0 回归。

**验收**：UI_PARITY 实测栏有证据；R-153 更新；P0 回归清零或登记。

### M11-A-7 / P0：正式集成与合并（需授权）

**要求**：仅在用户显式授权后执行；记录授权、目标分支、合并 SHA、CI 链接、artifact hash；不推送/不打 tag 除非授权。若未授权，停在「可合入」状态并输出合并计划。

**验收**：授权记录；合并/PR 证据；最终 SHA 全量回归。

---

## 4. M11-B：去重与 Agent Instance（G2）

### M11-B-1 / P0：裁决 D-C4-1…4

| 编号 | 问题 | 建议 |
| --- | --- | --- |
| **D-C4-1** | 我方更细的步骤状态（失败/阻塞/取消/检查点/里程碑）如何与 DSH 4 档（pending/in_progress/completed/deleted）共存 | 全部落 overlay；DSH 状态只表达 4 档 |
| **D-C4-2** | `octo_plan_*` 9 个工具：薄包装还是下线 | 薄包装（保留审批/证据/签收语义），逐步下线 |
| **D-C4-3** | 计划（plan）与 Team 的关系 | 一个 Team 承载当前会话的全部任务（D11 一致） |
| **D-C4-4** | `apply_patch` 是否恢复 | 暂不恢复（保持 `tool-fs.applyPatch=false`），待写面口径评审 |

**验收**：4 条裁决记录；S2 解锁。

### M11-B-2 / P0：C-4 S1 只读桥接

**要求**：
1. 在 `octo-runtime`（进程内插件）注册只读 RPC/路由：`ctx.agents.get`、`agentTeams.listTasks/getTask`、`goals.get`、`jobs.list/get/readAt`、`subagents.listDescendants/rootOf/namesOf/capacityOf`、`sessionQuery.readEvent/traceSession/listEvents`、`sessionProjections.getProjections/getProjectionsFromCache`。
2. 冷会话：`agents.get` 为 `undefined` → 统一 `live:false`；需要冷读的投影走 `getProjectionsFromCache(header, keys)`；不得伪造空数组/0。
3. `TeamProjection.failure` 如实透出为错误态；缺键容忍。
4. **不做 UI**（G2 闸门）；不改写入路径；不改 `capability.ts` 状态（无产品入口前不虚报）。
5. 测试：真实 DSH 0.3（与 0.2.2）集成；冷会话/热会话；失败透出；未知键。

**在飞实现收口（14:24 起）**：工作区已有未提交的 C-4 S1 只读桥接（`packages/octo-runtime/index.js`、`packages/opencode/src/runtime/control.ts`、`session-view.ts`、Hono/HttpApi 路由、`m10-c4-s1-read-bridge.test.ts`、`service.integration.test.ts` 增补）。M11-B-2 的第一步是：① 读 diff 并核对 4 条路由的 `live:false` / `NOT_MOUNTED` 501 / `failure` 透出 / 分类错误码；② 运行 `m10-c4-s1-read-bridge.test.ts`、`m10-experimental-runtime-gate.test.ts`、`service.integration.test.ts`（真实 DSH 0.3 与 0.2.2）；③ 按需补 `getProjectionsFromCache` 冷读（若 M10-E 需要）并解决 `M10-C-4_plan.md` 中「S1 需 live Agent」与「S2 投影读不需要 Agent」的口径矛盾；④ 提交并落账（含批次/条目/证据）。不得把在飞代码直接当成已完成。

**验收**：只读桥接测试通过；口径与 C-1 一致；`src/runtime` 仍可独立于 dev 集成。

### M11-B-3 / P0：C-4 S2 写适配（单一事实源）

**要求**：
1. 权威声明：goal → `ctx.goals`；task → `ctx.agentTeams` 任务板（`revision` CAS）；dispatch → `ctx.jobs`；todo → `todo_write`；Evidence/签收/收据/投影/权限保留产品侧。
2. 写适配：`agentTeams.setEnabled(root, true)`（当前默认 false、无调用方）；`createTask/updateTask/listTasks` 带 `expectedRevision`；CAS 失配重读+重试或转人工，不得静默覆盖；`goals` 每 session 单例；`jobs` 接入 dispatch。
3. 我方 `task-plan`/`task-registry` 降级为只读索引/缓存；删除写入路径；`octo_plan_*` 改为薄包装或下线（按 D-C4-2）。
4. **双写检测测试**：写 `team/task` 后 plan 表不得独立变更；写 plan 表不得绕过任务板；CAS 冲突；冷会话 `live:false`；`TeamProjection.failure` 透出。
5. 保留产品语义：审批、Evidence（session seq 引用 + 签收）、副作用处置、提交收据幂等、overlay/read-model。
6. 评估 `apply_patch` 处置（D-C4-4）。

**验收**：双写守卫测试；CAS 冲突测试；真实 DSH 集成；`task-plan` 相关测试不降断言。

### M11-B-4 / P1：C-4 S3 清理

**要求**：删除已无调用方的自建编排代码（不删测试、不降断言）；保留 `evidence`/`submit-receipt`/`overlay`/`read-model`/`session-map`/`session-meta` 表；迁移/清理旧表按方案执行；更新 `M10-C-4_plan.md` 与账本。

**验收**：无死代码/无调用方残留；测试仍绿；表结构迁移有记录。

### M11-B-5 / P0：M10-E Agent Instance（G2 核心）

**要求**：
1. **E-1 实例模型**：稳定 ID、preset、父实例、产品会话、runtime 实例、实际 provider/model、当前步骤、`startedAt`/`finishedAt`/`heartbeatAt`；状态覆盖 `starting/running/waiting_tool/waiting_agent/waiting_approval/queued/blocked/recovering/failed/lost/succeeded/cancelled`。
2. **E-2 数据来源**：DSH session header（`parentSession`/`origin`/`delegationDepth`/`agentPreset`/`isSeeded`/`cwd`；注意列表项用 `parentSessionId`）；`subagentCatalog`、`subagentTiming`、`agentTeam`/`goal` projection、`RuntimeInstances`；修复 `session-resolve` header 形状；缺失字段保持未知。
3. **E-3 拓扑改造**：不再按 agent 名兜底；无步骤 owner 仍可见；同名实例分离；waiting/blocked/lost 不得显示为空闲。
4. **E-4 重启可恢复**：身份与父子关系在 runtime 重启后恢复（依赖映射扩展）。
5. **E-5 原生底座**：`agentTeams`/`goals`/`subagents`/session header；补 `jobController` 挂载（或进程内 `ctx.jobs` 路由）；产品侧只保留产品语义；原生缺口按附录 D 决策（扩插件/自建，禁止默认双写）。
6. **测试/验收**：AT-07（两个同名子 Agent 并行且其一继续委派；主 Agent 无直接步骤仍可见；重启保持层级）；真实 DSH 集成；GUI 走查。

**验收**：AT-07；G2 签署。

### M11-B-6 / P0：C-4 S4 / G2 验证

**要求**：`test/runtime`（0.3 与 0.2.2）全量；`packages/app` 全量；工具面快照（工具数与名单显式记录，确认 `team_task_*`/`goal` 等模型可见性）；双写守卫；CAS；冷会话；`/capabilities` 与 `exposed`；G2 报告。

**验收**：G2 达成；证据入库。

---

## 5. M11-C：多 Agent 工作台（M10-F/G/H，G2 后）

> **G2 前不开发任何 M10-F/G/H 视图**。所有数据必须来自真实运行时（M11-B 的实例/事件/投影），前端不得自行拼日志；未知值不伪造。

### M11-C-1 / P0：M10-F-1 Agent Tree 与 DAG 同源

- 节点=步骤、连线=`dependsOn`、泳道=Agent；并行、关键路径、失败影响范围、阻塞原因。
- 大规模节点虚拟化与增量更新；与 Task Plan Dock/Card 联动。
- 验收：AT-09（从阻塞步骤进入对应 Agent/工具调用/失败尝试，返回保留选中项）；性能/虚拟化测试。

### M11-C-2 / P0：M10-F-2 Inspector

- 后端按 Agent Session / Turn / Tool Call / Attempt 提供真实事件查询（`sessionQuery`/`readEvent`/`traceSession` 等）；前端不得自行拼日志。
- 详情：身份与模型、当前目标、执行状态与等待原因、对话过程、工具调用（时间线、参数摘要、结果）、错误、Checkpoint、Evidence、每次 Attempt。
- 验收：AT-09；真实 DSH 数据；未知值显示未知。

### M11-C-3 / P0：M10-F-3 协作事件时间线

- Goal/Plan 创建、Agent 启动、委派、接收、工具执行、Checkpoint、完成、回传、Evidence、验收、失败重试、暂停恢复。
- 按 Agent/步骤/类型筛选；事件游标；断线重连不丢不重（与 `Last-Event-ID`/SSE 机制一致）。
- 验收：AT-09；游标/重连测试。

### M11-C-4 / P0：M10-F-4 四视图布局

- 保留左侧导航与会话列表、中间对话与轻量 Dock、右侧可展开详情区（Agent / DAG / 时间线 / 交付物四视图）。
- 关闭后保留原会话、所选计划与滚动位置；选中项跨视图保留。
- 验收：AT-09；GUI 走查。

### M11-C-5 / P0：M10-G 交付与验收中心

- **G-1 交付物**：文件、原型预览、图片、源码包、ZIP；文件版本；关联 Agent/步骤/尝试。
- **G-2 自动验收**：UI 一致性检查；分别列出设计规范、功能完整性、交互状态覆盖与未通过项；不得只显示「已完成」。
- **G-3 人工签收**：操作者、依据、时间、处置结果；文件变化时标明旧验收对应版本；新旧版本证据与签收不混用。
- **G-4 合并入口**：与 M10-0-5 副作用处置、needs-operator 聚合为同一处置中心。
- 验收：AT-10；版本隔离测试；GUI 走查。

### M11-C-6 / P0：M10-H 用量统计与全局任务中心

- **H-1 用量与耗时**：Input/Output/Cached/Reasoning、实际 Cost、启动/运行/等待时间、TTFT、工具耗时、任务成功/重试数、验收通过率；按 Agent 与 Goal 双层汇总；缺失 usage 显示「未知」，不得推算；重试/恢复/模型切换可追溯。
- **H-2 全局任务中心**：三层结构（当前会话 Dock / 当前项目 Task Center / 全局 Goal 总览）；搜索、筛选、排序、失败与待确认聚合、历史归档、批量操作；复用现有会话与任务中心，不另建聊天界面；重复点击只产生一次动作。
- 验收：AT-11；未知不伪造；跨项目/重启后仍可定位。

### M11-C-7 / P0：工作台验收

- AT-07（M11-B 已验）/ AT-09 / AT-10 / AT-11；GUI 全路径走查；性能（大规模节点、长会话）；真实 DSH 数据；账本更新。

---

## 6. M11-D：发布前收口（G4）

### M11-D-1 / P0：R-94（soak DOWNGRADE）

- 现状：8 完整小时；DSH 中位 584.1→1433.6 MB（×2.454）；峰值比 1.688 > 1.25；+4.04 MB/千 turn；我们的 `OCTO_COMPACTION_POLICY`（thresholdRatio 0.85 / retainRatio 0.25）会放大压缩后历史。
- 要求：改用 `retainTokens` 绝对预算或等效策略；用可触发压缩的 stub 重跑 8h soak；或由产品显式接受 DOWNGRADE 并登记 release blocker。更新 R-56/R-94/TEST_MATRIX。

**验收**：soak 重测结论；R-94 关闭或明确接受；账本更新。

### M11-D-2 / P0：R-58 DMG、签名、Windows

- 标准 electron-builder DMG 仍失败（errno 28）；hdiutil 兜底可用；**0.3 最新代码 DMG 未产出**。
- 要求：修复卷尺寸或固化 hdiutil 兜底到发布脚本；产出 0.3 最新 DMG 并挂载验证；签名/公证按用户决定（此前豁免，正式发布需重裁）；Windows 按范围（未提交文档已删 Windows/Intel，需确认）。
- 验收：DMG 产物 + 挂载验证 + 哈希；签名/Windows 范围记录。

### M11-D-3 / P0：CI 实跑

- `test.yml` / `publish.yml` 从未实跑；`dsh-runtime` / `verify-packaged` 依赖仓库变量 `OCTO_DSH_SOURCE` / `OCTO_DSH_NODE_BIN`；ledger job 在干净检出因任务书未跟踪会失败。
- 要求：配置变量；实跑两 workflow；确保缺 DSH 时 fail 而非 skip；ledger job 通过；发布产物与校验产物一致。

**验收**：CI 运行链接；job 结果；变量配置记录。

### M11-D-4 / P0：M10-J-3 / AT-12 脱敏副本

- 已授权但缺输入；要求提供脱敏数据库/会话副本，执行会话/消息/附件/任务/映射对账与回滚（AT-12）；记录差异与回滚证据。

**验收**：AT-12；对账/回滚报告；账本更新。

### M11-D-5 / P0：0.3 真实 provider / AT-24

- 重跑 `verify-delegation-provider`（带断言，不得恒 exit 0）；模型矩阵（DeepSeek/GLM/其他，含 reasoning/自定义 model/流式/长上下文/工具/子 Agent 委派/额度与网络错误）；TTFT/端到端延迟；真实额度/限流记录。
- 验收：AT-24 真实 provider 路径；性能/延迟数据；证据入库。

### M11-D-6 / P0：最终全量回归与重签

- 最终 SHA 上：runtime 0.3/0.2.2、server 双口径、app、desktop、typecheck、0.3 打包、GUI 全路径、CDP；记录命令/结果/退出码/SHA/artifact hash。
- 重签 `RELEASE_CHECKLIST` / `FINAL_ACCEPTANCE` / `AT_CHECKLIST` / `DOD_STATUS`；`FINAL_ACCEPTANCE` 不再写「未推送/未合入」的过期表述。

**验收**：全部证据与重签完成；无未解释失败。

### M11-D-7 / P0：发布范围与授权

- 合入 `dev`、打 tag、发布、签名/公证、Windows 范围均需用户显式授权；记录授权与最终 SHA。
- 未授权时停在「可发布」状态，输出发布计划与阻塞清单。

**验收**：授权记录；发布/不发布结论。

---

## 7. M11-E：账本与治理（全程）

1. **M11-E-1**：每批随做随清四向核对（任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本）；M10 与 M11 审计脚本均 exit 0。
2. **M11-E-2**：每批记录：红→绿命令/退出码、测试数字、SHA、未执行/BLOCKED、新决策点、风险。
3. **M11-E-3**：新决策点先登记 `DECISIONS_PENDING.md` 再实施；风险登记更新状态；不得静默改口径。
4. **M11-E-4**：维护「未执行 / BLOCKED」清单，不以推断代替证据。
5. **M11-E-5**：提交说明含批次、条目、证据；批次索引与提交索引完整。

**验收**：全程审计 exit 0；无静默漏登；账本与代码一致。

---

## 8. 测试与证据要求

### 8.1 命令与基线（`packages/opencode` 等包目录内运行）

```bash
# 真实 DSH（0.3 与 0.2.2 各跑）
OCTO_DSH_BIN=… OCTO_NODE_BIN=… OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 \
  bunx --bun bun@1.3.13 test test/runtime --timeout 300000

# server（DSH 与 in-tree）
# packages/app 全量
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp --timeout 300000

# desktop
bunx --bun bun@1.3.13 test --timeout 300000

# typecheck（各包目录）
bun typecheck

# SDK 重新生成
./packages/sdk/js/script/build.ts
```

**基线（`e747a2f3f` / §43）**：runtime 0.3 & 0.2.2 = 643/9/0；desktop = 320/0；app = 2054/278/3；typecheck exit 0；`test/server` DSH = 310/1/11（需重跑）；in-tree = 316/1/5（需重跑）；打包 `PACKAGED_RUNTIME ok`（需重打包）。

### 8.2 先红后绿

每条修复先复核行号/结论，写复现测试确认红 → 修 → 跑相邻套件；不删测试、不降低断言、不把 skip 当通过。

### 8.3 禁止项

- 不得把 skip / `test.failing` / 旧证据当作通过；未执行必须标 BLOCKED。
- 不得用推断代替实测；不得伪造未知值（冷会话/缺失 usage）。
- 不得单侧覆盖安全/正确性资产（附录 D）。
- 不得在未授权时合入 dev / 推送 / 发布 / 签名。

### 8.4 GUI / CDP

- CDP（`127.0.0.1:9222`）可用于截图、DOM 读取、交互驱动；主进程改动必须重打包后验证。
- 必查：AT-13 全路径、AT-23/AT-26 英文、AT-27 双页、D-SEC-2、D-SEC-1① 受影响面 B/C/F/H、C-1 四入口、D12 终端、D-SEC-4 预览沙箱、D-SEC-5/6 文件/外链/目录授权、dev 集成后的 model-status/Memory/fork。

### 8.5 打包/发布证据

- 记录 0.3 版本、Node 版本、7 插件、无 `octo-task-bridge`、DMG 产物哈希、挂载验证、`PACKAGED_RUNTIME` 输出。
- CI 记录运行链接、变量配置、job 结果、artifact hash。

### 8.6 测试口径表（M11 完成时填写）

| 套件 | 命令 | 结果 | SHA/时间 |
| --- | --- | --- | --- |
| runtime 0.3 | | | |
| runtime 0.2.2 | | | |
| server DSH | | | |
| server in-tree | | | |
| app | | | |
| desktop | | | |
| typecheck | | | |
| 打包 | | | |
| GUI | | | |

---

## 9. 明确不做 / 延期

- **不合入 `dev`、不推送、不灰度、不打 tag、不发布、不签名**：需用户显式授权；试合并 ≠ 正式集成。
- **会话搜索**：D6 已确认不做；保持「明确不做」登记。
- **分享**：dev 自身默认隐藏、需 `uiplusToken`、内网上传；建议明确不做（保留字段/删除由维护者定）。
- **个人助手（PA）**：默认关闭；`get-mac-address` IPC 隐私评审；若要启用单列里程碑。
- **Studio**：保持 in-tree；本轮只做 dev 集成与产品回归，不重写底座。
- **DSH 实验性能力**（插件市场、浏览器侧栏、worktree、LiveShare、语音、推理翻译、Ralph、统计页等）：不在 M11 范围；按 D6 候选择要。
- **R-92 / R-93 性能预算**：按既有决定不优化；R-94 按 M11-D-1 处理。
- **不删除 OctoAgent 自有产品面**去对齐 DSH 原生 UI。
- **M10-C-3 的 MCP OAuth / cwd 切换 / 会话搜索**：按既有裁决不接线（D-C3-1/2/3 记录）。
- **升级期间不做与 M11 无关的大重构**。

---

## 10. 决策点

### 10.1 已确认（沿用，M11 不重开）

- D1 升级 DSH 0.3.0-rc.2；D2 工作台建在 DSH 原生；D3 合入判断与工作台验收分离。
- D-12①、D-12-1①；D-SEC-1①、D-SEC-2①、D-SEC-3②、D-SEC-4①+②、D-SEC-5①、D-SEC-6（6-1/2/3）、D-SEC-6-4①；R-153；D17；D-CORS-1；D-AT08-1①；D6（不做会话搜索）；D12①；D12-1①；D-I4-1③；D-TM-1/2/3/4；M10-I-4（仅试合并）；M10-J-3（授权，缺输入）；推送授权（仅分支）；GUI 本机 CDP 自测。
- 约束：不采用 `dsh-sdk-preset`；不启用 `dsh-session-persistence-sqlite`；`tool-fs.applyPatch=false`；action-cards/推荐/`tool-cordis` disabled；`startupWaitMs` 不设置。

### 10.2 待裁决（M11 必须处理）

| 编号 | 问题 | 建议 | 阻塞 |
| --- | --- | --- | --- |
| D-SEC-6-5 | R-166 持久登记渲染进程可控目录 | ①+② | R-166 |
| R-164（无编号） | `local:` 全盘读 | 限制在工作区根；或先严格沙箱 | R-164 |
| D-SEC-5-1 | open-link 本地路径 | ① 接受或 ③ open-path 白名单 | 产品行为 |
| D-SEC-6-6 | list-directory 纳入工作区根 | ① 纳入 | 口径一致 |
| D-SEC-1-1 | 非鉴权域埋点/S3 上传 CORS | 上传必须纳入；埋点临时+长期服务端 CORS | S3 上传 |
| D-SEC-4-1 | 7 处无 sandbox iframe | ① 一并严格 | R-159 |
| D-SEC-4-2 | `OWN_AI_SANDBOX` 严格化 | GUI 回归 F 后执行 | R-159 K |
| D-C4-1…4 | 步骤状态 overlay / octo_plan_* 薄包装或下线 / plan-Team 关系 / apply_patch | 见 §4 M11-B-1 | C-4 S2 |
| D-I4-2/3/4 | sync.tsx 合并策略 / 冲突顺序 / instance-store | 见 §3 M11-A-2 | dev 集成 |
| D-I5-1/2 | model-status 引入与默认探测 / dialog-memory | 先修 T1/T4 或接受；采集点迁 DSH；memory 随 dev 但回归 | dev 集成 |
| D-TM-1 连带 | 若采纳 dev SSE，`event-replay.ts` 是否恢复；`event-buffer.ts` 去留；D-I4-4 修正 | 与 D-I4-4 一起裁决 | dev 集成 |
| D13 / R-119 | `exec.callId` 是否转发（副作用幂等键） | 转发 `ToolExecutionInput.callId` | AT-06 |
| D05 | `needs-operator` 是否后端持久化 | 产品决定；若持久化需 API/存储/跨会话 | AT-17/AT-11 |
| D14 | 定时任务去标题前缀与旧测试语义 | 后端补 sessionID/事件；调整旧断言需产品确认 | D-6 |
| D4/D5/D7/D8/D9/D10/D11 | 任务书 §16 其余决策 | 按 M10 建议执行并记录 | 部分产品口径 |
| D14/D15/D16/D-DRIFT-1/D-C3-1/2/D-C6-1 | 旧编号决策（去标题前缀 / 工具 / 漂移 / OAuth / cwd） | 逐条确认 | 部分 |
| R-94 处置 | 修复压缩策略重测 vs 显式接受 DOWNGRADE | 建议修复并重测 | 发布 |
| 发布范围 | 合入 dev / tag / 发布 / 签名 / Windows | 需用户显式授权 | G4 |
| 正式集成 | 是否授权把 dev 合入本分支/合入 dev | 需用户显式授权 | G1 |

**纪律**：未答复前按建议执行并记录；新决策点先登记再实施；不得静默改口径。

---

## 11. 完成定义（DoD）

- [ ] **M11-0 全部 P0 完成并单独签收**：安全裁决/修复、D12、AT-23、R-165、D-AT08-1、session-resolve、C-1/insight、复验/重打包、M10-B 遗留、账本。
- [ ] **安全残留清零**：R-166、R-164、R-163 残留、R-165、R-159 K/面 G、D-SEC-1-1/D-SEC-6-6/D-SEC-4-1/2 均有决定 + 实现或明确接受。
- [ ] **UI 合入项**：D12 终端实机可用；英文界面无中文泄漏；`/make` 与 `/insight` 按口径覆盖；C-1 四入口一致；D-AT08-1；C-6/C-2 可达面。
- [ ] **复验**：最终 SHA 上 `test/server` 双口径、runtime 0.3/0.2.2、app、desktop、typecheck、0.3 打包、CDP GUI 全路径；无未解释失败。
- [ ] **dev 集成**：试合并重跑；决策落地；冲突解决；不可回退清单逐项保留；全量 + dev 新测试通过；UI_PARITY 实机回填。
- [ ] **C-4**：S1–S4 完成（含 14:24 起在飞 S1 实现的复核/收口/提交）；单一事实源、双写守卫、CAS、冷会话 `live:false`、`failure` 透出、工具面收敛。
- [ ] **M10-E（G2）**：实例模型、数据源、拓扑改造、重启恢复、原生映射；AT-07 达成。
- [ ] **M10-F/G/H**：四视图/Inspector/时间线/交付验收/用量/全局任务中心；AT-09/10/11 达成。
- [ ] **发布**：R-94、DMG、CI、J-3、真实 provider、AT-13/24、最终重签、artifact hash。
- [ ] **账本**：M10/M11 四向审计 exit 0；任务书入库；DOD/RELEASE/FINAL/AT/RISK/PROGRESS/README/DECISIONS 一致；无静默漏登。
- [ ] **决策**：所有决策有答复或按建议执行记录；新决策先登记；不静默改口径。
- [ ] **未满足以上任一项时不得宣称 DONE**。

---

## 12. 给开发 Agent 的执行提示词（goal 启动文本）

> 用途：作为长程 goal 的 objective 或开发 Agent 的启动提示词；配套任务书为本文件。

```text
在 exp/harness-base-switch 分支（起点 HEAD 0e1196a99；产品代码 e747a2f3f）上，严格按
docs/goal/OctoAgent_DSH_M11合入收口与多Agent工作台任务书_20261219.md 推进 M11：
先完成 M11-0 合入前收口（安全残留、D12 终端、AT-23 英文、C-1/insight、D-AT08-1、
session-resolve、R-165、复验/重打包、M10-B 遗留、账本），再完成 M11-A dev 集成
（试合并→决策→冲突→全量），再完成 M11-B（M10-C-4 去重 + M10-E Agent Instance，
G2），再完成 M11-C（M10-F/G/H 工作台，AT-09/10/11），最后 M11-D 发布收口；
M11-E 账本随做随清。未满足 DoD 不得宣称 DONE。

硬约束：
- 不合入 dev、不推送、不打 tag、不发布、不签名（除非用户显式授权）；
- 先红后绿；不删测试、不降低断言、不把 skip 当通过；
- 安全优先；未裁决安全项先提出并停下相关项；
- 单一事实源、禁止双写；未知不伪造（冷会话 live:false）；
- dev 集成时保护本分支安全/正确性资产，不得单侧覆盖；
- 不删自有产品面；Studio 保持 in-tree；
- 每条结论附命令/文件:行证据；未执行标 BLOCKED。

已确认决策：D1 升级 0.3.0-rc.2；D2 工作台建在 DSH 原生；D3 合入与工作台验收分离；
D-12①/D-12-1①、D-SEC-1①/2①/3②/4①+②/5①/6(6-1/2/3)/6-4①、D-AT08-1①、D6（不做
会话搜索）、D12①、D12-1①、D-I4-1③、D-TM-1/2/3/4、M10-I-4（仅试合并）、M10-J-3（授权）。

待裁决：D-SEC-6-5、R-164、D-SEC-5-1、D-SEC-6-6、D-SEC-1-1、D-SEC-4-1/2、D-C4-1…4、
D-I4-2/3/4、D-I5-1/2、D-TM-1 连带、D13/R-119、D05、D14、R-94 处置、发布/集成授权。
未答复前按任务书 §10 建议执行并记录。

首个里程碑：M11-0-1 安全裁决包 → M11-0-2 R-166 → M11-0-6 D12 → M11-0-7 AT-23 →
M11-0-14 复验/重打包 → M11-0-16 账本；同时并行 M11-B-1/B-2（C-4 S1）。
```

---

## 13. 索引

| 想知道 | 看这里 |
| --- | --- |
| M10 完成情况 / 遗留 | `docs/goal/deepseek-harness-migration/m10/DOD_STATUS.md`、`README.md`、`REMAINING_WORK.md` |
| M10 待裁决 | `docs/goal/deepseek-harness-migration/m10/DECISIONS_PENDING.md` |
| AT 逐项证据 | `docs/goal/deepseek-harness-migration/m10/AT_CHECKLIST.md` |
| C-4 去重设计 | `docs/goal/deepseek-harness-migration/m10/M10-C-4_plan.md` |
| M10-E…H 路线 | `docs/goal/deepseek-harness-migration/m10/M10-E-H_plan.md` |
| D12 终端计划 | `docs/goal/deepseek-harness-migration/m10/M10-D12_plan.md` |
| GUI 自测 | `docs/goal/deepseek-harness-migration/m10/M10-GUI_self-test.md` |
| 试合并 | `docs/goal/deepseek-harness-migration/m10/M10-I-4_trial-merge.md` |
| 安全残留 | `docs/goal/deepseek-harness-migration/m10/M10-SEC-*.md`、`RISK_REGISTER.md` |
| 测试证据 | `docs/goal/deepseek-harness-migration/TEST_MATRIX.md`、`TEST_REPORT.md` |
| 发布验收 | `docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md`、`FINAL_ACCEPTANCE.md` |
| 与 dev 差异 | `docs/goal/deepseek-harness-migration/UI_PARITY.md` |
| 分支评审 | `docs/review/exp-harness-base-switch_分支评审与下一步计划_20261218.md` |
| M10 任务书 | `docs/goal/OctoAgent_DSH_M10合入前复核与多Agent工作台任务书_20261218.md` |
| 账本审计脚本 | `docs/goal/deepseek-harness-migration/scripts/m10-fourway-check.py`（M11 建议新增/扩展） |

---

## 附录 A：基线事实（2026-12-19 只读盘点）

### A.1 提交/分支

- 分支 `exp/harness-base-switch`，HEAD `0e1196a99`（docs-only 第一百三十九批）。
- 产品代码最后提交 `e747a2f3f`（第一百三十七批，M10-C-1）；之后 `fe70fd851`、`d2abfa9a5`、`2ea2925da`、`0e1196a99` 均 docs-only。
- `origin/dev` = `876429e37`；ahead 472 / behind 226；`HEAD...origin/dev` 416 文件；两侧重叠 85 文件；`src/runtime` 0 冲突。
- 工作区（截至 14:01 盘点）：1 个 modified docs（`OctoAgent_DSH_生产交付长程任务书_20261216.md` 删 Windows/Intel）、6 个 untracked docs、`packages/desktop/resources/.icons-cache.json`；产品代码无未提交改动。**14:24 起出现 C-4 S1 未提交在飞实现**（`packages/octo-runtime/index.js`、`packages/opencode/src/runtime/{control,session-view}.ts`、`server/routes/instance/{runtime,httpapi/groups/runtime,httpapi/handlers/runtime}.ts`、`m10-experimental-runtime-gate.test.ts`、`service.integration.test.ts` 及新增 `m10-c4-s1-read-bridge.test.ts`）；本任务书未验证其正确性。

### A.2 测试/构建/打包证据

| 套件 | 结果 | 证据/状态 |
| --- | --- | --- |
| `test/runtime` 0.3 / 0.2.2 | 643 / 9 / 0（652/94，exit 0） | ✅ 覆盖 `e747a2f3f`（§43） |
| `packages/desktop` | 320 / 0（798 expect / 31 文件） | ✅ |
| `packages/app` 全量 | 2054 / 278 / 3 | ✅ fail/errors 与基线一致 |
| typecheck | opencode/app/desktop exit 0 | ✅ §43；本次另跑 opencode exit 0（本地 bun 1.3.14 ≠ pin 1.3.13） |
| `test/server` DSH | 310 / 1 / 11 | ❌ 早于第 132–137 批，需重跑 |
| `test/server` in-tree | 316 / 1 / 5 | ❌ 更早，需重跑 |
| 0.3 打包 | `PACKAGED_RUNTIME ok`（7 插件、无 `octo-task-bridge`） | ❌ 早于第 132–137 批，需重打包 |
| GUI | CDP 首次启动（AT-13 首次启动达成）；旧主进程包 | ❌ 需重打包后全路径 |
| 0.3 DMG | 未产出；现有为旧产物 | ❌ |
| 8h soak | DOWNGRADE（R-94） | 发布阻断 |
| 真实 provider / AT-24 | 未在 0.3 上做 | ❌ |

### A.3 DoD 状态（账本口径）

- 达成 5：#1、#2、#3、#5、#9（**#9 实际应降为部分**）。
- 部分 4：#4、#6、#8、#10。
- 未执行 1：#7（M10-E…H）。
- 审计：四向脚本 exit 1（139 批未落账）；DOD 行 8 损坏；任务书未跟踪。

### A.4 本次新发现

- `session-resolve` header 形状 bug；R-166 第 8 个处理器（`download-resource-to-temp`）；C-4 S1 基线无代码（14:24 起有未提交在飞实现）；D-AT08-1 未实施；C-6 宿主 `exposed` 未声明；`jobController` 未挂载；`agentTeams` 默认关闭；M10-B-5 打包源未固化；账本漂移。

---

## 附录 B：UI 能力现状与缺口清单

### B.1 已有

- `/make`：Task Plan Dock/Card/Topology、提交收据状态条、子会话恢复失败 toast/重试、会话加载错误态（spinner 分支）、上下文用量/压缩、定时任务入口、模型/推理档位、DSH 日志导出。
- `/insight`：C-1 会话信息弹窗（用量/大纲/变更）、日志导出、会话加载错误态（两分支）、上下文用量、定时任务、模型/推理档位。
- 标题栏：文件传输任务中心（非 Agent 任务中心）。
- 其他：事件流告警/Last-Event-ID/离线提示；定时任务 hook 单例/去抖/错误信号；C-2 sharePreview 说明与显示层提示；a11y/i18n（en/zh）覆盖任务中心/收据。

### B.2 缺失/未接线（按优先级）

**P0（合入前）**：
- D12 终端面板未接通（零消费方/Provider 未挂/命令零消费/桌面菜单空转）。
- AT-23 英文泄漏（`formatElapsed` 中文单位；文件传输/上下文用量/定时任务/C-1/错误 toast/eventStream 未 i18n；16 locale 无 `task.*`）。
- `/insight` 无 Task Plan Dock/收据/子会话恢复提示；`/make` 无 C-1 会话信息入口。
- C-1 四入口硬编码中文、无组件测试、diff 空态与 C-2 不一致、无工具 turn 无摘要。
- D-AT08-1① 未实施；C-6 `exposed` 未声明；C-2 可达面仅在 legacy；能力判定靠 slug。

**P1（工作台前置/体验）**：
- 全局任务中心缺失（只有会话 Dock + 文件传输标题栏）；无三层结构/搜索/筛选/排序/失败聚合/归档/批量/跨会话 needs-operator（AT-11）。
- M10-E 实例模型/树未开发；AgentTopology 仍是 M8 版（按 agent 名兜底、过滤无步骤 owner、无 waiting/blocked/lost、同名不分离、重启不恢复）。
- M10-F 四视图/Inspector/时间线未开发；M10-G 交付验收中心未开发；M10-H 用量统计仅 C-1 最小集。
- D-6 去标题前缀/错误态；D-9 剩余；D-10 `listProjections`；D-2/D-4 目视；D-5 页面测试。
- C-1 S3 性能；实时 diff UI；大纲跳转稳健性。

**P2（dev 对齐/后续）**：
- 模型状态整套 UI 缺失（T1/T4 未关；DSH 漏采；默认 60s 外发探测待裁决）。
- Memory 侧栏入口+弹窗+手动增改缺失（当前仅设置页列表）。
- Design fork/接续自、个人助手（默认关）、Studio 新能力、定时任务 dev 改进、`@` 虚拟化、递归索引可配置、markdown 懒渲染。
- 会话搜索（D6 不做）、分享（默认不做）、worktree/PR、统计页、语音、插件/连接器页（范围外/D6）。

### B.3 与 AT 对应

- AT-07/09/10/11 未执行；AT-13 仅首次启动；AT-17/18/23 单测口径且存在 `/insight`、英文泄漏、make 空态分支缺口；AT-12 BLOCKED；AT-24 实机未做；AT-21 真实双宿主未跑。

---

## 附录 C：安全残留与风险

| 风险 | 等级 | 状态 | 证据/动作 |
| --- | --- | --- | --- |
| R-166 | 高 | 未修（实际 8 处理器） | `ipc.ts:721,763,796,831,868,908,953,1006`；`download-resource-to-temp` URL 未校验 → M11-0-2 |
| R-164 | 高 | 未修 | `windows.ts:417-445`；`local:` 全盘读 → M11-0-3 |
| R-163 | 高 | 部分已修 | 残留 `export-zip`/`html-to-pdf`/`run-pixso-build`/`list-directory` → M11-0-4 |
| R-165 | 中 | 未修 | DSH 模式 6 条 server 缺口；先 `studio_mode`/`studio_creation_id` → M11-0-5 |
| R-159 | 高（已修代码） | 残留 K + 面 G | `OWN_AI_SANDBOX` 宽松；7 处无 sandbox iframe → M11-0-4 |
| R-157 | 高（已修代码） | GUI 端到端未验 | D-SEC-2 401/200 → M11-0-14 |
| R-155/156 | 高（已修代码） | 受影响面 B/C/F/H 未回归 | → M11-0-14 |
| R-160/161/162 | 中/低-中（已修） | Windows/WSL 未验；D-SEC-5-1 行为变化 | → M11-0-1/14 |
| R-94 | 高 | DOWNGRADE（发布阻断） | soak；压缩策略 → M11-D-1 |
| R-58 | 中 | DMG 标准路径失败 | hdiutil 兜底 → M11-D-2 |
| R-165/Studio | 中 | DSH 画布丢 `studio_mode`/幂等键 | → M11-0-5 |
| R-119/D13 | 中 | `exec.callId` 未转发 | → M11-0-13 |
| R-125 | 中 | dev 6 条编译/语义冲突 | → M11-A |
| R-143/R-144 | 中 | `exposed` 未声明；能力判定靠 slug | → M11-0-11 |
| R-153 | 中 | UI_PARITY 实机走查未做 | → M11-A-6 |
| R-166/D-SEC-6-5 等 | 待裁决 | 未进 DECISIONS_PENDING | → M11-0-1/16 |

---

## 附录 D：dev 集成冲突与不可回退清单

### D.1 试合并现状

- 旧报告：`af2083df2` vs `876429e37` → 30 文件 / 100 块；`src/runtime` 0 冲突。
- 当前 HEAD 已多 12 提交（含 C-1、D-SEC-1/4、D-SEC-5/6-4），**7 个重叠文件**受影响：`session-context-menu.tsx`、`conversation-header.tsx`、`result-viewer/index.tsx`、`desktop/src/main/ipc.ts`、`windows.ts`、`httpapi/handlers/session.ts`、`instance/session.ts`。
- 旧 30 文件（供参考）：`bun.lock`、`schedule-content.tsx`、`schedule-create-dialog(.test).tsx`、`schedule-sidebar-section.test.tsx`、`global-sdk.tsx`、`global-sync.tsx`、`sync.tsx`、`use-schedule-sessions.ts`、`insight-turn.tsx`、`make/index.tsx`、`child-session-restore.ts`、`long-task.ts`、`perf-log.ts`、`desktop/src/main/ipc.ts`、`config/config.ts`、`schedule/schedule.ts`、`schedule/worker.ts`、`server/routes/global.ts`、`instance/{artifact,artifact-shared,schedule,session}.ts`、`httpapi/handlers/{artifact,global,session}.ts`、`httpapi/server.ts`、`instance/index.ts`、`test/server/httpapi-bridge.test.ts`、`sdk/types.gen.ts`。

### D.2 不可回退（保护清单）

- `preview-sandbox`（D-SEC-4）
- `window-cors` / `webSecurity:true` / 无 `webviewTag`（D-SEC-1）
- `list-directory` 授权 / `ipc-file-guard` / `ipc-path-guards` / `ipc-process-guard` / `workspace-roots`（M9-27、D-SEC-5/6）
- `opencode-host`（R-154）
- `message-order`（DSH UUID 排序）
- `session-load-error`（M10-0-6）
- `submit-receipt` / `agent-task-center`
- `event-stream` / `reconnect-resync`
- `child-session-restore` 增强
- `use-schedule-sessions` 增强
- `message-part` 流式节流
- `local.tsx` 模型 ID `/` 处理

### D.3 dev 独有/新功能（按决策引入）

- `util/perf.ts`（11 importers，gate 决策）
- `server/event-replay.ts`（8 importers，与 D-TM-1/D-I4-4 联动）
- `memory/config-reload.ts`、`provider/recent-model.ts`、`core/src/util/file-attachments.ts`、`OCTO_DISABLE_MODEL_STATUS`
- model-status 全栈（17 服务端 + 6 前端；T1/T4 未关；DSH 采集点）
- `dialog-memory` + 手动增改 API
- Design fork/接续自（依赖 runtime `title`）
- Studio 26 个新文件/77 文件差异、个人助手（默认关）、定时任务改进、`@` 虚拟化、递归索引可配置、markdown 懒渲染、renderer-media、persist 去抖、log 有界
- 生成物：SDK 重新生成、`bun.lock` 重装

---

## 附录 E：AT 清单现状与 M11 补充验收

### E.1 现状（M10）

- 达成 14：AT-01/02/03/04/05/14/15/16/17/18/19/20/22/23（其中 17/18/23 为单测口径；18 已两页接线但 make 空态分支未包；23 有英文泄漏）。
- 部分 4：AT-06（副作用人工入口/幂等键）、AT-08（plans 上界/AT-08 大列表）、AT-13（仅首次启动）、AT-21（真实双宿主未跑）。
- 未执行 6：AT-07、AT-09、AT-10、AT-11、AT-12（缺脱敏副本）、AT-24（实机/真实 provider）。
- 0.3 重跑：AT-01/02/03/04/05/14/15/16/19/20/22 通过；AT-17/18/23 无回归；AT-06/08/21 部分；AT-13 首次启动；AT-24 自动化覆盖；AT-12 BLOCKED。

### E.2 M11 补充验收

- **AT-25 终端面板实机**：打开/新建/关闭/拖拽/尺寸/断线重连；`/pty` ticket+origin；桌面菜单/快捷键生效。
- **AT-26 英文界面零中文泄漏**：任务中心/收据/计划/文件传输/上下文用量/定时任务/C-1 弹窗/错误 toast；运行中步骤显示 `Running for 5 s` 而非 `5 秒`。
- **AT-27 双会话面一致性**：`/make` 与 `/insight` 按口径具备计划 Dock/收据/C-1 入口；无遗漏面。
- **AT-28 安全残留回归**：R-166（渲染进程目录不持久登记、后续越权读写被拒）、R-164（`local:` 根外拒绝）、R-163 残留（export-zip/html-to-pdf/run-pixso-build）、R-165（Studio 画布模式/幂等键）、R-159（严格沙箱/OWN_AI）。
- **AT-29 dev 集成回归**：model-status 圆点/刷新/SSE、Memory 弹窗/增改、fork 标题、CORS 头集合、SSE 断线续传、`list-directory` 授权、`preview-sandbox`、`message-order`。
- **AT-30 去重单一事实源**：写 `team/task` 后 plan 表不独立变更；CAS 冲突处理；冷会话 `live:false`；`TeamProjection.failure` 透出；工具面收敛（记录工具数与名单）。
- 复跑/重签：AT-07/09/10/11/12/13/17/18/21/23/24 在 M11 最终 SHA 上重跑或重签。

---

## 附录 F：账本漂移与修正清单

| 问题 | 现状 | 修正 |
| --- | --- | --- |
| 四向审计 exit 1 | `第一百三十九批` 未落账 | 补登 PROGRESS/README 批次索引 |
| DOD 第 8 行损坏 | 仅 3 列、未闭合；J-1/J-3 落在表外 | 重写该行/表格 |
| DOD #9 过度声明 | 写「达成（随做随清）」但审计 exit 1、多份账本过期 | 降为「部分」并修账本 |
| DOD #10 登记声明不实 | 新决策点未进 `DECISIONS_PENDING` | 补登 |
| R-166 行缺状态列 | 仅 6 列 | 补状态列 |
| R-115/R-153 过期 | R-115 仍写 G3 阻断；R-153 仍写无 GUI | 更新 |
| PROGRESS 头部/README 顶部 | 仍写 M10-B 待裁决、C-1 推迟、D-8 待裁决等 | 刷新 |
| RELEASE §14 / FINAL_ACCEPTANCE | 旧数字/旧状态；FINAL 仍写未推送 | 刷新/重签 |
| AT 主表 | 未随 0.3 重跑/CDP 自测更新 | 重签 |
| M10 任务书未跟踪 | 干净检出 CI ledger 会失败 | 入库 |
| `.icons-cache.json` 未忽略 | 生成物污染工作区 | 加 `.gitignore` |
| 修改的 docs | 删 Windows/Intel 范围未提交 | 确认并提交 |

---

**本任务书是 M11 的唯一执行口径；与 M10 任务书/账本冲突处，以本任务书 + 用户最新裁决为准，并回写账本。**
