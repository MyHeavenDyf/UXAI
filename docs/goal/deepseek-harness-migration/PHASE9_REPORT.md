# 阶段 9 报告：全面测试、性能与发布验收

**日期：** 2026-12-12（初版）～ 2026-12-14（第六轮整改）
**分支：** `exp/harness-base-switch`（已推送到 origin 同名分支；**未合并 `dev`、未打 tag、未签名发布**）

> **阅读顺序：** 本文件是逐轮验收日志。**最终状态以 §13 与 `FINAL_ACCEPTANCE.md` 为准**；§1–§12 是历史轮次记录，其中 §5/§6（第一轮）与 §12（第五轮）的「未完成/不得交付」结论已被后续轮次取代，保留以便追溯。
**验证主机：** macOS `Darwin 25.6.0` **x86_64**（Intel，非 arm64、非 Windows；R-33）
**运行脚本：** `~/dsh-spikes/phase9/run-all.sh`（顺序执行：构建 → opencode 分块回归 → 其他包 → 性能；日志 `~/dsh-spikes/phase9/run-all.log`）
**对比工具：** `~/dsh-spikes/phase9/compare-suites.ts`（按 `文件 :: 用例名` 对比基线 junit）

> 说明：阶段 8 期间并行跑两个 bun 套件曾导致一次 SIGABRT，因此阶段 9 全程**串行**执行。

## 1. 构建（发布链路）

| 项 | 结果 |
|---|---|
| `bun turbo build --continue`（仓库根） | **8 successful / 9 total**，唯一失败 `@opencode-ai/console-app#build` |
| 失败原因 | `src/routes/index.tsx:4` 仍 import 已在 `25f734e784` 删除的 `../asset/lander/opencode-min.mp4`（R-34） |
| 处置 | **D-047**：既有缺陷、与本分支无关；console-app 不在 CI 测试工作流与桌面发布链路；发布门禁按发布链路逐包构建，console-app 失败显式记录 |

证据：`~/dsh-spikes/phase9/build/turbo-build-continue.log`（`Tasks: 8 successful, 9 total` / `Failed: @opencode-ai/console-app#build`）。

## 2. opencode 分块全量回归（每目录独立进程）

| 项 | 基线（阶段 0） | 阶段 9 | 变化 |
|---|---|---|---|
| junit 覆盖的 chunk | 41 | 41（root chunk 见 §2.3） | — |
| 用例数 | 3383 | **3469**（+ root 21 = 3490） | **+86**（本分支新增 runtime / permission / server 测试） |
| 失败出现次数 | 142 | **138** | **−4** |

### 2.1 新增失败（2 项，均已单独复跑）

| 用例 | 单独运行 | 判定 |
|---|---|---|
| `test/server/httpapi-provider.test.ts :: matches legacy OAuth authorize response shapes` | **1 pass / 0 fail**（16.6s） | 已知不稳定用例（满载下偶发 30s 超时），非本分支回归 |
| `test/config/config.test.ts :: updates global config and omits empty shell key in jsonc` | **3/3 pass**（`-t` 过滤单独运行） | config chunk 整体不稳定：同一 chunk 三次运行的失败集合互不相同（7 / 8 / 7 个，且名单不同）；`git diff --stat origin/dev -- packages/opencode/src/config` **为空**（本分支未改 config 实现）→ 归类为 R-29「结果对运行形态敏感」 |

### 2.2 消失的基线失败（6 项）

- `test/server/httpapi-session.test.ts :: returns path validation details as 400 …`
- `test/server/httpapi-bridge.test.ts :: Studio board OpenAPI paths and parameters match both stacks`
- `test/server/httpapi-bridge.test.ts :: matches generated OpenAPI route parameters`
  → 阶段 2 双后端契约修复（D-024）的效果
- `test/mcp/oauth-browser.test.ts :: BrowserOpenFailed event is published when open() throws`
- `test/session/prompt.test.ts :: cancel interrupts loop queued behind shell`
- `test/session/prompt.test.ts :: interrupt propagates abort signal to read tool via file part (text/plain)`

### 2.3 root chunk（脚本配置问题，非回归）

阶段 9 的分块脚本派生自 `run-chunks.sh`，其 root 步骤把 **`test` 整个目录**作为目标 → 等于单进程全量运行 → **SIGABRT（exit 134）**、无 junit（R-26 已知现象）。基线的 `root.junit.xml`（21 用例）来自 `run-chunks2.sh`，它**显式列出根级文件**。按显式文件重跑：

