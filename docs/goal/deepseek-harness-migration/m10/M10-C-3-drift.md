# M10-C-3 接线：preset 漂移观测 + `control.tasks()` 死方法处置（R-147 / R-44）

- 分支：`exp/harness-base-switch`　起始 HEAD：`ab3331b4b`（工作区含其他 agent 未提交改动；本轮未 commit / push / 切分支，未回滚他人改动）
- 日期：2026-12-18
- 范围（本轮授权）：`packages/opencode/src/runtime/control.ts`、`packages/opencode/src/server/routes/instance/**`（**未触碰** `runtime.ts`、`httpapi/handlers/global.ts`、`httpapi/groups/runtime.ts`、`httpapi/handlers/runtime.ts`、`index.ts`、`httpapi/server.ts`）、新增测试 2 个
- 前序：`m10/M10-C-3_C-6.md`（四项不可达能力复核）、`RISK_REGISTER.md` R-44 / R-147

---

## 1. 复核结论

### 1.1 `control.agentPresetDrift()`（真实签名 / 返回 / 错误语义）

| 项 | 结论 | 证据 |
|---|---|---|
| 客户端签名 | `agentPresetDrift(): Promise<{ allowlist: string[]; catalog: string[]; missing: string[]; stale: string[] } \| null>`，`GET /agents/presets/drift` | `src/runtime/control.ts:206-212`（改动后；改动前 `:207-212`） |
| 插件侧 | `octo-runtime/index.js:588` `'GET /agents/presets/drift': async () => ctx.get('octoAgentPresets')?.drift() ?? null` | 服务未挂载（无 `OCTO_AGENT_BRIDGE_URL/TOKEN`）时返回 **`null`，HTTP 200**，不是错误 |
| 数据源 | `octo-agent-presets/index.js:71-78` `drift()`：`allowlist`（profile 物化时的静态快照）、`catalog`（agent bridge 同步到的实时 agent 名）、`missing = catalog \ allowlist`、`stale = allowlist \ catalog` | 纯函数，读模块状态，**无副作用** |
| 错误语义 | 走 `ControlPlane.request`（`control.ts:56-71`）：非 2xx → 抛 `ControlPlaneError(message, status, code)`；未知路由 → 插件 `404 { error: { name: 'NotFound', message: 'unknown control-plane route: …' } }`（`octo-runtime/index.js:644-649`）；30s 超时（`AbortSignal.timeout`） | 载荷只有 agent 名，**不含凭据** |
| 调用方（改动前） | 生产 **0**；仅 `test/runtime/service.integration.test.ts:1096`、`script/verify-delegation-provider.ts:278` | 上一轮结论成立 |
| 调用方（改动后） | **新增生产调用方**：`GET /experimental/runtime/preset-drift`（两后端各一处） | 见 §2 |

`control.tools()` / `control.capabilities()`：复核仍为「仅测试调用、无产品入口」（`control.ts:167-172` / `:185-187`），本轮未改。

### 1.2 `control.tasks()`：调用方与 404 事实

- **调用方 = 0**：`packages/opencode/{src,test,script}`、`packages/app`、`packages/sdk` 全量检索 `control.tasks(` / `tasks/list` 仅命中本方法自身（`packages/app/octoapp/hooks/use-schedule-sessions.ts:178` 的 `current.tasks()` 是 schedule store，与控制面无关）。上一轮文档「仅测试调用」的表述**不成立**——连测试都没有。
- **404 事实（两侧 + 实测）**：
  - 插件路由表已无 `GET /tasks/list`（`octo-runtime/index.js:600-607` 注释：D-114 移除，模型侧不再持有 task-bridge 凭据）；未知路由统一 `404 unknown control-plane route`（`:644-649`）。
  - **实测（真实 DSH）**：`runtime.control.request("GET", "/tasks/list")` → `ControlPlaneError`，`status === 404`（断言见 §3 的集成测试，pass）。
- **处置：删除**（不是保留+注释）。理由：零调用方、零测试，删除不触碰任何断言；一个「只能抛 404」的方法会让后续 agent 误以为存在产品入口。删除处留注释说明 D-114 与 404 事实，防止被重新加回（`control.ts:189-195`）。

### 1.3 行号漂移

