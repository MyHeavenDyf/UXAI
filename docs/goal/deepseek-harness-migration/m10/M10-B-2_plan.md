# M10-B-2 升级实施计划（草案，按 D-12 建议方案①；**未实施**）

- 日期：2026-12-18　执行者：lead（只读盘点 + 计划，**未改任何代码**）
- 依据：`m10/M10-B-1.md`（C.5 八项 + N1…N5）、`m10/M10-B_decisions.md`（D-12…D-18）、任务书附录 C
- **前置条件**：**D-12 获答复**（建议方案①「主会话直通 preset + 注册完成前不放行首条 prompt」）。
  未答复前本计划**不执行**；本文件只把调用点盘点到 file:line，便于裁决后一次改完。
- 护栏（已锁定）：**不采用 `dsh-sdk-preset` bundle**；**本次不启用 `dsh-session-persistence-sqlite`**。

## 1. 必改调用点（本次实盘，file:line 为当前 HEAD `f948f2c80`）

| # | 位置 | 现状 | 0.3 要求 | 改动量 |
| --- | --- | --- | --- | --- |
| 1 | `packages/octo-runtime/index.js:549,554` | `tools.definitions()` / `tools.definitions(scope.key)` | `definitions` 已删除 → `getAll()` / `getAll(scope.key)`（同名多定义抛 `ToolCompositionError`） | S |
| 2 | `packages/octo-runtime/index.js:466` | `ctx.sessionController.modelCatalog()` | 已从 session-controller 删除 → `ctx.modelController.catalog()`（依赖仅 `llm` + `agentDefaultModel`；返回与旧 `modelCatalog()` 逐字段同形）；**profile 必须新增 `dsh-api-settings-controller` 行**（该行只在 web-app bundle）。宿主 `control.ts:120` 的路由 `GET /session/model-catalog` 不变 | S |
| 3 | `packages/octo-agent-tools/index.js:130-132` | **已双兼容**：`typeof tools.getAll === 'function' ? tools.getAll() : tools.definitions()`（M10-A-5/C-5 改造） | 0.3 自动走 `getAll()`；`restrict` 只校验 `allow`（只接受**继承**名），`deny` 不再校验 → **本分支 C-5 之后插件只用 `deny`（经宿主 `POST /runtime/tool/permission-mask`），需复核 0.3 下 `deny` 语义仍满足** | XS（复核） |
| 4 | `packages/octo-model-bridge/index.js:145` | `imageRequestTarget → { width, height, maxBytes }` | `{ width, height, maxImageBytes, imageTargetBytes }`（**硬失败**：沿用 `maxBytes` → `INVALID_ATTACHMENT_REF` → 图片全降级 placeholder） | XS |
| 5 | `packages/octo-tool-bridge/index.js:124` | `ctx.tools.register(entry)` | 0.3 `register(tool)`（去掉 `options.when`）；**建议声明 `host: 'independent'`**（否则选择远程执行主机时 `HOST_UNSUPPORTED`）。`octo-task-bridge` 已在 M10-A-10 删除（**插件数 8 → 7**） | XS |
| 6 | `packages/octo-agent-presets/index.js` | registry `default` = `delegable[0].name`；异步 `fetch` 后逐个 `register` | **N1/N2**：`default` 变成**每会话创建/恢复都必需**；未注册 id → `agent-preset/not-found`；按方案①需新增**主会话直通 preset**（无 persona、无 tools 插件）并保证首条 prompt 前可解析 | M（**阻断项**） |
| 7 | `packages/opencode/src/runtime/profile.ts:92-97` | `insert id: mcp-manager` + `inject: [credentials]` | 0.3 sdk-app 已 insert 同 id 行 → 改 **patch**（或删该 insert）；`mcpManager:false` 开关语义需重新定义（0.3 下 `/capabilities.mcpManager` 恒 true，已实机证实） | S |
| 8 | `packages/opencode/src/runtime/profile.ts:104-114` | `insert id: agent-preset-registry` + `config.default` | 0.3 base 已有该行（`disabled: true`）→ 改 **patch**（`disabled: false` + `config.default`）；实机已证「保留 insert = 后写者胜出、单实例、无告警」，仍应改 patch | S |
| 9 | `packages/opencode/src/runtime/profile.ts:117-124` | `- id: skill-filesystem` + `customSkillDirs` | patch 会**整段替换 config** → 必须把 sdk-app 注入的 **dsh-doc 技能目录**一并写入 `customSkillDirs` | S |
| 10 | `packages/opencode/src/runtime/profile.ts`（新增行） | 无 | 新增 `dsh-api-settings-controller`（见 #2）；按 D-14 决定是否加 `- id: tool-fs` + `config: { applyPatch: false }`（0.3 base 不再关闭，模型会多出 `apply_patch`）；按 D-15 决定是否 `tool-cordis disabled: true`、`action-cards config.enabled: false`、推荐类 `disabled: true` | S |
| 11 | `packages/opencode/src/runtime/process.ts:95,117,123` | Node `>= 24.9.0` 断言 | `^24.22.3 \|\| >=26.13.1`（**Node 25 不支持**） | XS |
| 12 | `packages/desktop/scripts/stage-runtime-resources.ts:16,68,77` | Node ≥24.9 门槛；`EXPECTED_DSH = 0.2.2-rc.5` | Node 门槛同上；`EXPECTED_DSH = 0.3.0-rc.2`；`OCTO_DSH_SOURCE` 必须指向**解压后**的 `node_modules`（ASAR 内无法 `cpSync`）；同步 `verify-runtime-resources.ts` / `verify-packaged-runtime.mjs` | S |
| 13 | `packages/opencode/src/runtime/memory.ts:453-457` | `agent-preset/selected` 分支：`options.agent === undefined` 时把 `agent` 改成 `data.agentPreset`（已实读确认） | C.5-4：0.3 在**投影未记录**时自动追加 `agent-preset/selected`；**新会话**（0.3 SDK 把 preset 写进 header）不触发，**升级前会话与 `migrateSession` 产出的会话**首轮触发 → 复核该分支与 `session-view.ts` 传参（是否需要显式传 `options.agent`） | S（复核 + 可能改） |
| 14 | `packages/opencode/src/runtime/session-resolve.ts:22,88` | 读列表项 `parentSessionId`（已实读确认，注释明示「列表项只有 `parentSessionId` 与 `origin`」） | 复核：header 字段是 `parentSession`、列表项是 `parentSessionId`（两侧未变）；0.3 新增 `origin: 'side'` 等不影响 | XS（复核） |