```
bunx --bun bun@1.3.13 test --timeout 30000 test/permission-task.test.ts
→ 21 pass / 0 fail / 45 expect() calls（exit 0）
```

### 2.4 真实 DSH 集成（`OCTO_DSH_BIN` 门控，单独运行）

```
OCTO_DSH_BIN=…/dsh/lib/bin.js OCTO_TOOL_BRIDGE_TEST=1 \
  bunx --bun bun@1.3.13 test --timeout 240000 test/runtime
→ 82 pass / 8 skip / 0 fail（316 expect() calls，19 个文件）
```

覆盖：Adapter 契约、控制面、模型桥 / 工具桥 / MCP 桥 / agent 桥、profile 物化、压缩链路、Memory 物化、迁移与回滚、派生读模型、长程任务（plan / registry / 跨进程证据脚本）、**产品会话列表与消息视图（D-045）**、agent preset 委派（D-043）。

## 3. 其他包

| 包 | 阶段 9 | 基线 |
|---|---|---|
| core（全量） | 207 tests / **2 fail** | 207 / 2 |
| core（CI studio 子集） | 42 / 0 | 42 / 0 |
| ui（CI） | 32 / 0 | 32 / 0 |
| app（CI src） | 328 / 0 | 328 / 0 |
| app（voice CI） | 14 / 0 | 14 / 0 |
| app（studio CI） | 315 / 0 | 315 / 0 |
| desktop（raw） | **212 / 0** | 205 / 0（+7 = 新增 `runtime-env.test.ts`） |

证据：`~/dsh-spikes/phase9/other/summary.tsv`。

## 4. 性能（进程级，5 次冷启动；隔离的 XDG/DB）

| 指标 | 基线中位数 | 阶段 9 中位数 | 结论 |
|---|---|---|---|
| 冷启动到 ready | 5531 ms（3546–5654） | **3645 ms**（3438–6002） | 无退化 |
| ready 时 RSS | 468 MB | 475 MB | +1.6%，在基线区间内 |
| 会话操作后 RSS | 939 MB（最大 1209 MB） | 1065 MB（最大 1235 MB） | 中位数偏高但未超基线最大值，记为观察项 |

未执行（需要 provider 凭据或专用环境）：TTFT / token 吞吐 / 工具延迟、Electron E2E、压力测试、故障注入、跨后端 benchmark 对比。

## 4.1 构建副作用（已处置）

- **`bun.lock`**：构建过程中的 `bun install` 改写了 lock（新增 `packages/octo-*` 工作区条目，并裁剪 `@tauri-apps/*`、`@standard-community/*`、`opentui-spinner/@opentui/solid` 等**本机未安装的可选依赖**条目）。裁剪结果与平台相关，**不提交**，已 `git checkout -- bun.lock` 还原；lock 刷新需单独变更评审（否则可能影响 Windows/arm64 的可选依赖解析）。
- **生成 SDK**：`turbo build` 重新生成了 `packages/sdk/js/src/v2/gen/*`，差异为**纯新增**（阶段 8 的 `/experimental/runtime/*` 路由此前未进入已提交的生成物，R-35）。已按唯一受认可路径 `packages/sdk/js/script/build.ts` 复跑确认**两次生成结果一致**（本轮未出现 R-43 的顺序抖动），并提交（`7c7678229`）。

## 5. 未完成 / 阻塞项（第一轮记录，已被 §13 取代）

1. **Electron E2E**：本机无桌面运行条件，未执行（桌面单测 212 pass）。
2. **压力测试与故障注入**：未执行。
3. **含 provider 的 benchmark 对比**：未执行（无模型凭据）。
4. **R-34**：console-app 缺资源，需产品决策（D-047）。
5. **R-44 / R-45 / R-46 / R-47** 仍未关闭（端到端模型委派、plan 工具接线、分页与标准 prompt 路由、Studio/资产库）。
6. **R-26**：单进程全量仍会 SIGABRT；CI 需沿用分块运行方式。
7. 阶段 5 遗留：自研 `CompactionEngine`。

## 6. 结论（第一轮记录，已被 §13 取代）

> 以下为第一轮当时结论，**不再代表当前状态**。

