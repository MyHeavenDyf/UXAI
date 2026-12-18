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

---

## 7. 第五十八批：profile 行冲突逐条核验（0.3 的 `cordis.patch.yml`）

0.3 的 profile 由 `dsh-base/cordis.patch.yml` + `dsh-sdk-app/cordis.patch.yml`（+ `dsh-web-app`）定义，本轮逐条核验本计划的 #7–#10 与 D-14/15/16：

| 计划项 | 0.3 实际（文件:行） | 判定 |
| --- | --- | --- |
| #7 `mcp-manager` insert → patch | **sdk-app `:131-134`**：`insert: - id: mcp-manager / name: '@deepseek-ai/dsh-mcp-manager' / inject: [credentials]` —— 与我们 `profile.ts:96` 的 insert **形状完全相同** → 必须改 **patch**（否则 id 冲突） | ✅ 计划正确；**同时纠正**：我们 `profile.ts:28,93` 的注释「only declared in the web-app bundle by default」在 0.3 已过时（sdk-app 也声明了） |
| #8 `agent-preset-registry` insert → patch | **base `:185-187`**：`- id: agent-preset-registry / name: '@deepseek-ai/dsh-agent-preset-registry' / **disabled: true**` | ✅ 计划正确（patch 需 `disabled: false` + `config.default`） |
| #9 `skill-filesystem` patch 会整段替换 config | **sdk-app `:73-80`**：`- id: skill-filesystem` + `config.customSkillDirs: [ <js 表达式解析 dsh-doc 路径> ]`（注释：*“The skill catalog lists dsh-doc, as the Desktop standard, PTC, and Creator presets do”*）；base `:331-332` 只 insert 无 config | ✅ 计划正确，且**合并来源已定位**：必须把 sdk-app 注入的 **dsh-doc 目录**并入我们的 `customSkillDirs`（我们 `profile.ts:121` 的 patch 会覆盖它） |
| #10 / D-14 `tool-fs.applyPatch` | **base `:315-316`**：`- id: tool-fs`（**无 config**）；`dsh-tool-fs` README：*“`applyPatch` | value of `edit`”*，而 `edit` 默认 `true` → **0.3 默认注册 `apply_patch`** | ✅ 计划正确：须显式 `applyPatch: false` 才与 0.2.2 一致 |
| D-15 `action-cards` / 推荐 / `tool-cordis` | **sdk-app**：insert `action-cards` + `creation-recommendations` + `plugin-recommendations`（注释：*“Training profiles can omit both skills with an action-cards patch setting config.enabled to false”*） | ✅ 确认存在；`tool-cordis` 需在 spike 中确认是否默认挂载 |
| D-16 `startupWaitMs` | **sdk-app** `sdk-jsonrpc-server` 行：`startupWaitMs: 5000`（注释：*“Clients prompt right after initialize; MCP servers that connect within this wait reach the first prompt”*） | ✅ 确认默认值；时延影响仍需实测 |

**新增需注意的 0.3 行（spike 观察项）**：

- sdk-app `:5-8` `- id: system-prompt` + `config.personaPrefix`（*“You are a coding agent powered by the {{model}} model.”*）——**与 N1（preset persona）叠加**，会共同影响主会话 system prompt；
- base 新增/变化：`storage` / `storage-json`、`session-projection`、`fs-observation-policy`（`disabled: true`）、`tool-fs-search`（`sampleOverCapGlobResults: false`）、`agent-instructions`（`maxBytes: 65536`）、`upstream-skills`；
- sdk-app 新增：`office-kit` / `tool-document`（**会向模型注册 Office 工具**）、`connection`、`tool-plugin-manager`（`disabled: false`）、`session-title-llm`（`disabled: true`）、`hmr`（`disabled: true`）。

⇒ 至此本计划 14 项中 **11 项已由 0.3 源码/目录静态证实**（#1–#5、#7–#12 与 D-14/15/16），**剩余 3 项必须实机**：
**N1**（每会话挂 preset 的实际行为与首条 prompt 竞态）、`startupWaitMs` 对首条 prompt 的时延、`tool-cordis` 是否默认暴露给模型。

---

## 8. 第六十批：**N1 机制**与 `system-prompt` 前缀的源码核实（只读）