| 任务书 / 上一轮 | 现状（改动后） |
|---|---|
| `control.ts:143/151/156/173`（tools/capabilities/tasks/agentPresetDrift） | `:167 / :185 / （已删）/ :206` |
| 任务书 §6 M10-C-3 行 204 | 结论不变：preset 漂移**建议接线**（本轮已接） |

---

## 2. 端点设计（只读诊断）

`GET /experimental/runtime/preset-drift`（legacy Hono + Effect HttpApi **两栈同路径同语义**，满足 `routes/instance/AGENTS.md` 的 parity 要求）

| 场景 | 状态 | 响应体 |
|---|---|---|
| 运行时开关关闭（`runtimeEnabled() === false`） | **503** | `{ error: { name: "RuntimeDisabled", code: "runtime/disabled", message: "the DeepSeek Harness runtime is disabled (OPENCODE_RUNTIME=in-tree)" } }` |
| 开关开启、该 instance 目录**无存活 runtime** | **200** | `{ started: false, drift: null }` |
| 有存活 runtime、presets 插件未挂载 | **200** | `{ started: true, drift: null }` |
| 有存活 runtime | **200** | `{ started: true, drift: { allowlist, catalog, missing, stale } }` |
| 控制面探测失败（进程挂/超时等） | **502** | `{ error: { name: "RuntimeControlPlaneUnavailable", code: "runtime/control-plane", message: "the DeepSeek Harness control plane did not answer the preset drift probe" } }`（**固定文案**，不回显控制面 URL / token / 路由） |

设计要点：

1. **守卫语义沿用 M10-0-4**：`runtimeEnabled()` → 503，错误信封与 `routes/instance/runtime.ts:44-50` 逐字一致（两后端断言 `toEqual` 全等）。`runtime.ts` 本轮不可改，故在 `experimental.ts` / `handlers/experimental.ts` 各保留一份常量并注明来源。
2. **无副作用**：**不调用 `getRuntime()`**（它会为没有 runtime 的工作区**拉起 DSH 子进程**）。只用只读访问器 `runtimesForDirectory(Instance.directory).find(r => r.alive)`；无存活 runtime 即报「未启动」。测试断言请求前后 `runtimeStatus().started === false`、`workspaces === []`。
3. **不泄露凭据**：响应体只有 `started` / `drift` 两个键（测试用 `Object.keys(body).sort()` 精确断言），`drift` 只有 4 个 agent 名数组；控制面失败一律固定文案 502。
4. **鉴权 / 目录解析沿用既有约定**：legacy 走 server 级 `AuthMiddleware` + `InstanceMiddleware`（`x-opencode-directory`）；Effect 走 `experimental` 组既有的 `InstanceContextMiddleware` / `WorkspaceRoutingMiddleware` / `Authorization`。未新增任何中间件、未改 `index.ts` / `httpapi/server.ts`（其他 agent 正在改 CORS）。
5. **挂载位置**：`experimental` Hono 子路由 + `experimental` Effect 组（两者均已注册，新增 endpoint 无需改 `index.ts` / `api.ts` / `server.ts`）。`routes/instance/runtime.ts`、`httpapi/groups|handlers/runtime.ts` 属禁改清单，故未放入 `runtime` 组，URL 仍归属 `/experimental/runtime/*` 家族。
6. **无副作用扩展**：未新增自建编排层功能；`control.ts` 只删死方法 + 补注释。

---

## 3. 红 → 绿证据

固定二进制：`/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe`，工作目录 `packages/opencode`。

### 3.1 红（端点不存在，两后端）

```bash
"$BUN" test test/server/m10-c3-preset-drift.test.ts --timeout 300000
```

→ `0 pass / 4 fail`，**退出码 1**。关键输出：

```
(fail) hono: the switch off refuses with 503 and starts nothing
        → SyntaxError: Failed to parse JSON（未知路由 503 + 非 JSON 兜底体）
(fail) hono: with the switch on and no live runtime it reports "not started" …
        → Expected: 200  Received: 503
(fail) effect-httpapi: the switch off refuses with 503 and starts nothing
        → SyntaxError: Failed to parse JSON
(fail) effect-httpapi: with the switch on and no live runtime …
        → Expected: 200  Received: 503
```