**有条件通过（未达成「可发布版本」）**：发布链路构建通过（8/9，唯一失败为既有且已处置的 console-app）、分块全量回归无本分支引入的确定性失败（2 项新增失败均单独运行通过且与本分支改动无关）、其他包与基线一致、性能无退化。但任务书阶段 9 的 Electron E2E、压力测试、故障注入与含 provider 的 benchmark **未执行**，且 R-44/R-45/R-46/R-47 与阶段 5 的 CompactionEngine 仍未关闭——在这些项完成或由产品显式接受之前，**不应宣称可发布**。

## 7. 第二轮验收（2026-12-13，阶段 5/7/8 收口后）

脚本：`~/dsh-spikes/phase9/run-all2.sh`（构建）+ `~/dsh-spikes/phase9b/resume.sh`（恢复）；对比：`compare-suites.ts phase9b`。

| 项 | 结果 |
|---|---|
| 构建 | **8/9**，唯一失败 console-app（R-34 / D-047） |
| 分块回归 | 41 个 junit：**3441 用例 / 138 失败**（基线 3383 / 142）；**新增失败 0**、消失 4 |
| 真实 DSH 集成 | **86 pass / 8 skip / 0 fail** |
| 其他包 | 与基线一致（core 207/2、ui 32/0、app 328/0、app-voice 14/0、app-studio 315/0、desktop 212/0） |
| 性能（空闲机器复测） | 冷启动中位数 5759 ms（基线 5531）；ready RSS 494 MB；操作后 1083 MB → 无显著退化 |
| typecheck | 通过 |

### 7.1 环境异常（已复核，非本分支回归）

- `tool` 分块首轮 **Bun panic**（`Illegal instruction`，RSS 2.69 GB）→ 重跑 **357 / 3**（与基线一致）。
- `snapshot` 分块 **SIGABRT**、无 junit；**在阶段 9 首轮状态的提交 `d206b3483` 上同样复现** → 环境/工具链问题（首轮该分块 53 用例全通过）。

### 7.2 故障注入与压力（2026-12-14，D-054）

新增 `test/runtime/resilience.integration.test.ts`（真实 DSH，stub provider）：

| 场景 | 结果 |
|---|---|
| turn 进行中 `SIGKILL` 子进程 → `wait` 拒绝 → 同 `dshHome` 新进程恢复：会话仍在、已提交历史可读、可继续提交 | pass |
| `dispose()` 后控制面调用必须报错 | pass |
| 压力：单会话 12 轮顺序 + 5 会话 × 3 轮并发，全部完成且消息数正确 | pass |

**发现并修复真实缺陷**：重启后 `session/prompt` 对已存在会话返回 `already exists`（SDK 要求先 `session/resume`）→ `AgentRuntime.submit` 现在自动 resume 并重试一次。
`test/runtime` **89 pass / 8 skip / 0 fail**。

### 7.3 Electron 主进程冒烟（2026-12-14，D-055）

`packages/desktop/scripts/electron-runtime-smoke.cjs`（真实 Electron 42 进程，无窗口）：以独立 Node 子进程启动 DSH，等待控制面握手并断言 `/health`、`/session/list`、缺 token → 401。**连续 3 次均 `ok: true`**：

```
ELECTRON_SMOKE {"electron":"42.0.0","node":"24.15.0","ok":true,"dshPid":8568,
  "controlPlane":"http://127.0.0.1:54812","health":{"ok":true,"pid":8568,"node":"24.19.0"},
  "sessionItems":0,"rejectsMissingToken":true}
```

→ D-011（独立 Node 子进程）在真实 Electron 42 下成立；DSH 子进程用的是真实 Node 24.19.0，不是 Electron 的 Node，也不是 Bun shim。
**仍缺**：renderer/UI 级 E2E、打包产物与自动更新路径。


### 7.5 运行时测量与 soak（2026-12-14）

脚本：`packages/opencode/script/measure-runtime.ts`（隔离 XDG/DB + stub provider + 模型桥）。

| 指标 | 结果 |
|---|---|
| DSH 运行时启动延迟（5 次，两轮） | 中位数 **1373 ms / 1492 ms**（单次范围 1365–3093 ms） |
| **20 分钟 soak** | **7200 turn / 0 失败 / 48 次运行时重启**；DSH 子进程 RSS 峰值 **491 MB** |
| 体积 | DSH 开发安装闭包 **840 MB**（libreoffice-kit 308 MB、sherpa-onnx 36 MB、openai 34 MB、inspector 28 MB、node-pty 26 MB、web 前端 43 MB）+ 系统 Node 234 MB |