### 8.1 N1 的机制（0.3 `agentPresets` 服务，api-catalog `:160-260`）

| 方法 | 语义（原文摘要） | 对我们的含义 |
| --- | --- | --- |
| `mount(ctx, id?)` | *“Bind an unpublished Agent to the current preset revision.”*，`id` = *“Requested preset, **or the default**.”* | **每个 Agent 都会被挂到一个 preset**（不传 id 就用 default） |
| `resolve(id?)` | *“Resolve an identity without starting an Agent.”*；**throws `agent-preset/no-default`** when `id` is omitted and no default is configured | 没有 default 且不显式传 id → **直接报错**（首条 prompt 竞态的根因） |
| `select(agent, preset)` | **throws `agent-preset/locked`** *“once the Session's preset is fixed.”* | 会话的 preset **一旦确定即锁定**（不可中途换） |
| `presetForSession(session)` | *“Read the preset recorded for a Session, including selections no longer in the roster.”*（可返回 `null`） | 会话**记录** preset；升级前会话可能为 `null`（→ 0.3 恢复时如何处理需 spike 验证） |
| `composeFrom(ctx, parent)` | *“Join a child to the exact revision retained by its parent.”* | 子 Agent **继承父的精确 revision**——委派流程需确认是否要显式传 preset id |
| `register(definition)` | *“Register and eagerly load a definition; activation failure remains visible in the roster.”* | 注册是**异步且可能失败**的 → 「注册完成前不放行首条 prompt」是必要的 |

⇒ **N1 机制成立且比 B-1 记录的更具体**：不是「可能挂 preset」，而是**每个 Agent 必挂 preset**（默认或显式），且会话级**锁定**。

### 8.2 D-12 选项①的可行性细化

1. **必须存在 default**：`resolve/mount` 在无 default 且无显式 id 时抛 `agent-preset/no-default` → 我们的 registry `config.default` 必须在**任何会话创建/恢复之前**就绪（这正是 B-1 记录的竞态）；
2. **直通 preset 可行**：注册一个**子插件列表为空**的 preset（无 persona、无 tools）作为主会话 default → 主会话不被 persona/工具掩码改写；
3. **但会引入新前缀**：sdk-app 的 `- id: system-prompt` 带 `config.personaPrefix: "You are a coding agent powered by the {{model}} model."`
   ——`dsh-system-prompt` README：*“`personaPrefix` | `''` | Global persona prefix template at order `0`, **before first-party guidance**”*，
   且 *“read at each assembly”* ⇒ **直通 preset 下主会话 prompt 会被加上这句前缀**；
4. ⇒ **新增子决策（D-12-1）**：`system-prompt.personaPrefix` 怎么处理——① patch 为 `''`（保持 0.2.2 行为）；② 改成我们自己的产品前缀；③ 接受默认句。
   另注意 `system-prompt` 还有 `personaSuffix`（order 10200）与 `toolOrder`（含 `'<unlisted-tools>'` 兜底项），会影响**模型可见的工具顺序**。

### 8.3 仍未核验（必须实机）

- 升级前会话（`presetForSession` 为 `null`）在 0.3 恢复时的行为；
- 子 Agent 是否需要显式传 preset id（`composeFrom` 继承父 revision 的实际效果）；
- `register` 失败时 roster 的可见性与首条 prompt 的关系（我们的「注册完成前不放行」是否足够）；
- `startupWaitMs` 时延、`tool-cordis` 是否默认暴露给模型。

---

## 9. 第六十一批：`tool-cordis` 默认挂载与 `tool-subagent` 兼容性核验（只读）

### 9.1 `tool-cordis`（D-15）——**0.3 sdk-app 默认 insert**

`dsh-sdk-app/cordis.patch.yml:122-123`：

```yaml
- insert:
    - id: tool-cordis
      name: '@deepseek-ai/dsh-tool-cordis'
```

⇒ 0.3 的 sdk profile **默认向模型暴露 `cordis_inspect`**（`tool-cordis`）。D-15 的「全部关闭」现在有了直接依据：
需在 profile 里显式 `- id: tool-cordis` + `disabled: true`（与 `action-cards` / 推荐类一并处理）。

### 9.2 `tool-subagent`——**无影响**（0.2.2 与 0.3 行为一致）