## 2. 实施顺序（裁决后）

1. **B-2a 机械改造**：#1、#2、#4、#5、#11、#12（不改语义）。
2. **B-2b profile**：#7、#8、#9、#10（含 D-14 / D-15 决定）。
3. **B-2c N1 方案①**：#6（主会话直通 preset + 注册完成前不放行首条 prompt）+ #13 复核。
4. **B-3 spike（AT-24）**：在 0.3 上跑通 prompt + 工具 + 委派 + 取消 + 停止确认 + 历史读取 + 附件/图片。
5. **B-4 全量回归**：`test/runtime`（真实 DSH 0.3）/ `test/server` / app / desktop；**M10-0 与 M10-A 的 AT 清单在 0.3 上重跑**（结论可能变化，逐条更新 `m10/AT_CHECKLIST.md`）。
6. **B-5 打包源固化**：去掉 `~/dsh-spikes/...` 默认路径，改为版本 + 校验和 + 缓存；干净环境可复现打包。
7. **B-6 ADR / 回滚 / 护栏**：记录升级范围、回归面、回滚方式（切回 0.2.2 锁定版本 / `OPENCODE_RUNTIME=in-tree`）、数据兼容性（会话格式仍 v4；迁移器写入的 12 类事件仍存在）、四个护栏的明确决定。

## 3. 已确认「无需改」的范围（避免误判）

`sessionPersistence`（`create/open/list/stat`）、`sessionController` 主体、SDK JSON-RPC 方法集与通知、Session 事件名与载荷（仅新增 `action-cards/decision`、`workspace-root/change`）、会话格式 v4、`LlmAdapter` 成员与签名（除 `imageRequestTarget`）、`ctx.mcpManager.register/list`、`ctx.attachments.admitEncodedFile/readImageRequest`、`tool-subagent.allowedAgentPresets` / `compaction-basic` / `permission-presets` / `skill-filesystem.customSkillDirs` 的 config 字段、`SessionListValue`（仍无 cursor → M9-26 结论仍成立）。

## 4. 风险与回滚

- **回滚**：锁定版本切回 `0.2.2-rc.5`（`EXPECTED_DSH`）或 `OPENCODE_RUNTIME=in-tree`；会话格式仍 v4，**数据无需迁移**。
- **不可回退项**：`dsh-session-persistence-sqlite`（本次不启用）；已迁移会话的 `--remigrate`（R-137）。
- **升级期间不做**：与 0.3 无关的重构、0.3 独有能力的全量接入（按候选清单排期，优先 `agentTeams` / `goals` / `timeline` / `session-data`）。

## 5. 未决（需用户裁决）