→ soak 期间无失败、无泄漏迹象（RSS 峰值 491 MB 与单次启动后的量级一致）；用户已接受体积（R-38）与压缩摘要差异（R-48）。
**仍缺**：8 小时稳定性、真实负载压力、含 provider 的 benchmark（脚本已就绪，见 D-060）。

### 7.6 结论更新

仍未执行：renderer/UI 级 Electron E2E、含 provider 的 benchmark、ARM64/Windows 构建与签名公证、8 小时稳定性与真实负载压力（已完成的故障注入与小规模压力见 §7.2，Electron 主进程冒烟见 §7.3）。因此结论维持 **有条件通过（未达成可发布版本）**；`RELEASE_CHECKLIST.md` 第 1–8 章的签署项与第 9.3 节未执行项全部完成或由产品显式接受之前，不宣称可发布。

## 8. 第三轮验收（2026-12-14，用户决策落地后）

脚本：`~/dsh-spikes/phase9/run-all3.sh`（输出 `~/dsh-spikes/phase9c`）；对比 `compare-suites.ts phase9c`。

| 项 | 结果 |
|---|---|
| 构建 | **9 successful / 9 total**（console-app 已由 D-058 修复；app↔sdk 顺序由 `turbo.json` 修复） |
| 分块回归 | 43 行汇总；失败出现次数 **141 → 141**（delta 0）；ADDED 5 / REMOVED 5 |
| 其他包 | core 207/2、core-studio 42/0、ui 32/0、app 328/0、app-voice 14/0、app-studio 315/0、desktop 212/0（与基线一致） |
| 性能 | 冷启动 6347–8114 ms（本次在回归后立即执行，机器偏热；空闲复测中位数 5759 ms） |

### 8.1 ADDED 5 项的 triage（全部单独复跑通过 → 归类 R-29 顺序/时序敏感）

| 用例 | 单独复跑 |
|---|---|
| `config :: updates global config and omits empty shell key in jsonc` | `-t` 过滤 3/3 pass |
| `control-plane :: workspace-old sync state :: remote start emits disconnected…` | HEAD 连续 2 次独立运行 **16 失败、无新增**（基线 16）；该失败以「unhandled error between tests」形式间歇归因 |
| `session :: cancel persists aborted shell result when shell ignores TERM` | 单用例 **1 pass** |
| `studio :: prompt-expansion-integration` ×2 | 整文件 **30 pass / 0 fail** |

### 8.2 含 provider 的 benchmark（真实模型，2026-12-14）

`script/benchmark-provider.ts`（凭据仅经环境变量；5 轮）：

```
BENCHMARK {"provider":"octo-bench","model":"volcengine/deepseek-v4.1-flash","runs":5,
           "ttftMs":{"p50":1415,"p95":2420},"turnMs":{"p50":1420,"p95":2423},"toolMs":null}
```

说明：短提示下首帧与整轮几乎同时到达（增量经控制面 SSE 转发），因此 TTFT 与整轮耗时接近；本轮模型未触发工具调用（`toolMs: null`）。

### 8.3 真实 provider 委派验证（R-44 关闭）

`script/verify-delegation-provider.ts`（生产 profile：agent preset 注册表 + `tool-subagent` allowlist + persona 插件）：

```
DELEGATION {"preset":"octo_make","subagentCalls":2,
  "childSession":{"sessionId":"7f41d566-…","parentSessionId":"ses_delegate_mxmnm911"},
  "presets":[23 个],"brokenPresets":[],"drift":{"missing":[],"stale":[]}}
```

→ 真实模型通过 `subagent` + `agent_preset` 委派成功，子会话挂在父会话下，preset 名册无 `broken`，allowlist 无漂移。**R-44 关闭**。

## 9. 第三轮评审整改（2026-12-14）
### 9.1 第四轮作废与第五轮重跑（2026-12-14）

- **第四轮（`~/dsh-spikes/phase9d`）整轮作废**：`bunx --bun bun@1.3.13` 的共享临时安装在并发使用（8 小时 soak 同时在跑）时损坏，后续分块全部快速失败（`could not determine executable to run for package bun`），44 行汇总中只有 2 个 junit，perf 全为 `NA`。**不作为证据**（已登记 R-49）。
- **第五轮（`~/dsh-spikes/phase9e`）**：改用私有 bun 1.3.13 二进制（`~/dsh-spikes/bun-1.3.13/bun`）直接调用，避免共享缓存；结果见本报告后续更新。


