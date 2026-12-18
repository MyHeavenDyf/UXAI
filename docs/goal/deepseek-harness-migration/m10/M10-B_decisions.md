# M10-B 升级决策点草案（待用户裁决；未裁决前不启动 M10-B-2 的代码改造）

- 日期：2026-12-18　分支：`exp/harness-base-switch` @ `3c0271eca`
- 依据：`m10/M10-B-1.md`（只读 spike，附录 C.5 八项 + N1…N5）、任务书 §5 M10-B（行 183-196）与附录 C
- 性质：**决策点登记 + 建议**。按任务书纪律「实现中发现结论不可行或出现新决策点，先提出并停下相关项」，
  **M10-B-2 的代码改造在 D-12 裁决前不启动**（N1 是行为级破坏，改造后无法在 0.3 上跑通会话来验证）。
- 已锁定（不可更改）：**不采用 `dsh-sdk-preset` bundle**；**本次不启用 `dsh-session-persistence-sqlite`**。

## D-12（阻断级）N1：0.3 在**每个会话**上挂载 agent preset

**事实**（`m10/M10-B-1.md` §4 N1，两侧源码核验）：
- 0.2.2 的 SDK JSON-RPC 服务明确「不做 preset 组合」；0.3 在 `createSession` / `resume` 时
  `presets.resolve()` → `presets.mount(agentCtx, …)`。
- 后果：① OctoAgent **主会话**会跑在 `agentPresets.default`（= `service.ts:786` 的 `delegable[0].name`）之下 →
  `octo-agent-persona`（`complete: true`，**整段替换 system prompt**）+ `octo-agent-tools`（工具掩码）作用到主会话；
  ② `octo-agent-presets` 异步 `fetch` 后才 `register`，**首条 prompt 早于注册完成 → `agent-preset/not-found`，会话创建失败**；
  ③ `default` 指向的 agent 被删/改名后，**所有新会话与所有恢复会话**都会 `agent-preset/not-found`；
  ④ 升级前会话与 `migrateSession` 产出的会话仍会触发 `agent-preset/selected` 自动追加（→ `memory.ts:453` 的 agent 归属变化）。

| 选项 | 做法 | 代价 / 风险 |
| --- | --- | --- |
| **①（建议）主会话直通 preset** | 为「主会话」注册一个**无 persona、无 tools 插件**的直通 preset 作为 registry `default`；委派仍用 OctoAgent agent preset（子会话显式 `agentPreset`） | 需新增一个 inert preset 并保证**首条 prompt 前已注册**（`octo-agent-presets` 同步注册占位 default，或 runtime 启动后等注册完成再放行）；回归必须覆盖「主会话 system prompt 与工具清单」 |
| ② 不挂 registry | 保持 base 的 `agent-preset-registry` `disabled: true`，**放弃 `agent_preset` 委派** | 失去 DSH 原生 agent preset 委派（与 D2「工作台建在原生」冲突），不可接受 |
| ③ 接受默认 preset 作用于主会话 | 让 `delegable[0]` 成为主会话 preset | 主会话 system prompt 被整段替换、工具被掩码，产品行为突变；需重做 persona/工具策略，回归面最大 |

**建议**：**①** + 「注册完成前不放行首条 prompt」（或在 `octo-agent-presets` 内同步注册占位 default）。
**未裁决前不实现**。实机确认列入 M10-B-3（AT-24）。

## D-13　N3：`restrict({allow})` 的「继承名」与异步工具

**事实**：0.3 只校验 `allow`（且只接受**继承**名，own-layer 名必然抛错），`deny` 不再校验；
`octo-agent-tools` 现有 1s 重试只在「当时一个工具都不可见」时触发，**「部分可见」不会重算 allow**。
**建议**：工具桥注册完成（`registered N tools`）后**重跑一次 `install()`**；`allow` 只放已确认存在的继承名。
（与本轮 M10-A-5「工具清单与权限掩码动态化」同源，A-5 在 0.2.2 上的实现不要写死 0.2.2 的校验行为。）

## D-14　`tool-fs` 的 `applyPatch`

