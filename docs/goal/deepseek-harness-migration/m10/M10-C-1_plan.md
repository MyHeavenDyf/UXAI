# M10-C-1 组合缺口 —— 实施计划（G3 已达成，2026-12-19）

- 状态：此前「推迟到 G3 之后」→ **G3 已于第一百二十四批达成**，本条**可启动**
- 任务书：§6（行 202）、§1.3 S-03（行 64）
- 硬要求：**每挂一项都要有产品入口，不做「挂了但不可达」**（因此挂载与入口必须同批落地）

## 1. 本轮复核（第一百二十五批，实读 0.3 与 0.2.2）

| 能力 | 包 | 0.2.2 | 0.3 | inject | 暴露什么 | 模型可见工具 |
| --- | --- | --- | --- | --- | --- | --- |
| 会话统计 | `dsh-session-stats` | ✅ | ✅ | `['sessionProjections']` | 注册 **`sessionStats` 投影单元**（整段日志的 turn/step 计数 + LLM/tool/首 token/解码耗时） | **无** |
| 会话大纲 | `dsh-session-turn-outline` | ✅ | ✅ | `['sessionProjections']` | 注册 **`turnOutline` 投影单元**（全会话 turn 导航） | **无** |
| 日志导出 | `dsh-session-log-export` | ✅ | ✅ | `['commands', 'connection']` | Web ZIP 导出 + Markdown 复制 + **`/export` 命令** + 认证路由 | **无工具**（`/export` 是**斜杠命令**，非模型工具） |
| workspace changes | `dsh-workspace-changes` | ✅ | ✅ | `['subprocess', 'fs']` | 每个顶层 turn 的**变更文件汇总**，以 **`workspace/changes` Session 事件**宣布 | **无** |

**关键事实**：
1. 四个包在 **0.2.2 与 0.3 都存在** → 挂载行**不需要版本分支**；
2. base + sdk-app **都不挂**（仅 web-app）→ **必须显式挂载**；
3. 四者**都不注册模型可见工具** → 不扩大模型工具面（与 M10-B-6 关掉 `tool-cordis` 的口径一致）；
4. `dsh-session-log-export` 依赖 `connection`（sdk-app 已 insert 该行，注释为「Share native desktop tools and model context **without starting a Web server**」）。

**我方现状**：
- `capability.ts`：`session.diff = "overlay-empty"`（端点存在但**无 DSH 数据**，直接回空 diff）、
  `session.summarize = "unsupported"`、`session.share/unshare/sharePreview = "unsupported"`；
- 我们的 diff 端点：`server/routes/instance/session.ts:914` 与 `httpapi/handlers/session.ts:249` 明确「DSH exposes no file snapshots; answer with an empty diff」；
- **代码里没有任何 `workspace/changes` 处理**（`grep` 无命中）；事件桥是**按 sessionId 过滤的通用转发**（`octo-runtime/index.js:405-414`），
  因此该事件**可能已能透传到 SSE**，但宿主侧未做产品映射——**需实测确认**。

## 2. 设计

### 2.1 profile 挂载（版本无关，4 行 insert）

在 `ensureProfile` 的 insert 块追加（与现有 octo 插件行同级）：

```yaml
    - id: session-stats
      name: '@deepseek-ai/dsh-session-stats'
    - id: session-turn-outline
      name: '@deepseek-ai/dsh-session-turn-outline'
    - id: session-log-export
      name: '@deepseek-ai/dsh-session-log-export'
    - id: workspace-changes
      name: '@deepseek-ai/dsh-workspace-changes'
```

**风险与前置**：
- `session-log-export` 注入 `commands` + `connection`——若我们的 composition 缺 `commands`，该行会**挂起**（pending）而非失败；
  **实施前必须实测** `ctx.get('commands')` 是否存在（0.3 的 `dsh-command-*` 系列是否被 base 挂载）。
- `workspace-changes` 注入 `subprocess` + `fs`——同样需实测可用性。
- 四个插件都会**增加 DSH 侧投影/事件**；`workspace-changes` 会**在每个 turn 结束做 git 工作树快照**（`subprocess` + `fs`），
  **有性能与副作用成本**（大仓库尤甚）→ 需要在实测里量化（长会话 + 大仓库）。

### 2.2 我方消费（backend）

1. **投影读取**：`octo-runtime` 控制面新增路由（如 `GET /session/projection?sessionId&unit=sessionStats|turnOutline`），
   从 `ctx.sessionProjections` 读**快照**（registry snapshot）；必要时订阅 change feed。
   **先实测 0.3 的 `sessionProjections` API 形状**（snapshot / change feed / carrier）。
2. **workspace changes**：
   - 若通用转发已把 `workspace/changes` 送到宿主 → 在 `event-bridge.ts` 做**产品映射**（新增产品事件）；
   - `session.diff` 端点改为**用该事件/投影的数据**回答（不再空 diff），并把 `capability.ts` 的
     `session.diff` 从 `overlay-empty` 改为 `supported`（**必须先有真实数据**，否则不得改状态）。
