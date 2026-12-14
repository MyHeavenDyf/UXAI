# 架构

**状态：** 已完成（阶段 0 现状 + 阶段 2 目标）；实际落地以代码与 `FINAL_ACCEPTANCE.md` 为准。

## 1. 现状架构（阶段 0 填充）

### 1.1 分层

```text
Electron Main ── utilityProcess sidecar ── OpenCode Server (Hono + SSE + Effect HttpApi)
                                              |
                                        Session / Provider / Tool / Permission / Studio / ...
                                              |
                                     opencode.db (drizzle, WAL) + 文件系统
Renderer (packages/app/octoapp) ── 生成 SDK (@opencode-ai/sdk) ── HTTP + SSE
```

### 1.2 关键调用链（需代码级证据）

- 用户输入 → `session/prompt.ts` → `processor.ts` → `llm.ts` → provider / tool
- 持久化：`Session.updatePart` → `PartTable.data`(JSON) → `MessageV2.page/hydrate` → HTTP → SDK → app sync → 渲染
- 压缩：`overflow.preflight` → `compaction.process/prune/create`
- Memory：`session.idle` → `memory/worker.ts` → `extract.ts` → `persist.ts`
- 子 Agent：`tool/task.ts` → 子会话（`parentID`）→ `prompt.ts handleSubtask`

### 1.3 模块清单

见任务书 3.1 与 `CAPABILITY_MAP.md`。

### 1.4 已知耦合点

- Studio 直接读写 `PartTable` / `SessionTable.studio_mode` / 自有表，调用 `Session` / `MessageV2` / `LLM` / `Provider` / `Agent` / `SyncEvent`。
- 渲染层事件 reducer 由生成 `Event` union 驱动；part 分类硬编码。
- Studio board 走裸 `fetch` + zod；`studio-session-data.ts` 维护镜像 store。
- in-tree 存在 v1（`MessageV2`）与 v2（`session.next.*`）两套消息模型。

### 1.5 模块依赖图（阶段 0 生成，脚本 `~/dsh-spikes/baseline/depgraph.mjs`）

方法：遍历 `packages/opencode/src` 的 **618 个 `.ts/.tsx` 文件**，解析静态 `import/export … from` 与动态 `import()`（共 **5081 条**），把 specifier 归一到**顶层目录**（`@/x` → `src/x`；相对路径按文件解析；单段 specifier 若对应目录则归该目录，否则归 `(root)`）。只统计跨目录边，同目录自引用不计。原始输出：`~/dsh-spikes/baseline/depgraph.md`。

外部包引用计数：`pkg:other` 1008、`effect` 442、`@opencode-ai/core` 382、`node:` 85、`@opencode-ai/sdk` 35、`@opencode-ai/plugin` 31。

```mermaid
graph LR
  _root_ -->|28| cli
  _root_ -->|4| util
  _root_ -->|4| storage
  acp -->|3| provider
  agent -->|3| provider
  bus -->|3| effect
  cli -->|78| util
  cli -->|30| tool
  cli -->|24| session
  cli -->|21| config
  cli -->|13| effect
  cli -->|11| project
  cli -->|11| server
  cli -->|10| provider
  cli -->|7| plugin
  cli -->|5| bus
  cli -->|5| installation
  cli -->|4| storage
  cli -->|4| lsp
  cli -->|3| agent
  cli -->|3| file
  cli -->|3| mcp
  config -->|38| util
  config -->|3| session
  control_plane -->|10| project
  control_plane -->|9| util
  control_plane -->|4| session
  control_plane -->|3| bus
  effect -->|12| session
  effect -->|9| project
  effect -->|6| control_plane
  effect -->|5| file
  effect -->|3| provider
  effect -->|3| share
  effect -->|3| util
  file -->|6| util
  file -->|3| bus
  format -->|5| util
  lsp -->|11| util
  lsp -->|4| bus
  mcp -->|3| config
  mcp -->|3| util
  mcp -->|3| effect
  memory -->|6| session
  memory -->|5| util
  memory -->|3| provider
  permission -->|6| util
  permission -->|3| bus
  plugin -->|7| util
  plugin -->|6| agent
  plugin -->|3| config
  project -->|8| effect
  project -->|7| bus
  project -->|7| util
  project -->|3| file
  project -->|3| session
  provider -->|13| util
  provider -->|3| effect
  provider -->|3| plugin
  pty -->|5| util
  pty -->|3| effect
  question -->|4| util
  question -->|3| bus
  server -->|75| session
  server -->|36| project
  server -->|34| util
  server -->|33| effect
  server -->|29| control_plane
  server -->|25| provider
  server -->|18| bus
  server -->|16| config
  server -->|15| permission
  server -->|12| storage
  server -->|12| pty
  server -->|12| studio
  server -->|11| file
  server -->|10| sync
  server -->|9| question
  server -->|8| agent
  server -->|8| v2
  server -->|8| plugin
  server -->|7| tool
  server -->|7| mcp
  server -->|6| lsp
  server -->|6| command
  server -->|5| account
  server -->|4| auth
  server -->|4| worktree
  server -->|4| format
  server -->|4| memory
  server -->|4| skill
  server -->|4| share
  server -->|3| installation
  server -->|3| comment
  server -->|3| snapshot
  server -->|3| cli
  session -->|42| util
  session -->|24| storage
  session -->|17| provider
  session -->|14| bus
  session -->|13| effect
  session -->|13| v2
  session -->|12| project
  session -->|10| tracking
  session -->|8| config
  session -->|8| tool
  session -->|7| permission
  session -->|6| agent
  session -->|6| snapshot
  session -->|6| sync
  session -->|4| plugin
  session -->|3| studio
  share -->|6| session
  shell -->|3| util
  skill -->|3| util
  storage -->|5| util
  studio -->|32| session
  studio -->|13| storage
  studio -->|7| effect
  studio -->|5| provider
  studio -->|4| sync
  studio -->|4| project
  studio -->|4| tool
  studio -->|3| util
  sync -->|4| util
  sync -->|3| bus
  sync -->|3| effect
  tool -->|16| session
  tool -->|13| effect
  tool -->|12| util
  tool -->|9| file
  tool -->|6| lsp
  tool -->|5| bus
  tool -->|4| format
  tool -->|4| config
  tool -->|4| agent
  tool -->|4| permission
  tool -->|4| tracking
  tool -->|3| project
  tool -->|3| question
  tool -->|3| provider
  tracking -->|3| storage
  tracking -->|3| session
  update -->|4| studio
  v2 -->|5| util
  v2 -->|3| session
  worktree -->|5| project
  worktree -->|3| util
```