0.3 `dsh-tool-subagent/src/index.ts:153-163`：

```ts
for (const field of ['persona', 'toolFilter']) {
  if (Object.hasOwn(config, field)) throw new Error(`tool-subagent: ${field} is no longer supported; …`)
}
const presets = new SubagentPresetSelection(config)
if (presets.configured && ctx.get('agentPresets') === undefined)
  throw new Error('tool-subagent: agent preset selection requires the agent-presets service')
```

- **对照 0.2.2**（`.tmp/dsh/.../dsh-tool-subagent/src/index.ts:150-152`）——**同样**拒绝 `persona`/`toolFilter`
  ⇒ 这**不是** 0.3 的破坏性变更；
- 我们的 profile 行（`profile.ts:153-161`）只发 `provider: spawn` / `toolName: subagent` / `allowedAgentPresets: [...]`
  → **既不含被拒字段，也满足「preset 选择需 `agentPresets` 服务」**（我们挂 `agent-preset-registry`）→ **无影响** ✅；
- `allowedAgentPresets` 在 0.3 仍是合法字段（schema 默认 `undefined`）✅；
- 子 Agent 的 preset 解析：`:295 const agentPreset = presets.resolve(args)`、`:345 …agentPreset === undefined ? {} : { agentPreset }`
  ⇒ **不传 `agentPreset` 时是否走 `composeFrom` 继承父 revision，需在 spike 确认**（与 §8.3 的第 2 项合并验证）。

### 9.3 静态核验汇总（更新）

| 类别 | 项 | 状态 |
| --- | --- | --- |
| API 形状 | #1 `getAll` / #2 `modelController.catalog` / #4 `ImageRequestTarget` / #5 `register`+`host` / #3 `restrict` 语义 | ✅ 0.3 目录逐条证实 |
| profile 行 | #7 `mcp-manager` / #8 `agent-preset-registry(disabled:true)` / #9 `skill-filesystem`(sdk-app 注入 dsh-doc) / #10 `tool-fs`(applyPatch 默认取 edit) | ✅ patch yml 逐条证实 |
| 护栏 | D-14 `applyPatch` / D-15 `action-cards`+推荐+**`tool-cordis` 默认挂载** / D-16 `startupWaitMs: 5000` | ✅ 证实 |
| 打包 | #11/#12 Node 门槛 | ✅ |
| N1 机制 | `mount`/`resolve`/`select`/`presetForSession`/`composeFrom`/`register` | ✅ 源码证实（§8） |
| 兼容性 | `tool-subagent`（0.2.2/0.3 一致，无影响） | ✅ |
| **必须实机** | 升级前会话（preset=null）恢复行为；子 Agent 是否需显式传 preset id；`register` 失败与首条 prompt 的关系；`startupWaitMs` 时延 | ⏳ B-3 spike |

---

## 11. 第六十四批：D-12 选项①的**机制可行性**核实（只读）

### 11.1 preset 的形状（0.3 `PresetDefinition`，api-catalog `:11165-11167`）

```ts
export interface PresetDefinition {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly order?: number;
  readonly plugins: readonly (Omit<EntryOptions, 'id' | 'disabled'> & { id?: string; disabled?: … })[];
}
```

⇒ preset = `{ id, plugins: [...] }`，**`plugins` 是必填数组**；**空数组在类型上合法** → 「直通 preset（无 persona / 无 tools）」在**类型层面可行**（是否在 mount 时报错仍需实机确认）。

### 11.2 registry 的 default 配置（字段名未变）

0.3 `dsh-agent-preset-registry/src/index.ts:55-58`：

```ts
static Config = z.object({
  default: z.string(),                 // 0.2.2 是 z.string().required()
  selectedDefault: z.string().volatile(),
})
…
get defaultId(): string | undefined { return this.config.selectedDefault.get() ?? this.config.default }
private requested(id: string | undefined): string {
  const wanted = id ?? this.defaultId
  if (wanted === undefined) throw new RemoteError('agent-preset/no-default', 'No default agent preset is configured. Specify a preset or configure `default`.', { available: [...this.definitions.keys()] })
  return wanted
}
```