评审文档：`docs/review/DeepSeek_Harness_第三轮代码评审结论与修改意见.md`；采纳分析：`docs/review/第三轮评审意见采纳分析.md`。

| 评审项 | 处置 | 证据 |
|---|---|---|
| §3.1 P0 DSH 成为默认 Runtime | **已落地**（D-062）：默认 dsh，`OPENCODE_RUNTIME=in-tree` 显式回落；不静默回落；创建/同步 prompt/异步 prompt/abort 全部走 DSH；`x-opencode-runtime` 追踪头 | `test/runtime` mode 单测 + 默认运行时集成 |
| §2.3 Benchmark 四缺陷 + 场景拆分 | **已修复**：真实 session id 统计 token、失败非零退出、临时目录与凭据清理（0700 + finally 删除）、text/tool/multi-turn 场景、结构化报告 | 复跑：tool 场景 2 次工具调用、toolMs p50 2022 ms |
| §2.4 读模型游标/并发 | **已修复**：5000/页游标追平、单飞去重、并发上限 4、列表默认后台刷新 | `projection-refresh` 3 项（12k 事件分 3 页、二次只读尾部、并发只跑一次） |
| §2.5 submit 恢复判定 | **已修复**：按控制面 `agentAvailable` 判定 resume + 会话级串行锁（并发 resume+prompt 曾报 "already open or opening"） | resilience 5 pass（含两条并发用例） |
| §3.3 长程任务自主恢复 | **已落地**：启动即 resume 中断步骤（副作用步骤保持阻塞）+ 向所属会话自动提交继续 prompt（`OCTO_TASK_AUTO_CONTINUE`）；**真实跨进程测试**（独立 OS 进程 SIGKILL → 新进程恢复） | `task-recovery` 1 pass |
| §3.2 非图片附件 | **已落地**：控制面 `POST /attachments/admit` + prompt 侧映射为 durable file ref | service 集成（事件日志含 `"type":"file"`） |
| §3.4 实时事件 | **已落地（总线级）**（D-063/D-064）：与读模型同投影发布 `message.updated` / `message.part.updated`；token 级增量以 **catch-up** 方式发布 `message.part.delta`（提交后按 durable stream 补发，id 与读模型一致）；UI 验证仍缺 | service 集成（总线订阅断言 id 一致、delta 拼接等于 part 文本） |
| §2.2 / §3.5 Electron 冒烟 | **部分落地**：随包模式（`OCTO_SMOKE_PACKAGED=1`，缺失即失败）、断言非 Electron Node、子进程退出清理；正式安装包验收仍缺 | dev 模式 `ok:true`（子进程 node 24.19.0 ≠ Electron 24.15.0，退出清理通过）；packaged 模式按预期报缺失 |
| §3.6 文档与数据一致性 | **已统一**：本报告、发布清单、任务书第十七章；ARM64/Windows 明确「本阶段不发布」 | — |
| Studio 影响（用户要求最小化） | Studio 历史同步**每目录 30s 节流**（`force` 可绕过） | service 集成 |

**最新验证（2026-12-14）**：`test/runtime` **111 pass / 8 skip / 0 fail**（420 断言）；`test/server` **257 用例 / 12 fail**（与基线一致，`origin/dev` 同口径 16）；根 `turbo build --continue` **9/9**（新增 `opencode#build → @opencode-ai/app#build` 顺序依赖后稳定）。

**仍未执行**：renderer/UI 级 Electron E2E、8 小时稳定性、真实负载压力、token 级增量桥接、正式安装包（签名/公证/安装/升级/回滚）。

## 11. 第五轮评审整改（2026-12-14）

评审文档：`docs/review/DeepSeek_Harness_第五轮代码评审结论与修改意见.md`（评审 HEAD `5a95d6f2e`，综合完成度约 78%）。

### 11.1 P0