（红态下「开关关闭」用例的 `status === 503` 恰好通过——未知路由的兜底也是 503；红由**响应体不是 JSON 信封**与「开关开启仍 503」共同证明。）

### 3.2 绿（接线后）

```bash
"$BUN" test test/server/m10-c3-preset-drift.test.ts --timeout 300000
```

→ `4 pass / 0 fail`，`16 expect() calls`，**退出码 0**（hono + effect-httpapi × {开关关闭 503、不启动任何 runtime}）。

```bash
OCTO_DSH_BIN="$PWD/../../.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
OCTO_NODE_BIN="$PWD/../../.tmp/node24" OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 \
"$BUN" test test/runtime/m10-c3-preset-drift.integration.test.ts --timeout 300000
```

→ `3 pass / 0 fail`，`14 expect() calls`，**退出码 0**：

```
(pass) the control plane answers the drift probe and GET /tasks/list is 404
(pass) hono: the endpoint reports the live runtime's drift and nothing else
(pass) effect-httpapi: the endpoint reports the live runtime's drift and nothing else
```

（真实 DSH：端点 `drift` 与 `control.agentPresetDrift()` 逐值相等；`/tasks/list` → `ControlPlaneError status 404`。）

### 3.3 回归

| 命令 | 结果 | 退出码 |
|---|---|---|
| `test test/server/httpapi-bridge.test.ts test/server/httpapi-experimental.test.ts test/server/m10-c3-preset-drift.test.ts` | `37 pass / 0 fail` | 0 |
| `test test/runtime/{capability,m9-control-plane,routes,mcp-bridge,m10-a7-control-plane,m10-c6-capabilities,m10-c3-preset-drift.integration}.test.ts`（真实 DSH 环境） | `35 pass / 0 fail` | 0 |
| `test test/runtime/service.integration.test.ts`（真实 DSH） | `24 pass / 0 fail` | 0 |
| `bun run typecheck`（`packages/opencode`） | `tsgo --noEmit` 无错误 | 0 |

`test/server` 全量（含既有 7 条失败）见 §7。

---

## 4. 改动清单

| 文件 | 改动 | 性质 |
|---|---|---|
| `src/runtime/control.ts` | **删除** `tasks()`（`:189-195` 留注释说明 D-114 / 404 事实与「不重新加回」的理由）；`agentPresetDrift()` JSDoc 补「只读、`null` 语义、宿主端点」 | 删除死方法 + 文档 |
| `src/server/routes/instance/experimental.ts` | 新增 `GET /runtime/preset-drift`（`:493-528`）与 schema/信封常量（`:52-87`） | 新增只读路由 |
| `src/server/routes/instance/httpapi/groups/experimental.ts` | `ExperimentalPaths.runtimePresetDrift`（`:112`）、`AgentPresetDrift` / `AgentPresetDriftResponse` / 两个 `Schema.ErrorClass`（503 / 502）（`:57-85`）、endpoint（`:233-244`） | 新增 endpoint 契约 |
| `src/server/routes/instance/httpapi/handlers/experimental.ts` | `runtimePresetDrift` handler（`:195-212`）+ `.handle(...)`（`:226`） | 新增 handler |
| `test/server/m10-c3-preset-drift.test.ts` | **新增** 4 个测试（两后端 × 开关关闭/无存活 runtime），断言 503 信封全等、`{started:false,drift:null}`、**不启动任何 runtime** | 新增测试 |
| `test/runtime/m10-c3-preset-drift.integration.test.ts` | **新增** 3 个测试（真实 DSH：漂移形状 + `/tasks/list` 404 + 两后端端点与控制面逐值相等、响应体仅 2 键） | 新增测试 |

未触碰：`src/server/routes/instance/runtime.ts`、`httpapi/handlers/global.ts`、`httpapi/groups/runtime.ts`、`httpapi/handlers/runtime.ts`、`index.ts`、`httpapi/server.ts`、`src/runtime/**` 其它文件、`packages/octo-runtime/index.js`、`packages/app/**`、`packages/sdk/**`。

新增测试的 `process.env` / `process.chdir` / `Flag` 均在 `afterEach` / `afterAll` 还原（集成文件用 `process.env = previousEnv` + `process.chdir(previousCwd)` + `stopRuntime()`）。

---