3. **能力矩阵**：`session.summarize` 是否因挂载而可用**需实测**（这四个插件都不提供 summarize；
   若仍不可用，**保持 `unsupported`**，不得虚报）。

### 2.3 产品入口（硬要求，四项都要有）

| 能力 | 产品入口 | 落点 |
| --- | --- | --- |
| `sessionStats` | **用量/耗时**展示（与 M10-H-1 同源） | `packages/app` 会话面板 |
| `turnOutline` | **会话大纲**（与 M10-F-2 Inspector 同源） | `packages/app` 会话导航 |
| 日志导出 | **排障导出**入口（ZIP / Markdown） | `packages/app` 会话操作 |
| `workspace/changes` | **会话 diff 视图**（当前显示「当前无法获取变更」） | `packages/app` diff 面板 |

## 2.4 S0 前置实测结果（第一百二十五批，静态核验）

**四个插件的 inject 在我们 composition 里都应可满足**（base + sdk-app 已挂）：

| 依赖 | 提供方 | 位置 | 结论 |
| --- | --- | --- | --- |
| `sessionProjections` | `@deepseek-ai/dsh-session-projection`（`SessionProjectionRegistry extends Service`，含 `register()` / snapshot 读面 / change feed / carriers） | `dsh-base/cordis.patch.yml:183`（+ `dsh-session-projection-cache`:211） | ✅ base 已挂 |
| `commands` | `@deepseek-ai/dsh-commands`（+ `command-feedback`/`command-goal`/`command-compact`） | `dsh-base:343,346,355,382` | ✅ |
| `subprocess` | `@deepseek-ai/dsh-subprocess-local` | `dsh-base:249` | ✅ |
| `fs` | `@deepseek-ai/dsh-fs-*`（`fs-observation-policy`:312 / `fs-sandbox`:566） | `dsh-base` | ✅ |
| `connection` | sdk-app 的 `connection` 行（「Share native desktop tools and model context **without starting a Web server**」） | `dsh-sdk-app` | ✅ |

**S0 实机探测（第一百二十五批，临时挂载后已还原，未提交）**：
在 `profile.ts` 临时追加四行挂载，跑 `test/runtime/service.integration.test.ts`（真实 DSH **0.3.0-rc.2**）：

```
24 pass / 0 fail（exit 0，16.4s）；输出中无 pending / inject / not composed 告警
```

⇒ 四行挂载**不破坏运行时**（工具面、preset、plan 工具、事件桥等 24 条断言全绿），且未见依赖缺失告警。

**⚠️ 可诊断性缺口（本轮实测）**：DSH 子进程的 **stderr 不转发**到宿主输出——探针输出 12675 行**全部是宿主 opencode 的 `service=…` 日志**，**没有任何 `[octo-*]` 插件日志或 DSH 侧日志**。
⇒ **「日志里没有告警」不能作为「插件已激活」的证据**（同理也不能作为「未激活」的证据）。
⇒ 激活确认**必须走控制面探针**（读 `ctx.get(...)` / 投影注册表），不能靠日志；这也解释了 `dsh-api-settings-controller` 未激活（`m10/M10-B-3_spike-result.md` §3.1）为何难以定位——**建议后续给运行时加 DSH stderr 转发**（独立小项）。
**但该探测不能证明插件已激活**（pending 的插件同样静默）——**S1 首步仍需**：
① 用控制面探针确认四个插件**实际激活**且 `sessionProjections` 里确有 `sessionStats` / `turnOutline` 单元；
② 读投影快照的具体形状；③ 确认 `workspace/changes` 事件是否已透传到我们的 SSE（通用转发按 sessionId 过滤，
理论上会透传，但宿主侧无产品映射）。

## 3. 分阶段（每阶段可验证）

- **S0（前置实测）**：确认 `commands` / `connection` / `subprocess` / `fs` 在我们 composition 可用；
  读 0.3 `sessionProjections` 的 API 形状；实测 `workspace/changes` 事件是否已透传到 SSE。
- **S1（挂载 + backend）**：4 行挂载 + 投影读取路由 + 事件映射 + `session.diff` 真实数据 + 能力矩阵（**仅在有真实数据时改状态**）
  + 复现测试（先红后绿）+ `test/runtime` 全量回归（0.3 与 0.2.2）。
- **S2（产品入口）**：四个入口接线 + app 测试。
- **S3（性能与副作用）**：量化 `workspace-changes` 的快照开销（大仓库 / 长会话），必要时加开关或限流。

## 4. 未执行 / 待确认

- **本轮只做复核与计划**，未挂载、未改代码；
- `dsh-timeline` / `dsh-workflow` **不在本条范围**（任何 profile 都没挂；timeline 自带任务树与产品 step 表/`todo_write`
  **三源冲突**，属 M10-C-4 去重范围）；
- 交付物：0.3 **没有 `dsh-deliverables` 服务**（只有 `dsh-deliverable-file-references` 指引包与 Web GUI 卡片）——
  「deliverables」相关能力**不能靠挂载获得**，需在 M10-G 另行设计。