| 项 | 状态 | 证据 |
|---|---|---|
| P0-01 桌面 DSH / Node 资源闭环 | **已整改**（D-073/D-081，第六轮补齐路径与构建链） | `scripts/stage-runtime-resources.ts`（真实 DSH 0.2.2-rc.5 + Node 24.19.0 + 7 插件 + manifest，已本地 stage 840 MB）；`verify-runtime-resources.ts`；`extraResources` 发布 `dsh` / `node` / `runtime-manifest.json`；资源缺失时 sidecar 显式 `OPENCODE_RUNTIME=in-tree` 并告警；`OPENCODE_RESOURCES_PATH` 支持测试/打包共用解析 |
| P0-02 长程任务 Verification 可绕过 | **已整改**（D-074/D-083，第六轮补证据与 fail 状态机） | 副作用步骤创建时默认 `verify: true`；`complete/fail` 在已 claim 时必须携带 fence；`octo_plan_*` schema 暴露 `verify`、complete/fail 的 `fence` 进入 required；测试含「模型声称成功但缺验证 → 不可 accepted」「副作用默认要求验证」「缺 fence 拒绝」 |
| P0-03 Schedule Agent / Permission 语义 | **部分整改**（D-079/D-082，R-53） | Persona 闭环：`octo-model-bridge` 转发真实 `sessionId`，真实 provider 集成测试断言 design/insight 人格各自注入且不串用；DSH 内部 preset 仍为默认（内置工具差异未对齐）；permission 仍走 DSH approval 预设 + 产品审批 UI，headless deny 未映射 |

### 11.2 P1

| 项 | 状态 | 证据 |
|---|---|---|
| P1-01 Session List / Info 目录路由 | **已整改**（D-077） | project scope 用请求目录 + `realpath` 比较；global scope 汇总启动目录 + 运行中 workspace + 持久映射；`getRuntimeSessionInfo` 用映射目录 |
| P1-02 消息分页全量读取 | **已整改**（D-084） | 全量读取按 5,000 事件分页（无 100k 上限）；消息分页改为投影 `lastSeq` 的尾窗口读取；100,050 事件测试通过 |
| P1-03 释放 Runtime 取消其他 Workspace 审批 | **已整改**（D-075/D-085） | `AgentRuntime.sessions` + dispose 只取消自身 session 的审批；auto-continue 使用稳定 key 并标记 busy |
| P1-04 LRU 回收执行中的 Turn | **已整改**（D-075/D-085） | `RuntimeEntry.active`；busy 不回收，超限时允许临时超限并告警；receipt 入队前占位，pending 不重复入队 |
| P1-05 Fence 工具 Schema 可省略 | **已整改**（D-074） | complete/fail 的 `fence` 必填；缺 fence 报错；旧 fence 拒绝；同 fence 幂等 |
| P1-06 Auto Continue 失败失去重试 | **已整改**（D-076） | pending → submitted → failed 状态机；只有 receipt 成功才 submitted，失败清除 |
| P1-07 幂等提交仅进程内 | **已整改**（D-078） | `submit_receipt` 表 + payload hash；同 key 同 payload 跨重启复用，不同 payload 409；跨进程首次并发仍有窗口（R-54） |
| P1-08 Agent 顶层选择 / User Question | **已整改**（D-079/D-080） | Agent persona 按会话映射注入模型上下文；`user-question/ask` 映射到产品 Question dock（`Option.description` 缺省、可选 `id` 以支持取消） |
| P1-09 Session CRUD 能力矩阵 | **未整改**（R-52） | Delete/Archive/Pin/Reorder/Shell/Todo/Diff 等仍 501；Fork/Portable/Overlay 只覆盖部分 |
| P1-10 当前 HEAD 回归证据 | **已完成**（第六轮） | 根构建 9/9；chunk 回归 43 块 / 3,429 用例，见 §11.4 |
| P1-10 当前 HEAD 回归证据 | **进行中** | 根 `turbo build --continue` **9/9**；`test/runtime` **150 pass / 8 skip / 0 fail**（553 断言）；私有大包体分块回归 `~/dsh-spikes/phase9f`（HEAD `2037e75ce`，结果见下） |

### 11.3 8 小时稳定性（2026-12-14）

`script/measure-runtime.ts --soak-minutes 480`（stub provider，3 会话轮转，每 150 turn 重启 runtime）：

```
SOAK {"minutes":480,"turns":74049,"failures":0,"restarts":493,"peakRssKb":1306520}
```

- 74,049 turn / **0 失败** / 493 次重启；峰值 RSS **约 1.25 GB**（20 分钟 soak 曾为 491 MB）；启动时延中位 1,960 ms。
- 说明：soak 的 fetch-debug 日志产生约 76 GB 临时文件（仅测试脚本，不入库）；长时 RSS 增长需要作为独立风险跟踪（见 R-56）。

## 12. 第五轮整改后的已知缺口（历史记录，已在第六轮关闭）