## 5. app 侧最小入口建议（**本轮未实现**，`packages/app/**` 越界）

- **位置**：设置对话框新增一节「运行时诊断」（`packages/app/octoapp/components/dialog-settings.tsx` 现有 `settings-general / -providers / -models / -mcp / -memory` 列表内加一项 `settings-runtime.tsx`）。当前 app **完全没有** `/experimental/runtime/*` 消费方（`packages/app/**` 零匹配），所以这是新建而非改现有面板。
- **读什么**：`GET /experimental/runtime/preset-drift`，带 `x-opencode-directory`（复用 `octoapp/utils/headers.ts`）。
- **怎么显示**：`started === false` 或 503 → 不显示（无运行时/开关关闭）；`drift === null` → 「未挂载 agent preset 插件」；否则 `missing.length > 0` → 列出 agent 名 + 文案「重启运行时后这些 agent 才能被委派」（R-44 的用户可见性）；`stale.length > 0` → 提示 allowlist 中已不存在的 agent。
- **不要做**：不要在 app 侧触发重启/重物化 profile（那会改运行时行为，超出「只读观测」）。

---

## 6. 遗留风险

| 编号 | 风险 | 影响 | 处置 |
|---|---|---|---|
| R-C3D-1 | **目录形态不一致 → 误报「未启动」**：instance 中间件用 `AppFileSystem.resolve`（`realpathSync.native`），而 runtime 注册表按 `path.resolve` 建键（`service.ts:124,455`）。若某条路径以符号链接形式启动 runtime，端点会看不到它 | 诊断漏报（fail-closed，无副作用） | 集成测试已用 `realpath` 对齐；产品侧会话创建走 `Instance.directory`（`session.ts:520`）故生产一致。彻底修复需改 `service.ts`（越界） |
| R-C3D-2 | **502 分支未被自动化覆盖**：需要「注册表里有存活 runtime 但控制面失败」的注入点，`service.ts` 不可改 | 该分支可能随控制面错误语义漂移 | 固定文案 + 无凭据回显，行为简单；建议后续批次补注入测试 |
| R-C3D-3 | `503` / `502` 信封常量在 `experimental.ts` 与 `handlers/experimental.ts` 各存一份（`runtime.ts` 禁改） | 与 M10-0-4 的 `runtime.ts` 常量可能漂移 | 两后端断言 `toEqual` 全等；后续若放开 `runtime.ts`，应提取共享常量 |
| R-C3D-4 | 多 runtime（同目录不同 provider/model）时只取第一个存活者 | 报告的漂移可能不是用户关心的那个进程 | 漂移由 profile 物化决定，同 profile 下各进程一致；已在设计里说明 |
| R-C3D-5 | `control.tasks()` 删除后，账本/文档仍写「仅测试调用、本轮不删」（`M10-C-3_C-6.md:97,174`、`RISK_REGISTER.md` R-147） | 账本与代码不一致 | 本报告给出可抄录文字（§8）；账本本轮未改 |

---

## 7. 未执行 / BLOCKED

| 项 | 状态 | 原因 |
|---|---|---|
| app 侧入口（设置面板） | **未执行（越界）** | `packages/app/**` 由其他 agent 并行修改；仅给最小建议（§5） |
| 账本更新（`RISK_REGISTER.md` R-147、`CAPABILITY_MAP.md`、`TEST_MATRIX.md`、`PROGRESS.md`） | **未执行（按要求）** | 只给可抄录文字（§8） |
| 集成测试的**红态**运行 | **未执行** | 红态证据由 `test/server/m10-c3-preset-drift.test.ts`（两后端）提供；集成文件在实现后首次运行，其首次结果为 `1 pass / 2 fail`（测试自身的路径形态问题，见 R-C3D-1），修正测试后 `3 pass / 0 fail`。未回滚源码重跑红态（工作区有他人未提交改动） |
| `test/server` 全量回归 | 见下 | 见 §7.1 |
| `git commit` / `push` / 切分支 | **未执行（按要求）** | — |

### 7.1 `test/server` 全量

```bash
"$BUN" test test/server --timeout 300000
```

→ `314 pass / 5 fail`，**退出码 1**；5 条失败**全部是既有 UI fallback**（`HttpApi UI fallback > serves the web UI through the experimental backend` / `strips upstream transfer encoding headers from proxied assets` / `strips upstream transfer-encoding header from proxied assets` / `accepts auth token for the web UI` / `accepts basic auth for the web UI`），与本轮改动无关、未触碰。