⇒ **字段名 `default` 未变**（我们 profile 仍发 `config.default`）✅；0.3 把 `default` 从**必填**改为**可选**，
未配置时 `defaultId` 为 `undefined` → `requested()` 抛 `agent-preset/no-default`（与目录描述一致）——
**我们本来就配置了 `default`，因此不受影响**，但也说明「default 必须先就绪」是硬要求。

### 11.3 0.3 新增的自动记录行为（对应计划 #13）

`recordComposition(agent)`（`:81-89`）：

> *“Record the preset an Agent is composed under **when its Session's log names none**, so the turn about to start runs under a logged composition.”*

在 `agent/status === 'running'` 时，若会话的 `agent-preset/selected` 投影为 `null`，就 `append('agent-preset/selected', { agentPreset: composed })`
⇒ **升级前会话/迁移会话的首轮会自动写入 preset 记录**——正是计划 #13（`memory.ts:453-457` 的 agent 归属分支）要复核的行为，**源码已证实**。

另：registry 还注册了第二个投影 `agentPresetSelectableProjectionDefinition`（状态 `'unrecorded' | 'recorded' | 'started'`），
可供产品侧判断「是否还允许用户改选 preset」（会话 preset 一旦固定即 `agent-preset/locked`）。

### 11.4 结论（选项①）

| 要素 | 状态 |
| --- | --- |
| `config.default` 字段名 | ✅ 未变（0.2.2 必填 → 0.3 可选，我们始终配置） |
| 直通 preset（`plugins: []`） | ✅ 类型层面合法；**mount 行为需实机** |
| 「default 必须先就绪」 | ✅ 源码证实（否则 `agent-preset/no-default`） |
| 会话级锁定 | ✅ `agent-preset/locked`（§8） |
| 自动补记 `agent-preset/selected` | ✅ 源码证实（§11.3）→ 计划 #13 成立 |
| `system-prompt.personaPrefix` 会进主会话 | ✅ 源码证实（§8.2）→ 子决策 **D-12-1** |

⇒ 选项①的**机制**已全部静态证实；剩下的都是**运行时行为**（空 plugins 的 mount、注册竞态、首条 prompt 时序）。

---

## 12. 第六十五批：B-1 的 N1–N5 全部静态证实（含 0.2.2↔0.3 源码 diff）

| B-1 条目 | 0.3 证据 | 状态 |
| --- | --- | --- |
| **N1** 每会话挂 agent preset（主会话 prompt/工具掩码被改写） | `agentPresets.mount(ctx, id?)`（每个 Agent 必挂，默认或显式）；`select` 固定后 `agent-preset/locked`；`recordComposition` 自动补记（§8/§11） | ✅ 机制证实；**效果**仍需实机（V5） |
| **N2** `default` 从「委派才需要」升为「每会话必需」 | `requested()` 无 default → `agent-preset/no-default`（`dsh-agent-preset-registry/src/index.ts:99-107`）；未知 id → **`agent-preset/not-found`**（同文件 `:250` / `:264` / `:279`） | ✅ 两种失败模式都证实 |
| **N3** `restrict({deny})` 语义变化 | **0.2.2**（`dsh-tools/src/index.ts:180-185`）：`unknown = [...allow, ...deny].filter(!known)` → **allow 与 deny 都校验**，未知即抛错；**0.3**（`:290-294`）：`unknown = (allow ?? []).filter(!known)` → **只校验 allow，deny 不再校验**（错误文案也从 "unknown global tool" 变为 "unknown inherited tool"） | ✅ **源码级 diff 证实**；我们只用 `deny` → 变宽松但兼容 |
| **N4** `imageRequestTarget` 是运行时硬失败 | `ImageRequestTarget { width, height, maxImageBytes, imageTargetBytes }`（§6） | ✅ 逐字段证实 |
| **N5** `apply_patch` 已在 0.3 base 工具集 | base 挂 `tool-fs` 且无 config；`applyPatch` 取 `edit` 的值（默认 true）（§7） | ✅ 证实 |

⇒ B-1 记录的 **N1–N5 全部由 0.3 源码/目录静态证实**；剩下的都是**运行时效果**（V1–V5 那类实机验证：主会话实际 prompt/工具面、注册竞态、首条 prompt 时序、空 plugins 的 mount）。