> 上图只画引用数 ≥ 3 的边；完整出边表（含弱边）见 `~/dsh-spikes/baseline/depgraph.md`。

**读图结论（对迁移的含义）**

1. **`session/` 是全仓枢纽**：主要入边 `server(75)`、`studio(32)`、`cli(24)`、`tool(16)`、`effect(12)`、`memory(6)`、`share(6)`、`control-plane(4)`、`config(3)`、`project(3)`、`tracking(3)`、`v2(3)`；出边覆盖 `util(42)`、`storage(24)`、`provider(17)`、`bus(14)`、`effect(13)`、`v2(13)`、`project(12)`、`tracking(10)`、`config(8)`、`tool(8)`、`permission(7)`、`agent(6)`、`snapshot(6)`、`sync(6)`、`plugin(4)`、`studio(3)`。→ 阶段 2/4 的 Runtime Adapter 必须**先冻结 `session/` 的对外形状**，否则改动会同时波及 server / studio / cli / tool / memory / share。
2. **`server/` 是最宽的消费者**（引用 36 个目录）→ 产品层契约（HTTP + SSE + 生成 SDK）必须保持在 server 侧不变，Adapter 插在 server 与 runtime 之间。
3. **Studio 与 runtime 深度耦合被量化**：`studio → session(32)`、`studio → storage(13)`、`studio → effect(7)`、`studio → provider(5)`、`studio → sync(4)`；反向 `session → studio(3)`、`server → studio(12)`、`update → studio(4)`、`tool → studio(2)`、`skill → studio(1)`、`project → studio(1)` → 存在**双向依赖**，R-07 成立，阶段 8 必须先建事件读模型再切换。
4. **v1/v2 双模型被量化**：`session → v2(13)`、`server → v2(8)`、`v2 → session(3)`（**循环依赖**）→ D-006 必须给出明确废弃路径，否则迁移期会出现三套模型（R-08）。
5. **`effect/` 是服务装配层**（引用 29 个目录，其中 `session(12)`、`project(9)`、`control-plane(6)`）→ Effect service 层与 runtime 的替换面同样大，Adapter 需要同时替换 service 层与数据层。
6. **低层模块**：`util`（被 37 个目录引用）、`bus`、`sync`、`id`、`storage` → 迁移时应保持稳定或最后改动。
7. `tool → session(16)`、`tool → tracking(4)`、`tool → studio(2)`：工具直接依赖会话与业务模块 → 阶段 3/6 的工具迁移需要会话读写门面。

## 2. 目标架构（阶段 2 填充）

### 2.1 分层

```text
Renderer / Studio / 业务模块
        |
产品层契约：HTTP + SSE + 生成 SDK（保持不变）
        |
Runtime Adapter（统一契约、事件游标、审批、取消、Trace）
        |
DSH profile 子进程 + 协议
        |
Cordis Runtime：Agent Loop / Session / LLM / Tools / Compaction / Subagents / Sandbox
        |
持久化后端 + 资产存储 + 业务表
```

### 2.2 边界规则

- 业务模块禁止直接 import DSH 包；只能通过 Runtime Adapter。
- 渲染层禁止依赖 DSH `SessionEvent` 或 Cordis 类型。
- 事件事实来源唯一：DSH Session Event Log；v1/v2 消息模型进入废弃路径。
- 附件二进制不入事件日志；事件中只存资产 ID 与引用。

### 2.3 进程与目录布局（已定：独立 Node 24 子进程 + 预装 profile，D-011）

- DSH 运行方式：（待定）
- `dshHome` 位置与隔离策略：（待定）
- 资产目录：（待定）
- 数据库布局：（待定）

## 3. 插件清单

见任务书 5.4；落地后在此记录每个插件的职责、依赖服务、暴露事件、配置项。

## 4. 落地差异与待补充

- 打包：`.app` 内 `Contents/Resources/{dsh,node,runtime-plugins,runtime-manifest.json}`（D-092）。
- 每 Workspace 一个 DSH runtime（LRU/空闲回收，D-069/D-075）；Studio 仍走 in-tree（用户决定）。

- [x] 现状架构图与模块依赖图（§1.1 分层图 + §1.5 依赖图，脚本 `~/dsh-spikes/baseline/depgraph.mjs`）
- [ ] 目标架构图（含进程边界与数据流）
- [ ] 事件流与读模型派生关系
- [ ] 故障与恢复路径图