> 下列三项在第六轮已处理：R-53 显式签收（D-093）、R-55 事件分页（D-084）、R-54 跨进程互斥（D-090）。最终状态见 `FINAL_ACCEPTANCE.md`。

1. P0-03 的会话级 agent preset 与 headless permission 映射（R-53）。
2. P1-02 事件级分页（R-55）。
3. P1-07 跨进程首次并发窗口（R-54，低）。
6. UI 级 E2E 已通过「启动 / 隔离工作区 / server 连接 / 经 API 创建 DSH 会话 / 侧栏列出并打开」，但「模型选择 → 输入 → 真实回答」仍依赖手工选择模型；真实模型请求已在 provider benchmark 与委派脚本中验证。
## 13. 第六轮评审整改（2026-12-14）

评审文档：`docs/review/DeepSeek_Harness_第六轮代码评审结论与修改意见.md`（评审 HEAD `b18a4b0aa`，综合完成度约 81%）。

### 13.1 P0

| 项 | 状态 | 证据 |
|---|---|---|
| P0-01 资源路径不一致 | **已整改**（D-081） | `runtime-env` 以 `runtime-manifest.json` 的 `dsh.bin`/`node.bin` 为准；打包资源路径 E2E（无 `OPENCODE_RUNTIME_DSH_BIN`）创建出 `slug: dsh-ses_...` 的 DSH 会话 |
| P0-02 stage/verify 未接入构建链 | **已整改**（D-081） | `prebuild`（`OCTO_REQUIRE_RUNTIME_RESOURCES=1`）、`package*`、`release.ts` 均执行 stage/verify；版本固定 `0.2.2-rc.5`、arch 校验、Node `realpath`、asar 排除 runtime 资源；`verify-runtime-resources: ok` |
| P0-03 Model Bridge 未传 Session ID | **已整改**（D-082） | 插件转发 `options.sessionId`；真实 provider 集成：design 请求含「你是一位资深设计师…」，insight 请求含「你是专业的用户研究分析师…」且不含 design 人格 |
| P0-04 Verification 可绕过/自报 | **已整改**（D-083） | 默认每步 verify；sideEffect 禁止 `verify:false`；通过 verdict 必须有 command+exit0 / detail / evidence；反例测试齐全 |
| P0-05 Schedule headless Permission | **已整改**（D-080/D-087） | `user-question/ask` 接入产品 Question dock；`row.permission` 冻结规则成为定时任务的权威策略（allow→allowed-once，其余→rejected，不等 UI），运行后清除 |

### 13.2 P1

| 项 | 状态 | 证据 |
|---|---|---|
| P1-01 Fail 状态机 | **已整改**（D-083） | fail 必须 running + 当前 fence 匹配；成功后迟到 fail 拒绝；未 claim 无 fence 拒绝 |
| P1-02 事件分页 | **已整改**（D-084） | 5,000/页；尾窗口分页；100,050 事件测试 |
| P1-03 Auto Continue 重复/丢机会 | **已整改**（D-085） | `auto-continue:<planId>` 稳定 key + busy |
| P1-04 Receipt 崩溃窗口 | **已整改（有明确语义）**（D-085/D-090） | 入队前占位；IMMEDIATE 事务保证跨进程只有一方入队；pending 永不过期；明确 at-most-once |
| P1-05 多 Workspace 真实 E2E | **已整改**（D-088） | 两个真实 Workspace 各起 runtime：List/Info/Rename/Export/Share 不串用；顺带修复 runtime share 与投影标题同步 |
| P1-06 Session CRUD | **已整改**（D-089） | 能力矩阵；archive/pin/reorder/todo/children/diff/delete 双后端实现（delete 停 runtime 后删日志），仅明确不支持的项保留 501 |
| P1-07 Persona ≠ Preset | **已签收（R-53/D-093）** | 委派 preset 的 persona + 整工具策略已对齐（D-091）；顶层会话因 SDK 无创建时 preset 参数而取 profile 默认，按用户要求显式签收 |
| P1-08 Node 软链 / 重复打包 | **已整改**（D-081） | `realpathSync`；asar 排除；`extraResources` 单一来源 |
| P1-09 当前 HEAD 回归 | **已完成** | 见 13.3 |
| P1-10 8h RSS | **已完成（R-56 降级为中）** | 77,790 turn / 0 失败 / 518 重启；host 整点中位 +13.4% 通过、DSH 重启峰值 1.31× 不通过；宿主无持续泄漏，DSH 峰值随累计历史增长 |

