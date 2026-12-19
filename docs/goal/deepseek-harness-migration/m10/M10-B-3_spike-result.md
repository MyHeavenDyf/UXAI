# M10-B-3 升级 spike 结果（DSH 0.2.2-rc.5 → 0.3.0-rc.2）

- 日期：2026-12-19（第一百一十八批）　授权：用户裁决 **D-12=①、D-12-1=①**
- 环境：`.tmp/dsh03/dsh` = **0.3.0-rc.2**（node `v24.22.3`）；对照 `.tmp/dsh` = 0.2.2-rc.5
- 命令（`packages/opencode`）：
  `OCTO_DSH_BIN=<0.3 bin> OCTO_NODE_BIN=$PWD/../../.tmp/node24 OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bun test test/runtime --timeout 300000`

## 1. 结论：**spike 通过**（两个版本全量 0 fail）

| 运行时 | 结果 | 用例 / 文件 | 退出码 | 耗时 |
| --- | --- | --- | --- | --- |
| **0.3.0-rc.2** | **640 pass / 9 skip / 0 fail** | 649 / 94 | 0 | 706.4s |
| **0.2.2-rc.5**（回归） | **640 pass / 9 skip / 0 fail** | 649 / 94 | 0 | 518.1s |

首轮 spike（未适配前）：0.3 上 **630 pass / 9 skip / 10 fail**。10 条失败全部定位并修复（见 §3）。
（+1 用例 = 新增的 0.3 profile 单测；此前 0.2.2 口径为 639 / 648。）

## 2. 实施内容

### 2.1 profile 0.3 分支（`src/runtime/profile.ts`，版本感知）
`ensureProfile` 新增 `dshVersion`（由 `readDshVersion(dshBin)` 读取 `<dsh>/package.json`）与
`passthroughPresetId`；`isDsh03()` 决定行形状，**0.2.2 行为完全不变**（原单测仍绿）：

| 行 | 0.2.2 | 0.3 |
| --- | --- | --- |
| `mcp-manager` | insert | **不再 insert**（sdk-app 已 insert 同 id，insert 会冲突） |
| `agent-preset-registry` | insert + `default: <首个可委派 agent>` | **patch**：`disabled: false` + `default: "octo-passthrough"`（**D-12 ①**） |
| 直通 preset | — | **新增 insert**：`@deepseek-ai/dsh-agent-preset` + `config: { id: octo-passthrough, plugins: [] }` |
| `system-prompt` | — | **patch**：`config: { personaPrefix: '' }`（**D-12-1 ①**） |
| `tool-fs` | — | **patch**：`config: { applyPatch: false }` |
| `action-cards` / `creation-recommendations` / `plugin-recommendations` / `tool-cordis` | — | **patch**：`disabled: true`（模型不可见 `cordis_inspect`） |
| `skill-filesystem` | 只写我们的目录 | **保留 sdk-app 注入的 dsh-doc 目录**（我们的 patch 会整段替换 `config`） |

**D-12 ① 的「注册完成前不放行首条 prompt」由构造保证**：直通 preset 是**声明式行**（profile 加载即注册），
主会话的 default 解析不会撞上我们插件的**异步**注册竞态；异步注册的只有**委派** preset（`tool-subagent` 用）。

### 2.2 API 适配（3 处，均版本兼容）

| 位置 | 0.2.2 | 0.3 | 影响 |
| --- | --- | --- | --- |
| `octo-runtime` `GET /tools` | `tools.definitions(scope?)` | `tools.getAll(scope?)`（两者都试） | 修好 **4** 条 per-preset MCP 作用域 / 动态掩码测试 |
| `octo-model-bridge` `imageRequestTarget` | `{ width, height, maxBytes }` | 同时给 `maxImageBytes` + `imageTargetBytes` | 修好图片到达 provider 的测试 |
| `octo-runtime` `GET /session/model-catalog` | `sessionController.modelCatalog()` | `ctx.modelController.catalog()`，**不可用时自投影**（见 §3.1） | 修好 model catalog 与 M10-0-3b（`supported` 列表） |