任务书记录的「既有 7 条 = CORS ×2 + UI fallback ×5」中，**本次运行未复现 CORS ×2**（`httpapi-cors.test.ts` / `cors-expose-headers.test.ts` 均通过；CORS 由其他 agent 并行修改，本轮未触碰 `index.ts` / `httpapi/server.ts`，也无法据此判断其最终状态）。

本轮新增的 4 个测试在全量运行中全部 `(pass)`。

---

## 8. 可抄录的账本文字（未改账本）

### 8.1 `RISK_REGISTER.md` R-147

```markdown
| R-147 | ~~preset 漂移观测未接线 + `control.tasks()` 是死方法~~ | 低 | `m10/M10-C-3-drift.md` | **已处置（2026-12-18）**：① 只读诊断端点 `GET /experimental/runtime/preset-drift`（legacy Hono + Effect HttpApi 两栈，503 `runtime/disabled` 沿用 M10-0-4 守卫；无存活 runtime 时回 `{started:false,drift:null}`，**绝不启动 runtime**；控制面失败回固定文案 502，不回显 URL/token）；② `control.tasks()` 已删除（零调用方，`/tasks/list` 自 D-114 起必 404，真实 DSH 实测 `ControlPlaneError status 404`）。app 侧入口仍缺（设置面板建议见报告 §5） | 底座 | **端点已接线；app 入口未做** |
```

### 8.2 `CAPABILITY_MAP.md`

```markdown
| preset 漂移观测 | 插件 `octo-runtime/index.js:588` `GET /agents/presets/drift` → `octo-agent-presets/index.js:71-78` `drift()`（`allowlist/catalog/missing/stale`，无副作用，只有 agent 名） | 宿主端点 `GET /experimental/runtime/preset-drift`（`experimental.ts:493-528`；`httpapi/groups/experimental.ts:233`；`httpapi/handlers/experimental.ts:195`）→ `control.agentPresetDrift()`（`control.ts:206`）；app 尚无消费方 | **已接线（只读诊断）** | 源码 + 真实 DSH 实测 | 无存活 runtime 时 `started:false`；presets 插件未挂载时 `drift:null`；控制面失败 502 固定文案 |
```

### 8.3 `TEST_MATRIX.md` / `TEST_REPORT.md`

```markdown
| `test/server/m10-c3-preset-drift.test.ts` | M10-C-3 preset 漂移端点（两后端 × 开关关闭/无存活 runtime） | 红 0 pass/4 fail（exit 1）→ 绿 4 pass/0 fail（exit 0） | 固定 bun 1.3.13 |
| `test/runtime/m10-c3-preset-drift.integration.test.ts` | 真实 DSH：漂移形状 + `/tasks/list` 404 + 两后端端点与控制面逐值相等 | 3 pass / 0 fail（exit 0） | 真实 DSH 环境变量 |
| 相邻回归 `httpapi-bridge` / `httpapi-experimental` / 新文件 | 路由与 OpenAPI parity | 37 pass / 0 fail（exit 0） | — |
| 相邻回归 `capability` / `m9-control-plane` / `routes` / `mcp-bridge` / `m10-a7-control-plane` / `m10-c6-capabilities` / 新集成文件 | 控制面回归 | 35 pass / 0 fail（exit 0） | 真实 DSH 环境变量 |
| `test/runtime/service.integration.test.ts` | 控制面真实 DSH 集成 | 24 pass / 0 fail（exit 0） | 真实 DSH 环境变量 |
```

### 8.4 `PROGRESS.md` / `M10-C-3_C-6.md` 修订

```markdown
- M10-C-3（2026-12-18 修订）：**preset 漂移观测已接线**——只读端点 `GET /experimental/runtime/preset-drift`（两栈同语义，见 `m10/M10-C-3-drift.md`）；app 入口未做（越界）。
- M10-C-3（2026-12-18 修订）：**`control.tasks()` 已删除**——零调用方，`/tasks/list` 自 D-114 起必 404（真实 DSH 实测）；上一轮「仅测试调用、本轮不删」的表述不成立。
```