**事实**：0.3 base 不再关闭 `applyPatch`，实机 `getAll()` 已含 `apply_patch`，与产品侧 `edit` 工具语义重叠（N5）。
**建议**：**显式 `- id: tool-fs` + `config: { applyPatch: false }`**，保持与 0.2.2 一致；是否把 `apply_patch` 纳入产品工具面留到 M10-C-4 去重时决定。

## D-15　sdk-app 新增的 `action-cards` / `creation-recommendations` / `plugin-recommendations` / `tool-cordis`

**事实**：`tool-cordis` 让模型可见 `cordis_inspect`（底座自省）；推荐类插件可能在最终回复里带推荐块。
**建议**：**全部关闭**（`tool-cordis disabled: true`；`action-cards config.enabled: false`；推荐类 `disabled: true`）——
产品面不需要底座自省与推荐块，且会污染最终回复与 token。需在 M10-B-2 实机确认关闭后无副作用。

## D-16　`sdk-jsonrpc-server.startupWaitMs: 5000` 对首条 prompt 时延

**事实**：该等待只等 MCP，不等 preset（N1-2）；R-93（冷启动 +2.7s）与 R-92 性能预算按既有决定不优化，但**必须按 M10-J-2 口径复测**。
**建议**：先在 0.3 spike 上**实测**首条 prompt 时延（分项：排队 / runtime 启动 / 历史投影 / 首屏 / 首 Token），再决定保留 5s、缩短或关闭。
**本条不预设结论**，缺实测即标未执行。

## D-17（必改，无选项）profile 行冲突与覆盖

- `mcp-manager`：0.3 sdk-app 已 insert 同 id 行 → **改为 patch**（或删掉该 insert）；`mcpManager:false` 开关语义需重新定义（0.3 下 `/capabilities.mcpManager` 恒 true，已实机证实）。
- `agent-preset-registry`：0.3 base 已有该行（`disabled: true`）→ **改 patch**（`- id: agent-preset-registry` / `disabled: false` / `config.default: …`）。
  实机已证：保留 insert 是**后写者胜出、单实例、无告警**（C.5-1），但仍应改 patch 以免依赖隐式行为。
- `skill-filesystem`：patch 会整段替换 config → **必须把 sdk-app 注入的 dsh-doc 技能目录一并写入 `customSkillDirs`**。
- `dsh-api-settings-controller` 行（`ctx.modelController.catalog()` 的来源）只存在于 `dsh-web-app` bundle → **profile 必须新增该行**（C.5-6 已核验返回与旧 `modelCatalog()` 逐字段同形）。

## D-18　M10-B-2 的改造清单（裁决 D-12 后执行）

1. `octo-runtime`：`ctx.tools.definitions()` → `getAll(scope?)`；`sessionController.modelCatalog()` → `ctx.modelController.catalog()`；`control.ts` 路由同步。
2. `octo-agent-tools`：`definitions()` → `getAll()`；`allow` 只能含继承名（D-13）。
3. `octo-model-bridge:145`：`imageRequestTarget` → `{ width, height, maxImageBytes, imageTargetBytes }`（**硬失败项 N4**）。
4. `octo-tool-bridge` / `octo-task-bridge`（若 A-10 尚未删除）：声明 `host: 'independent'`。
5. `octo-agent-presets`：确保 registry `default` 在首条 prompt 前可解析（D-12）。
6. `profile.ts`：D-17 四项 + D-14 / D-15。
7. `process.ts` 与打包脚本：Node 门槛 `^24.22.3 || >=26.13.1`（**Node 25 不支持**）；`EXPECTED_DSH = 0.3.0-rc.2`；`OCTO_DSH_SOURCE` 必须指向**解压后**的 `node_modules`。
8. 改造期保留 `OPENCODE_RUNTIME=in-tree` 回退；**M10-0 / M10-A 的 AT 清单在 0.3 上重跑**（M10-B-4）。

## 未执行 / BLOCKED

- 上述 D-12…D-16 **均未实现**；D-17/D-18 为待执行清单。
- 0.3 spike 装置（`.tmp/dsh03`、`.tmp/spike-m10b1`）已就绪，但**未跑通完整 turn**（AT-24 未执行）。