## 3. 关键发现

### 3.1 **`dsh-api-settings-controller` 在我们的 composition 里未激活**（0.3）

探针（临时插桩，已移除）实测：

```
settingsController=false  modelController=false  credentialsController=false
llm=true  agentDefaultModel=true  typertGateway=true
```

- 依赖（`llm` / `agentDefaultModel` / `typertGateway`）**全部在**，但该包的三个服务**都没注册**；
- 我们的 profile **确实**写了该行；即使把它**链接进 profile 的 `node_modules`** 并改用 web-app 的行 id
  `settings-controller`（`dsh-web-app/cordis.patch.yml:164-165` 同形），结果**相同**；
- 因此 `ctx.modelController.catalog()`（0.3 官方路径）**不可用**；
- **处置**：控制面 `GET /session/model-catalog` 增加**自投影兜底**——用 `ctx.llm.listProviders()` /
  `listModels()` / `resolveModelInfo()` + `ctx.agentDefaultModel.currentSelection()` 生成与 DSH
  `buildModelCatalog()` **同形状**的 `{ default, routableProviders, groups, failures }`；
  官方路径可用时优先走官方。测试通过（`the DSH model catalog lists the bridged models`）。
- **未解决**：该行为何不激活（0.3 侧行为 or 我们 composition 缺 settings-domain provider）——
  **本轮未定位**，该行当前**惰性**。**建议**：升级收口前请 DSH 侧确认，或在 M10-B-6 记录为已知项。

### 3.2 0.3 对「0.2 形状 profile」是宽容的
`octo-compact-*` / `octo-m10-effect-*` 两个测试自建 profile（不带 `dshVersion` → 0.2 行）在 0.3 上**照常通过**，
说明版本感知改造是**改进**而非**硬性要求**（0.2 行在 0.3 上不会硬失败）。

## 4. 未执行 / BLOCKED

- **AT-24 的实机项**（真实 provider + 桌面端用户路径）**未执行**——本环境无 GUI、无真实 provider；
- `startupWaitMs: 5000` 对**首条 prompt 时延**的影响**未测**（属 M10-B-6 护栏决定）；
- `M10-B-6` 的其余护栏决定（`dsh-sdk-preset` 不采用、`dsh-session-persistence-sqlite` 不启用）**未落账**；
- 0.3 上 **M10-0 / M10-A 的 AT 清单重跑**（D9 要求）——本轮只跑了 `test/runtime` 全量，**AT 逐项勾选未做**。

## 5. 后续（升级收口前）

1. 定位/绕过 §3.1 的 settings-controller 未激活（当前靠自投影兜底）；
2. ✅ **已跑（第一百一十九批）**：`test/server` 在 **DSH 模式**下 **0.2.2 与 0.3 均为 310 pass / 1 todo / 11 fail**——**升级无 server 回归**；11 条是既有缺陷（5 条已知 UI fallback + **6 条新发现的 DSH 模式缺口**，见 `TEST_MATRIX` §40 与 **R-165**）。**注意**：账本此前的 316/1/5 是 **in-tree** 口径，DSH 模式此前从未测过（证据缺口已补）。✅ **`packages/app` 已在 0.3 环境下复跑（第一百二十一批）：2044 pass / 278 fail / 3 errors，与 0.2.2 口径完全一致**（该套件不启动 DSH，只证明 0.3 环境不引入回归）；
3. 逐项勾选 AT 清单（D9：M10-0/M10-A 的 AT 必须在 0.3 上重跑）；
4. M10-B-6 护栏决定落账（`applyPatch` / action-cards / 推荐 / `tool-cordis` / `startupWaitMs`）；
5. 打包验证（`--dir` + `verify-packaged-runtime`）在 0.3 上重跑。