### 13.3 当前 HEAD 回归（第六轮）

- 根构建：`bun turbo build --continue` → **9/9 successful**（HEAD `8e6215b10`）。
- 类型检查：opencode / app / desktop `bun typecheck` 全部通过。
- `test/runtime`（带 DSH）：**165 pass / 8 skip / 0 fail**（647 断言）。
- 分块回归（私有 bun 1.3.13，`~/dsh-spikes/phase9g`，HEAD `c77535198`；41 块 + `schedule` 新块）：**43 块 / 3,549 用例 / 132 失败**（已把 `agent` 块用 JUnit 复跑修正，见下）；同 42 个可比块 vs 基线 phase9b（3,441 / 138）为 **3,519 / 132**：
  - `runtime` 181/0、`server` 257/12（基线 12）、`schedule` 30/0、`question` 20/0、`root` 21/0
  - **`agent` 块在并行分块时被 Bun/JUnit 报告器偶发 SIGILL 打断**（exit 134、0 用例），单独用 JUnit 复跑为 **63 用例 / 2 失败 = 基线**；因此不是「agent 修复」，也不构成回归
  - `snapshot` 块在基线与本轮都以 exit 134 中断（0 用例），无数据可比（R-26/R-49 的报告器问题）
  - 新增失败（各 +1，均为并发/时序噪声）：`config` 用例单跑 **3/3 通过**、`studio` 进程恢复用例单跑 **3/3 通过**；`session` 的 5 条新增失败位于**本分支未改动**的 `test/session/prompt.test.ts`（`git diff origin/dev` 为空），且是 50ms/200ms 时序断言——`cancel interrupts` 3/3、`interrupt propagates` 2/2、`queued callers` 停 soak 后 5/5、`BusyError` 停 soak 后通过；`loop waits while shell runs` 在高负载（load≈4）下可复现失败，代码与测试相对 `origin/dev` 均未改
  - 真实修复（同用例数）：`control-plane 16→10`、`format 1→0`、`mcp 8→7`、`tool 3→2`
- **8h soak 完成（当前运行时代码，`c26fd4ca0` 启动）**：**77,790 turn / 0 失败 / 518 重启**；日志 3.6 KB（ERROR 级，fetch-debug 已抑制）。`PS RSS` 峰 1.30 GB（DSH）/ 1.12 GB（host），按 footprint 判定：
  - ① host 整点中位数 363.3 → 412.1（+13.4%，≤20%）**通过**；
  - ② DSH 进程峰值 753.2 / 中位 577.0 = 1.31（>1.25）**不通过**；前 10 次重启均值 366 MB → 后 10 次 675 MB（+84%）；
  - 判定：**R-56 降级为「中」**。host 侧 hour 1 后稳定在 407–415 MB（无持续泄漏）；DSH 重启峰值随 3 个会话累计历史（各约 2.6 万 turn）增长，属"长会话无界历史"而非跨进程泄漏。后续：验证 compaction/checkpoint 使 resume 内存与历史解耦、长会话轮转/归档。
  - 工具：`script/soak-monitor.sh finalize` + `script/soak-acceptance.mjs`（exit 1 = DOWNGRADE，JSON 见 `/tmp/soak-acceptance.json`）。

### 13.4 Electron UI E2E（打包资源 + 真实模型，12/12 PASS）

- 根因：renderer 的模型选择器读取 **global** provider（`#/make/<id>` 无 `dir` 参数），而测试把 provider 只写进项目配置 → `currentModel()` 为空 → composer 禁用（不是 DSH 问题）。
- 修复：provider/model 写入隔离的全局 `opencode.json`，会话模型选择预置在 `workspace:model-selection`；应用不设 `OPENCODE_RUNTIME_DSH_BIN`，通过 `OPENCODE_RESOURCES_PATH` 使用随包 DSH + Node。
- 结果：
  - `PASS composer exists`
  - `PASS prompt accepted by the product API — status=204`
  - `PASS assistant answer is committed — "E2E_OK"`（真实 provider）
  - `PASS assistant answer appears in the UI`
  - `PASS answer is not duplicated — occurrences=1`
  - `PASS history survives a reload`
  - `SUMMARY {"passed":12,"total":12}`
- 证据：`~/dsh-spikes/e2e/e2e.mjs`；日志 `/tmp/octo-e2e-pkg10.log`；D-086。