| 编号 | 决策 | 本计划假设 |
| --- | --- | --- |
| **D-12** | N1 处置方案 | **方案①**（主会话直通 preset + 注册完成前不放行） |
| D-13 | `restrict` 语义变化（`allow` 只接受继承名 / `deny` 不校验） | 复核 C-5 后的纯 `deny` 路径仍满足 |
| D-14 | `tool-fs.applyPatch` | 显式 `false`（与 0.2.2 一致），`apply_patch` 留到 M10-C-4 去重 |
| D-15 | sdk-app 新增 `action-cards` / 推荐 / `tool-cordis` | **全部关闭** |
| D-16 | `sdk-jsonrpc-server.startupWaitMs: 5000` 对首条 prompt 时延 | 先在 0.3 spike 上**实测**再定 |

---

## 6. 第五十七批：对照 0.3 **机器可读 API 目录**核验改造面（只读，未实施）

0.3 包内自带 `dsh-cordis-host-runner/src/api-catalog.ts`（机器可读的 API 目录），本轮用它**逐条核验**本计划的改造项：

| 计划项 | 0.3 实际（catalog / package.json） | 判定 |
| --- | --- | --- |
| #1 `tools.definitions()` → `getAll()` | `ToolRegistry { register(tool); include(registry); get(name, scope?); getAll(scope?: ScopeKey): readonly ToolDefinition[] }`（`:13602`）；`ToolsService` 同（`:13638`）——**`definitions` 已不存在** | ✅ 计划正确 |
| #2 `sessionController.modelCatalog()` → `ctx.modelController.catalog()` | 目录中 `key: 'modelController'`（`:3494`），方法含 `@Remote catalog(): Promise<ModelCatalog>` | ✅ 计划正确 |
| #2/#10 profile 需新增 `dsh-api-settings-controller` | 该包**真实存在**（`@deepseek-ai/dsh-api-settings-controller@0.3.0-rc.2`）；`dsh-sdk-app` **未引用**它，只有 client 包（`dsh-client-ui-model-selection`、`dsh-client-ui-settings-subagent`）引用 → **必须由我们自行挂载** | ✅ 计划正确（且确认「不在 sdk-app」） |
| #4 `imageRequestTarget` 字段 | `export interface ImageRequestTarget { width: number; height: number; maxImageBytes: number; imageTargetBytes: number }`（`:9673-9674`） | ✅ **逐字段一致**（`maxBytes` 方案确为硬失败） |
| #5 `ctx.tools.register(entry)` / `host: 'independent'` | `register(tool: ToolDefinition): () => void`（**无 options**）；`ToolDefinition.host?: ToolHostMode`，`ToolHostMode = 'bound' \| 'explicit' \| 'independent'`（`:13577`）；另有 `setRoot(registry)` / `setHosts(registry)` / `include(registry)` | ✅ 计划正确（`independent` 是合法取值） |
| #3 `restrict` 语义（D-13） | 描述原文：*“`allow` names must be ones an inherited registration or inclusion can offer… `deny` accepts any name, so a scope can deny a tool before anything offers it.”*（`:5860`） | ✅ 与计划一致；**我们只用 `deny`（M10-C-5 后经宿主 permission-mask）→ 兼容** |
| #11/#12 Node 门槛 | `engines.node = "^24.22.3 \|\| >=26.13.1"` | ✅ 计划正确（Node 25 不支持） |

**新发现（需写进 B-3 spike 的验证清单）**：

1. 目录对 `setRoot` 的描述含 **`ToolCompositionError`** 语义：*“A root must not include or read `ctx.tools`: such a read fails with `ToolCompositionError` when the root is selected…”*——
   我们的 `octo-agent-tools` 不是 root（只调 `getAll()`），但**需在 spike 中确认没有误入 root 语义**；
2. `ToolsService` 新增 `guard(guard)` / `checkGuards(exec)` 与 `execute(input: ToolBatchInput)`——**批量执行**语义需在 spike 中确认与现有工具桥的兼容（我们目前按单工具调用假设）。

**仍未核验（属 B-3 实机 spike）**：profile 行冲突（`mcp-manager` / `agent-preset-registry` / `skill-filesystem` 的 insert→patch）、**N1**（0.3 每会话挂 agent preset 的实际行为）、`startupWaitMs` 对首条 prompt 时延、`applyPatch` / `action-cards` / `tool-cordis` 的实际暴露面。

⇒ 结论：**本计划的 14 个改造项中，7 项已由 0.3 API 目录逐条证实**（含 3 项此前只是「据任务书附录 C」的假设），其余 7 项必须在 spike 中实机确认。
