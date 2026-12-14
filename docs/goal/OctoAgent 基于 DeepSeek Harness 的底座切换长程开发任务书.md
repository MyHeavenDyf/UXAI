# OctoAgent 基于 DeepSeek Harness 的底座切换长程开发任务书

**版本：** V1.0  
**日期：** 2026-12-12  
**项目：** OctoAgent  
**代码仓库：** https://github.com/MyHeavenDyf/UXAI  
**基础分支：** dev  
**目标底座：** https://github.com/deepseek-ai/deepseek-harness  
**改造类型：** Agent Runtime 架构升级与底座迁移

---

# 一、项目最终目标

## 1.1 建设目标

将 OctoAgent 当前基于 OpenCode 定制的 Agent 执行底座，升级为基于 DeepSeek Harness（以下简称 DSH）的新一代 Agent Runtime。

通过本次改造，使 OctoAgent 从当前以单一 Agent 执行框架为核心的客户端，演进为一个基于插件化 Runtime、支持多模型、多 Agent、多工具、长程任务和专业 Agent 扩展的 AI Agent 平台。

本次改造不是简单替换 Agent Loop，而是对底层执行体系进行系统性升级。

最终形成：

- 以 DeepSeek Harness 为基础运行时。
- 以 Cordis 为插件编排和运行时扩展机制。
- 以统一 Runtime Adapter 隔离底座与 OctoAgent 产品层。
- 以 Event Sourcing 建立可靠的会话事件持久化体系。
- 以插件化机制管理模型、工具、Skill、MCP、Memory 和 Agent。
- 以 Task-centric 架构支持复杂任务拆解、持续执行和断点恢复。
- 以独立质量评测体系保证迁移后的功能和质量。

## 1.2 最终交付形态

最终产品仍然是 OctoAgent，而不是 DeepSeek Harness 原生客户端。

用户不应该感知底层执行框架发生了变化。

原有 OctoAgent 的产品体验、界面、业务功能和工作流必须保留，同时底层运行机制切换为 DSH。

目标架构：

```text
                 OctoAgent Desktop
                         |
             Electron / Renderer / IPC
                         |
              OctoAgent Product Layer
                         |
       +-----------------+-----------------+
       |                 |                 |
    Chat UI            Studio          Asset Library
       |                 |                 |
       +-----------------+-----------------+
                         |
                Runtime Adapter
                         |
               OctoAgent DSH Bundle
                         |
                 Cordis Runtime
                         |
       +-----------------+-----------------+
       |                 |                 |
    Agent Loop        Session           LLM
       |                 |                 |
    Tool System      Event Log       Model Adapter
       |                 |                 |
    Skills/MCP       Persistence     Model Routing
       |                 |                 |
    Subagents        Compaction       Context Manager
       |                 |                 |
    Sandbox          Checkpoint       Memory Plugin
       |                 |                 |
       +-----------------+-----------------+
                         |
                OctoAgent Extensions
                         |
         Database / File System / Workspace
```

## 1.3 核心设计原则

1. 不重写 OctoAgent 产品层，优先复用已有代码。
2. 不直接修改或深度 Fork DeepSeek Harness 核心代码，优先使用官方 SDK、Profile、Bundle、Plugin 和 Patch 扩展机制。
3. 所有 OctoAgent 特有业务能力通过插件接入。
4. 底座与 UI、IPC、业务服务解耦。
5. 会话事件与模型上下文分离，压缩不能破坏原始历史。
6. 长程任务状态必须能够跨进程持久化。
7. 所有关键操作必须有 Trace、Checkpoint 和恢复机制。
8. 所有迁移必须可验证、可回滚、可追溯。
9. 不允许通过删除原有功能来降低迁移工作量。
10. 以最终可发布版本作为项目完成标准。

---

# 二、现状分析与改造范围

## 2.1 当前技术基础

当前 OctoAgent 基于 UXAI dev 分支进行 OpenCode 定制开发。

已经建设或持续迭代的能力包括：

| 模块 | 当前能力 | 迁移要求 |
|---|---|---|
| Agent Runtime | OpenCode 定制执行框架 | 替换为 DSH |
| Agent Loop | 模型请求、工具调用、执行循环 | 使用 DSH Loop |
| Model | 多模型、多供应商接入 | 保留并适配 |
| Context | 上下文管理、自动压缩 | 插件化迁移 |
| Compaction | 历史摘要、工具结果裁剪、超限恢复 | 保留并完善 |
| Session | 会话、历史消息、会话分享 | 兼容迁移 |
| Memory | Hidden Memory Agent、长期记忆 | 保留现有能力 |
| Skill | Skill Manifest、SKILL.md 加载 | 适配 DSH |
| MCP | MCP 服务和工具调用 | 保留 |
| Multi-Agent | 多 Agent 能力 | 统一 Subagent 接口 |
| Studio | Design、无限画布、设计 Agent | 保持业务兼容 |
| Asset | 资产库、附件、文件管理 | 保留存储兼容 |
| Electron | macOS、Windows 客户端 | 保留 |
| IPC | Renderer 与 Main 进程通信 | 统一适配 |
| STT | 语音输入 | 保持兼容 |

特别注意：

- 当前上下文压缩核心集中在 `overflow.ts`、`compaction.ts`、`compaction-summary.ts`，必须先梳理其实际实现和测试。
- 当前已经存在工具结果裁剪、历史摘要、摘要提纯、分级压缩和超限恢复等能力，不能直接使用 DSH 默认策略覆盖。
- Memory Worker 已经具备增量提取、记忆文件管理、索引注入、按需读取等能力，应在新底座中继续使用，不重复建设。
- Studio、资产库和附件管理属于 OctoAgent 产品能力，不应被 DSH 的原生 UI 或数据结构绑定。

## 2.2 本次改造范围

### P0：必须完成

1. DeepSeek Harness Runtime 集成。
2. Agent Loop 替换。
3. Model Adapter 适配。
4. Tool Registry 迁移。
5. Session Event Log 和持久化。
6. 历史会话兼容。
7. 上下文管理与自动压缩。
8. Skill 和 MCP 接入。
9. Runtime Adapter。
10. Electron IPC 兼容。
11. 权限控制和执行安全。
12. 核心功能回归测试。

### P1：必须完成

1. Memory 插件化。
2. Multi-Agent / Subagent。
3. 长程任务和 Checkpoint。
4. Background Jobs。
5. Workspace 管理。
6. 插件生命周期管理。
7. 运行时配置和模型路由。
8. Trace 和执行监控。
9. 性能优化。

### P2：完善能力

1. Agent Teams。
2. 插件动态安装、卸载和更新。
3. 插件依赖管理。
4. Agent Profile / Bundle 管理。
5. 自定义 Agent Runtime 扩展。
6. 更完善的运行时可观测性。

---

# 三、目标技术架构

## 3.1 Runtime Adapter：统一运行时抽象层

这是整个项目最重要的架构设计。

不能让 Renderer、Studio 或业务模块直接依赖 DeepSeek Harness 的内部 API。

需要建设统一的 Agent Runtime 接口。

建议抽象以下能力：

```typescript
interface AgentRuntime {
  initialize(): Promise<void>;
  dispose(): Promise<void>;

  createSession(options: CreateSessionOptions): Promise<Session>;
  resumeSession(sessionId: string): Promise<Session>;
  forkSession(options: ForkSessionOptions): Promise<Session>;

  submit(sessionId: string, input: AgentInput): Promise<void>;

  interrupt(sessionId: string): Promise<void>;
  cancel(sessionId: string): Promise<void>;

  getSession(sessionId: string): Promise<SessionSnapshot>;
  listSessions(options?: ListSessionsOptions): Promise<Session[]>;

  subscribe(
    sessionId: string,
    listener: (event: RuntimeEvent) => void
  ): Unsubscribe;
}
```

以上是接口设计参考，最终必须结合当前项目真实调用链调整。

要求：

- 建立统一 Runtime Contract。
- 实现 DeepSeekHarnessRuntime。
- 统一事件模型。
- 统一异常和错误码。
- 统一取消、终止和恢复机制。
- 统一生命周期管理。
- 统一配置管理。
- 统一 Trace。

最终所有业务模块只能通过 Runtime Adapter 使用 Agent 能力。

## 3.2 Cordis Runtime

采用 DSH 的 Cordis 插件架构。

将 OctoAgent 的业务能力组织成独立插件。

建议建设以下插件：

| 插件 | 职责 |
|---|---|
| octo-runtime | Runtime 初始化和配置 |
| octo-model | 模型供应商及路由 |
| octo-session | 会话业务扩展 |
| octo-persistence | 持久化适配 |
| octo-context | 上下文策略 |
| octo-compaction | 上下文压缩 |
| octo-memory | 长期记忆 |
| octo-skill | Skill 管理 |
| octo-mcp | MCP 管理 |
| octo-tools | OctoAgent 专属工具 |
| octo-workspace | 工作空间 |
| octo-attachment | 附件及资产引用 |
| octo-subagent | 多 Agent 调度 |
| octo-jobs | 后台任务 |
| octo-security | 权限、审批和沙箱策略 |
| octo-telemetry | Trace、日志和指标 |
| octo-studio | Studio 专属 Agent 能力 |

要求：

- 插件之间通过 Service 和 Event 协作。
- 禁止通过直接修改其他插件内部状态实现耦合。
- 插件必须具备明确的生命周期。
- 插件卸载后必须清理事件监听、定时资源及运行时注册。
- 插件配置必须可验证。
- 插件依赖必须可追踪。
- 插件初始化失败必须具备明确的错误处理和回滚机制。

## 3.3 Model Adapter

保留 OctoAgent 原有模型生态。

重点支持：

- DeepSeek。
- GLM。
- Qwen。
- OpenAI 兼容协议。
- 其他现有自定义模型供应商。

必须明确：

DeepSeek Harness 是 Agent Runtime，不代表 OctoAgent 必须使用 DeepSeek 模型。

需要完成：

1. 现有模型配置结构梳理。
2. 模型 Provider 适配。
3. 流式响应转换。
4. Reasoning Content 处理。
5. Tool Calling 兼容。
6. 多模态消息兼容。
7. 模型超时与重试。
8. Token 使用量统计。
9. Context Window 管理。
10. 模型路由和故障切换。

尤其注意不同模型的 Tool Calling、Reasoning、图片输入和流式返回格式差异。

不能因为更换 Harness 而导致原有模型不可用。

---

# 四、会话、持久化与历史数据迁移

这是本次改造的 P0 核心工作。

## 4.1 采用 Event Sourcing

以 Session Event Log 作为会话的事实来源。

不能再单纯依赖当前的消息数组作为完整执行状态。

需要建立以下事件：

- session/created
- session/updated
- turn/start
- turn/end
- user/message
- assistant/message
- assistant/attempt
- tool/call
- tool/result
- compaction/start
- compaction/end
- task/checkpoint
- agent/status

具体事件名称和字段以 DSH 当前正式类型定义为准，OctoAgent 扩展事件需要单独定义版本。

核心原则：

**Model-visible means logged。**

任何影响模型输入的内容都必须能够从持久化记录中重建。

包括：

- 用户输入。
- System Prompt。
- Context 注入。
- Tool Calling。
- Tool Result。
- 模型输出。
- 压缩摘要。
- 关键配置变更。

同时必须区分：

1. Cordis 运行时事件：用于插件间通信。
2. Session 持久化事件：用于恢复、回放和历史重建。

二者不能混为一谈。

## 4.2 持久化方案

建立统一 Session Persistence Adapter。

要求：

- 评估 DSH 官方 SessionPersistence 接口。
- 评估现有 SQLite 存储结构。
- 优先复用已有可靠的数据存储能力。
- 不允许无必要地建设两套互不关联的会话数据库。
- 原始事件采用追加写入。
- 支持增量保存。
- 支持事件版本升级。
- 支持会话恢复。
- 支持会话分叉。
- 支持历史回放。
- 支持异常退出恢复。

必须解决进程异常退出时的状态问题。

尤其是工具执行：

| 状态 | 恢复策略 |
|---|---|
| TOOL_NOT_STARTED | 可以重新执行 |
| TOOL_RUNNING | 需要判断外部执行状态 |
| TOOL_OUTCOME_UNKNOWN | 不允许直接盲目重放 |
| TOOL_SUCCEEDED | 恢复结果 |
| TOOL_FAILED | 根据重试策略处理 |

对于具有外部副作用的工具，必须考虑幂等键、执行状态查询和结果对账。

不能因为 Agent 重启导致重复创建文件、重复发送请求或重复执行其他副作用。

## 4.3 历史数据迁移

必须兼容当前 OpenCode 定制版本的数据。

迁移对象包括：

- Session。
- Message。
- Tool Call。
- Tool Result。
- System Prompt。
- 模型配置。
- 会话元数据。
- 附件引用。
- 图片和多模态消息。
- 会话分享和导入数据。
- Memory 数据。
- Skill 配置。

采用版本化迁移策略：

```text
OpenCode Session
       |
       v
Legacy Data Reader
       |
       v
Data Normalizer
       |
       v
DSH Session Event Mapper
       |
       v
Schema Validator
       |
       v
New Session Persistence
       |
       v
DSH Runtime Resume
```

要求：

1. 原始数据不允许直接删除或覆盖。
2. 必须支持迁移前备份。
3. 必须支持只读验证。
4. 必须有迁移失败恢复机制。
5. 必须验证消息顺序和关联关系。
6. 必须验证 Tool Call 与 Result 对应关系。
7. 必须验证图片、文件和附件引用。
8. 必须支持历史会话继续对话。
9. 必须支持旧版会话分享和导入。
10. 必须支持新旧格式版本识别。

特别注意：附件二进制内容不能直接塞进 Session Event Log。

附件应采用独立资产存储，事件中只保存稳定的资产 ID、元数据和引用关系。

不得将 `~/.config/octo/` 这样的配置目录当成大文件存储目录。

---

# 五、Context、Compaction 与 Memory

## 5.1 Context Manager

将上下文管理升级为独立插件。

至少包含：

- Token Meter。
- Context Builder。
- Context Projection。
- Tool Result Pruner。
- Image Offload。
- Context Compaction。
- Context Recovery。

需要将上下文拆分为：

| 上下文层级 | 内容 |
|---|---|
| System | 系统指令 |
| Developer | Agent 规则 |
| User | 用户偏好 |
| Project | 项目上下文 |
| Workspace | 工作空间上下文 |
| Session | 当前会话历史 |
| Task | 当前任务状态 |
| Memory | 长期记忆 |

不同上下文采用不同的注入和淘汰策略。

## 5.2 Compaction

保留现有压缩能力，并结合 DSH 的 Session Event Log 机制重构。

需要重点处理：

1. Token 统计准确性。
2. 压缩触发策略。
3. 历史消息选择。
4. 工具结果裁剪。
5. 图片和文件 Offload。
6. 摘要生成。
7. 摘要提纯。
8. 摘要结构校验。
9. 压缩失败恢复。
10. 多次压缩和超限恢复。
11. 压缩后继续执行。
12. 原始历史完整保留。

原有压缩策略应作为对照基线，不能直接套用 DSH 默认参数。

通过 Benchmark 决定新策略。

压缩后的上下文必须能够完整支持后续模型调用，不能出现：

- 丢失关键用户要求。
- 丢失工具执行结果。
- 丢失当前任务目标。
- 丢失未完成任务状态。
- 错误重复执行历史工具。
- 摘要内容相互矛盾。

## 5.3 Memory

保留现有 Memory Worker。

需要完成：

- Memory Worker 适配 DSH 生命周期。
- 监听会话结束和空闲事件。
- 增量提取记忆。
- 用户偏好更新。
- Project Memory 更新。
- Memory 冲突处理。
- Memory 文件版本管理。
- Memory 索引注入。
- 按需读取详细记忆。
- 多 Workspace 隔离。
- Memory 与 Context 的协同。

需要评估 DSH 自身能力与 OctoAgent 现有记忆模块的边界。

不允许出现两套重复 Memory 系统互相覆盖数据。

---

# 六、Tool、Skill、MCP 和插件生态

## 6.1 Tool Registry

所有 OctoAgent 工具接入 DSH Tool Registry。

重点处理：

- 工具定义。
- 工具 Schema。
- 工具参数校验。
- 工具执行。
- 工具超时。
- 工具取消。
- 工具重试。
- 工具执行权限。
- 工具结果结构化。
- 工具执行记录。
- 工具错误恢复。

必须建立统一工具生命周期。

```text
Tool Request
     |
     v
Schema Validation
     |
     v
Permission Check
     |
     v
Pre Execute Hook
     |
     v
Tool Execution
     |
     v
Post Execute Hook
     |
     v
Result Normalization
     |
     v
Session Event Persistence
```

## 6.2 Skill

Skill 与 Tool 必须明确分离。

- Skill：描述如何完成某类任务。
- Tool：提供实际可执行的能力。

保留现有 SKILL.md 和 Manifest 机制。

迁移要求：

1. Skill 发现。
2. Skill 安装。
3. Skill 启用和禁用。
4. Skill 按需加载。
5. Skill 依赖解析。
6. Skill 版本管理。
7. Skill 工具注册。
8. Skill 生命周期管理。
9. Skill 权限控制。
10. Skill 执行结果追踪。

不能因为接入 DSH 而改变现有 Skill 的使用方式。

## 6.3 MCP

保留原有 MCP 接入体系。

需要适配：

- MCP Server 管理。
- MCP 工具发现。
- 工具注册。
- 工具调用。
- 连接断开恢复。
- 超时处理。
- 认证和权限。
- 动态启停。
- 多 Server 隔离。

同时需要防止重复注册、工具命名冲突和连接泄漏。

## 6.4 插件管理

逐步形成 OctoAgent 自有插件管理体系。

至少包括：

- 插件 Manifest。
- 插件 ID。
- 插件版本。
- 依赖关系。
- 生命周期。
- 配置。
- 权限。
- Hook。
- Service。
- Event。
- 安装与卸载。
- 错误隔离。

优先复用 DSH 插件管理能力，OctoAgent 负责产品特有的插件管理和界面。

---

# 七、多 Agent 与长程任务

本次改造不能只完成基础聊天能力。

必须充分利用 DSH 的 Subagent 和任务编排能力。

## 7.1 Subagent

建立统一 Subagent Provider。

支持：

- 创建子 Agent。
- 子 Agent 独立上下文。
- 子 Agent 独立工具集。
- 子 Agent 任务委派。
- 子 Agent 进度跟踪。
- 子 Agent 结果返回。
- 子 Agent 异常恢复。
- 子 Agent 生命周期管理。

保留 OctoAgent 当前多 Agent 能力。

## 7.2 Agent Teams

在 Subagent 基础上逐步建设 Agent Teams。

支持：

- 主 Agent。
- 专业 Agent。
- 任务拆解。
- 任务分配。
- 并行执行。
- 任务依赖。
- 结果汇总。
- 交叉验证。
- 冲突处理。

不同 Agent 必须具备明确职责，不能简单地启动多个 Agent 重复工作。

## 7.3 Task-centric 长程任务

将任务状态从 Session 中解耦。

建立独立的 Task Registry。

```text
Task
 |
 +-- Goal
 |
 +-- Plan
 |
 +-- Milestones
 |
 +-- Subtasks
 |
 +-- Checkpoints
 |
 +-- Execution History
 |
 +-- Acceptance Criteria
 |
 +-- Final Result
```

必须实现：

1. 任务目标持久化。
2. 自动任务拆解。
3. 任务依赖管理。
4. 任务状态持久化。
5. 任务进度更新。
6. 任务断点续跑。
7. 任务失败恢复。
8. 任务结果验证。
9. 任务完成判定。
10. 任务取消。
11. 后台任务运行。
12. 任务执行历史。

特别注意：

不能仅依赖 DSH 进程内的 Jobs Registry 实现跨进程任务恢复。

OctoAgent 必须建立自己的持久化任务状态管理。

进程重启后，必须能够恢复未完成任务，并准确判断之前的执行状态。

---

# 八、Electron 与产品层适配

## 8.1 产品层保持稳定

以下模块原则上不进行重写：

- Chat UI。
- Session List。
- Message Renderer。
- Studio。
- Studio 无限画布。
- Design Agent。
- Asset Library。
- 文件预览。
- 用户设置。
- 模型配置界面。
- Skill 管理界面。
- MCP 管理界面。

如果某个模块存在对 OpenCode 内部类型的直接依赖，应通过 Adapter 逐步解除。

## 8.2 IPC 统一

建立统一的 IPC Runtime Contract。

要求：

- 流式输出兼容。
- 工具执行状态兼容。
- Agent 状态兼容。
- 会话创建和恢复兼容。
- 中断和取消兼容。
- 任务进度兼容。
- 权限审批兼容。
- 错误信息兼容。

Renderer 不允许直接依赖 DSH 内部 SessionEvent 或 Cordis 类型。

## 8.3 Studio 兼容

重点回归：

1. Studio 新建会话。
2. Studio 多会话切换。
3. Studio 无限画布。
4. Design Agent。
5. 资产库读写。
6. 多模态输入。
7. 长时间执行任务。
8. 任务中断恢复。
9. 多 Agent 协同。
10. 历史会话加载。

不能出现切换底座后 Studio 会话加载变慢、空白、工具结果丢失等问题。

## 8.4 Electron 兼容

必须覆盖：

- macOS ARM64。
- Windows x64。

重点处理：

- DSH Runtime 启动。
- Runtime 生命周期。
- 子进程管理。
- IPC 通信。
- 文件权限。
- 工作目录。
- 用户数据目录。
- 日志。
- 崩溃恢复。
- 应用退出时资源清理。
- 自动更新兼容。

---

# 九、长程开发阶段与执行计划

整个项目分为十个阶段。

每个阶段都必须有明确的代码交付、测试和验收标准。

不得仅完成设计文档就标记阶段完成。

## 阶段 0：代码审计与基线建立

**目标：** 全面掌握现有 OctoAgent 架构，避免盲目迁移。

工作内容：

1. 拉取 UXAI 最新 dev。
2. 创建独立功能分支。
3. 分析 OpenCode 定制部分。
4. 梳理 Agent Runtime 完整调用链。
5. 梳理 Model、Tool、Session、Context。
6. 梳理 Skill、MCP、Memory。
7. 梳理 Studio 和 Electron IPC。
8. 梳理持久化数据结构。
9. 梳理现有自动化测试。
10. 建立功能迁移清单。

交付：

- 当前架构图。
- 模块依赖图。
- OpenCode 定制点清单。
- DSH 能力映射表。
- 现有功能回归清单。
- 性能基线。
- 风险清单。

验收：

- 核心模块全部有对应迁移方案。
- 所有现有功能有明确归属。
- 关键调用链有代码级证据。
- 现有版本能够正常构建和运行。
- 现有测试基线可以重复执行。

## 阶段 1：DeepSeek Harness 技术验证

**目标：** 验证 DSH 是否可以作为 OctoAgent 的生产级 Runtime。

工作内容：

1. 获取官方 DSH 源码。
2. 阅读官方 Architecture。
3. 分析 Cordis 插件机制。
4. 分析 SDK 和 Profile。
5. 分析 Agent Loop。
6. 分析 Session Event Log。
7. 分析 Persistence。
8. 分析 Tool Pipeline。
9. 分析 Context 和 Compaction。
10. 分析 Subagent。
11. 验证 Electron Node 环境集成。
12. 验证现有模型接入。

必须完成最小可运行 PoC：

```text
OctoAgent Main
      |
      v
Runtime Adapter
      |
      v
DSH SDK
      |
      v
Cordis Runtime
      |
      v
Model Request
      |
      v
Tool Calling
      |
      v
Stream Result
      |
      v
Session Persistence
```

验收：

- DSH Runtime 可以正常启动。
- 至少一种现有模型可以完成对话。
- 可以执行工具调用。
- 可以接收流式输出。
- 可以保存会话。
- 可以重新加载会话。
- 可以从 Electron Main 进程调用。
- 没有依赖 DSH 原生 Web UI。

必须完成架构决策记录 ADR。

## 阶段 2：Runtime Adapter 与核心运行时迁移

**目标：** 建立新的底座调用体系。

工作内容：

1. 设计统一 Runtime Contract。
2. 实现 DeepSeekHarnessRuntime。
3. 建立 Cordis Context。
4. 建立 OctoAgent Plugin Bundle。
5. 接入 Agent Registry。
6. 接入 Agent Loop。
7. 接入模型请求。
8. 接入流式事件。
9. 接入取消和中断。
10. 接入错误处理。
11. 建立生命周期管理。
12. 建立 Trace。

验收：

- 新 Runtime 可以独立运行。
- 业务层不直接依赖 DSH API。
- 支持多个 Session。
- 支持并发请求。
- 支持中断。
- 支持异常退出。
- Runtime 释放后不存在明显资源泄漏。

## 阶段 3：模型、工具与上下文迁移

**目标：** 恢复完整 Agent 执行能力。

工作内容：

1. 迁移模型 Provider。
2. 迁移 Tool Registry。
3. 迁移 Tool Calling。
4. 迁移系统提示词。
5. 迁移上下文注入。
6. 迁移 Token 统计。
7. 迁移多模态消息。
8. 迁移工具执行状态。
9. 迁移重试机制。
10. 迁移工具权限管理。

验收：

- 现有模型全部完成兼容性测试。
- 原有工具全部完成迁移。
- 工具调用参数正确。
- 工具结果正确。
- 流式输出正常。
- 图片输入正常。
- Reasoning 模式正常。
- 超时、取消和失败恢复正常。

## 阶段 4：Session、Persistence 与历史迁移

**目标：** 建立稳定可靠的会话持久化体系。

工作内容：

1. 实现 Session Persistence Adapter。
2. 建立 Event Log。
3. 建立事件版本机制。
4. 建立旧版数据读取器。
5. 实现历史数据转换。
6. 实现附件引用转换。
7. 实现历史会话恢复。
8. 实现 Session Fork。
9. 实现会话分享和导入。
10. 实现异常退出恢复。
11. 实现迁移备份与回滚。
12. 完成历史数据兼容测试。

验收：

- 新会话可以正常保存和恢复。
- 历史会话可以正常查看。
- 历史会话可以继续对话。
- Tool Call 和 Result 不丢失。
- 图片和附件引用不丢失。
- 分享和导入正常。
- 异常退出不会造成已确认消息丢失。
- 不会盲目重放未知执行状态的工具。

## 阶段 5：Context、Compaction 与 Memory

**目标：** 完成上下文管理能力迁移。

工作内容：

1. 建立 Context Manager。
2. 建立 Token Meter。
3. 建立 Context Projection。
4. 迁移 Compaction。
5. 迁移 Tool Result Pruner。
6. 迁移 Image Offload。
7. 迁移摘要提纯。
8. 迁移超限恢复。
9. 迁移 Memory Worker。
10. 建立跨 Session 记忆注入。
11. 建立 Project / Workspace 隔离。
12. 完成长期对话测试。

验收：

- 长对话可以持续执行。
- 压缩后关键信息保留。
- 压缩前原始历史完整。
- 超限后能够恢复。
- 多轮压缩结果稳定。
- Memory 可以正常提取和读取。
- 不同项目之间不存在记忆串扰。
- 不出现重复记忆写入和数据覆盖。

## 阶段 6：Skill、MCP、插件和安全机制

**目标：** 建立统一插件能力体系。

工作内容：

1. Skill 接入。
2. MCP 接入。
3. Tool 生命周期统一。
4. Plugin Manifest。
5. Plugin Dependency。
6. Plugin Lifecycle。
7. Hook 机制。
8. 插件配置管理。
9. 工具权限审批。
10. Sandbox。
11. 插件异常隔离。
12. 插件安装卸载测试。

验收：

- 现有 Skill 全部可正常使用。
- 现有 MCP 全部可正常使用。
- 工具权限控制正常。
- 插件安装卸载正常。
- 插件异常不影响 Runtime。
- 不出现工具重复注册。
- 不出现插件资源泄漏。
- 未经授权的高风险操作不能执行。

## 阶段 7：多 Agent 与长程任务

**目标：** 建立新底座下的复杂任务执行能力。

工作内容：

1. Subagent Provider。
2. Agent Delegation。
3. Agent Teams。
4. Task Registry。
5. Task Plan。
6. Milestone。
7. Checkpoint。
8. Background Jobs。
9. 任务恢复。
10. 并行执行。
11. 任务结果验证。
12. 任务失败修复。

验收：

- 可以创建多个 Agent。
- 可以独立执行子任务。
- 可以汇总任务结果。
- 可以中断和恢复。
- 可以跨进程恢复长程任务。
- 可以处理部分失败。
- 不会重复执行已完成的副作用任务。
- 最终结果具备明确验收状态。

## 阶段 8：Electron、Chat 与 Studio 全面接入

**目标：** 将新底座接入完整 OctoAgent 产品。

工作内容：

1. Main 进程 Runtime 接入。
2. IPC 事件适配。
3. Chat UI 适配。
4. Session List 适配。
5. Message Renderer 适配。
6. Studio 适配。
7. Design Agent 适配。
8. 资产库适配。
9. 附件适配。
10. 日志和监控接入。
11. macOS 运行测试。
12. Windows 运行测试。

验收：

- 产品 UI 无需感知底座差异。
- 原有业务能力正常。
- Studio 正常。
- 多会话正常。
- 多模态输入正常。
- 客户端启动正常。
- 会话切换正常。
- 资源释放正常。
- 无明显性能退化。

## 阶段 9：全面测试、性能优化与稳定性验收

**目标：** 完成最终质量验证。

工作内容：

1. 单元测试。
2. Runtime Contract 测试。
3. 插件测试。
4. Session 测试。
5. Context 测试。
6. Memory 测试。
7. Multi-Agent 测试。
8. 历史数据迁移测试。
9. Electron E2E。
10. 压力测试。
11. 故障注入。
12. Benchmark 对比。
13. 性能优化。
14. 安全测试。
15. 打包发布测试。

验收：

- 所有 P0 测试通过。
- 无 P0/P1 缺陷。
- 核心功能达到原版本基线。
- 关键性能指标无明显退化。
- 历史数据迁移通过。
- macOS、Windows 构建通过。
- 长程任务能够跨进程恢复。
- 可以形成正式发布版本。

---

# 十、质量评测体系

必须建立迁移前后对比体系。

不能只通过人工对话判断新底座是否可用。

## 10.1 Benchmark 分类

建议建立不少于 60 项固定底座专项回归任务，并纳入现有 OctoAgent Agent 评测体系。

| 类别 | 建议数量 | 评测内容 |
|---|---:|---|
| 基础对话 | 10 | 对话、上下文理解、流式响应 |
| Tool Calling | 10 | 工具选择、参数、结果处理 |
| 文件与 Workspace | 10 | 文件读写、搜索、工作空间 |
| 长上下文 | 10 | 上下文压缩、摘要、超限恢复 |
| Session 与 Memory | 10 | 会话恢复、跨会话记忆 |
| Multi-Agent | 5 | 子任务委派、协作和汇总 |
| 长程任务 | 5 | Checkpoint、恢复、持续执行 |
| **合计** | **60** | |

另外增加：

- 历史会话迁移专项测试。
- 多模态专项测试。
- Studio 专项测试。
- MCP / Skill 专项测试。
- Electron 客户端专项测试。
- 崩溃恢复专项测试。

## 10.2 评测指标

| 维度 | 指标 |
|---|---|
| 执行能力 | Task Success Rate |
| 工具能力 | Tool Calling Accuracy |
| 上下文 | Context Retention |
| 压缩 | Compaction Information Retention |
| 恢复 | Session Recovery Success |
| 长程任务 | Task Resume Success |
| 多 Agent | Delegation Success |
| 稳定性 | Crash Recovery Rate |
| 性能 | TTFT、执行耗时、P95 |
| 资源 | CPU、Memory、Token Consumption |

## 10.3 对比要求

必须在相同模型、相同任务、相同输入和尽可能相同运行环境下比较新旧底座。

重点关注：

1. 新底座是否提高任务完成率。
2. 是否降低工具调用失败率。
3. 是否提升长程任务恢复能力。
4. 是否降低上下文压缩造成的信息损失。
5. 是否改善多 Agent 协作。
6. 是否出现新的性能瓶颈。
7. 是否增加 Token 消耗。
8. 是否引入新的稳定性问题。

最终形成新旧底座对比报告。

---

# 十一、性能与稳定性指标

以阶段 0 建立的真实基线为准。

建议采用以下验收要求：

| 指标 | 验收标准 |
|---|---|
| Runtime 启动 | 不得出现明显启动退化 |
| 首 Token 延迟 | P95 相对基线退化不超过 10% |
| 工具调用延迟 | P95 相对基线退化不超过 10% |
| 会话恢复 | 所有故障注入场景通过 |
| 会话完整性 | 已确认消息零丢失 |
| 资源释放 | 长时间运行无持续性泄漏 |
| 并发执行 | 支持多个 Session 独立执行 |
| 上下文压缩 | 关键任务信息保留 |
| 长程任务 | 支持跨进程恢复 |
| 客户端 | macOS、Windows 正常运行 |

上述指标为项目目标，最终以基线数据和专项测试报告确认。

---

# 十二、版本切换与上线策略

采用分阶段切换，不能直接删除原有运行逻辑。

## 第一阶段：开发验证

- 新旧 Runtime 独立。
- DSH Runtime 作为实验性实现。
- 使用测试数据验证。
- 不影响现有用户会话。

## 第二阶段：内部试运行

- 提供 Runtime 选择开关。
- 新建测试会话默认使用 DSH。
- 对比新旧执行结果。
- 收集运行日志和性能指标。

## 第三阶段：默认切换

- DSH 成为默认 Runtime。
- 新建会话全部使用 DSH。
- 历史 OpenCode 会话通过兼容层读取和转换。
- 保留必要的迁移回滚能力。

## 第四阶段：旧底座收敛

- 移除旧 Agent Loop 的生产执行路径。
- 清理不再使用的 OpenCode 专属依赖。
- 保留必要的历史数据读取和迁移代码。
- 统一 Runtime 配置。
- 清理重复实现。

最终不能长期维持两套完整 Agent Runtime 并行运行。

---

# 十三、项目交付物

最终必须交付以下内容。

| 交付物 | 说明 |
|---|---|
| 架构设计文档 | 新底座完整架构 |
| ADR | 核心架构决策记录 |
| Runtime Adapter | 统一运行时接口 |
| DSH Integration | DeepSeek Harness 集成 |
| Plugin Bundle | OctoAgent 插件组合 |
| Model Adapter | 模型适配层 |
| Tool Adapter | 工具适配层 |
| Session Persistence | 会话持久化 |
| Migration | 历史数据迁移 |
| Context Manager | 上下文管理 |
| Compaction | 自动压缩 |
| Memory Plugin | 记忆插件 |
| Skill/MCP Adapter | 技能与 MCP 适配 |
| Subagent | 多 Agent |
| Task Registry | 长程任务管理 |
| Checkpoint | 断点恢复 |
| Telemetry | 日志与 Trace |
| Test Suite | 自动化测试 |
| Benchmark Report | 新旧底座对比 |
| Performance Report | 性能报告 |
| Release Package | macOS / Windows 发布版本 |
| Migration Guide | 历史数据迁移说明 |
| Rollback Guide | 回滚说明 |

---

# 十四、长程任务执行规则

本项目属于跨模块、跨阶段的长期架构改造。

执行 Agent 必须以最终交付结果为目标，而不是以完成某个阶段的代码修改为目标。

## 14.1 自主执行要求

1. 自主分析代码库。
2. 自主制定实施顺序。
3. 自主拆分任务。
4. 自主决定模块依赖。
5. 自主完成代码开发。
6. 自主运行测试。
7. 自主分析失败原因。
8. 自主修复问题。
9. 自主进行代码 Review。
10. 自主更新技术文档。
11. 自主推进下一阶段。
12. 直到最终验收全部通过。

不得在每个阶段完成后等待用户发送继续指令。

## 14.2 任务状态管理

必须在仓库中维护长程任务文档。

建议：

```text
docs/goal/deepseek-harness-migration/
    README.md
    ARCHITECTURE.md
    IMPLEMENTATION_PLAN.md
    PROGRESS.md
    DECISIONS.md
    RISK_REGISTER.md
    TEST_PLAN.md
    TEST_REPORT.md
    MIGRATION_REPORT.md
    RELEASE_CHECKLIST.md
```

每完成一个阶段，必须更新：

- 已完成事项。
- 未完成事项。
- 代码变更。
- 测试结果。
- 遇到的问题。
- 修复情况。
- 下一阶段任务。
- 当前 Git 状态。

## 14.3 故障恢复

长程开发过程中，如果遇到：

- 测试失败。
- 编译失败。
- 依赖冲突。
- API 不兼容。
- 运行时异常。
- 数据迁移失败。
- 性能退化。
- 历史功能回归。

必须主动分析、修复和重新验证。

不能简单跳过失败测试。

不能通过删除测试、降低测试标准或绕开原有业务能力来实现测试通过。

如果某个上游 API 发生变化，必须评估兼容影响，更新锁定版本和适配代码。

## 14.4 Git 管理

1. 基于最新 dev 创建独立功能分支。
2. 建议分支名：`feat/deepseek-harness-runtime-migration`。
3. 每个阶段保持独立、可审查的提交。
4. 不允许破坏 dev 分支。
5. 不允许未经验证直接覆盖历史数据。
6. 不允许提交密钥和敏感配置。
7. 不允许将未完成的代码标记为最终交付。

---

# 十五、最终验收标准

只有同时满足以下要求，项目才算真正完成。

### A. 底座切换

- [ ] DSH 成为 OctoAgent 默认 Agent Runtime。
- [ ] Cordis Runtime 正常运行。
- [ ] Runtime Adapter 完整。
- [ ] OpenCode 旧 Agent Loop 不再承担生产执行。
- [ ] 不存在不必要的双 Runtime 逻辑。

### B. 产品功能

- [ ] Chat 正常。
- [ ] 多模型正常。
- [ ] Tool Calling 正常。
- [ ] Skill 正常。
- [ ] MCP 正常。
- [ ] Memory 正常。
- [ ] Multi-Agent 正常。
- [ ] Studio 正常。
- [ ] 无限画布正常。
- [ ] 资产库正常。
- [ ] 附件正常。
- [ ] 多模态正常。
- [ ] 会话分享正常。
- [ ] 语音输入正常。

### C. 数据安全

- [ ] 历史会话可以读取。
- [ ] 历史会话可以继续对话。
- [ ] 附件数据完整。
- [ ] 会话事件完整。
- [ ] 异常退出可恢复。
- [ ] 工具副作用不会盲目重复执行。
- [ ] 数据迁移支持回滚。

### D. 长程任务

- [ ] 支持任务拆解。
- [ ] 支持任务状态持久化。
- [ ] 支持 Checkpoint。
- [ ] 支持断点续跑。
- [ ] 支持多 Agent。
- [ ] 支持后台任务。
- [ ] 支持跨进程恢复。
- [ ] 支持结果验收。

### E. 质量与发布

- [ ] 自动化测试全部通过。
- [ ] Benchmark 达到既定目标。
- [ ] 无 P0/P1 缺陷。
- [ ] 无重大性能退化。
- [ ] macOS 构建成功。
- [ ] Windows 构建成功。
- [ ] 完整测试报告。
- [ ] 完整迁移文档。
- [ ] 完整发布文档。
- [ ] 可以形成正式可交付版本。

---

# 十六、最终交付定义

本项目最终不是交付一个 DSH 接入 Demo，也不是交付一个能够简单对话的新客户端。

而是交付一个真正完成底座切换的 OctoAgent：

**底层采用 DeepSeek Harness，产品层保留 OctoAgent，能力层全面插件化，执行层支持多 Agent，任务层支持长程执行，数据层支持可靠持久化，质量层具备自动化评测和恢复能力。**

最终形成：

**一个以 DeepSeek Harness 为运行时内核、以 OctoAgent 为产品载体、以插件生态为能力扩展方式的新一代 Agent 平台。**

项目完成的唯一判断标准：

不是代码是否改完，而是新版本是否可以稳定运行、完整承接现有用户能力、可靠执行复杂任务，并且通过全部测试和验收标准。


---

# 十七、执行结论与分支策略（2026-12-14 记录）

> 本节为执行过程中由用户确认的结论，**补充**而非改写上文各阶段定义。

## 17.1 分支策略（用户决策）

- **不合并到 `dev`（也不合并 `main`）**：`exp/harness-base-switch` 在当前分支持续演进；`dev` 为受保护分支，直接推送被分支保护拒绝（`protected branch hook declined`），且用户明确不需要合入。
- 分支已推送至 `origin/exp/harness-base-switch`（**65 个提交领先 `origin/dev`，0 behind**，已把 `origin/dev` 的上游改动合并进来两次并通过验证）。
- 永不 force push、不改写历史；打 tag / 发布需在用户确认后单独执行（`publish.yml` 需 `vars.PUBLISH_ENABLED == 'true'`）。

## 17.2 平台与体积范围（用户决策）

- **不打包 macOS ARM64 与 Windows 版本**，发布范围为 **macOS x64**。
- **接受** 压缩摘要提示词/比例型预留与 OctoAgent in-tree 的差异（阶段 5 决定不自研 `CompactionEngine`）。
- **接受** DSH 运行时闭包体积（实测 840 MB + Node 运行时）。

## 17.3 阶段状态（截至 2026-12-14）

- 阶段 0–8：全部完成（含阶段 5 的等价性处置、阶段 7 的 stub + **真实 provider** 委派验证、阶段 8 的会话列表/消息视图/分页/标准 prompt/资产库/Studio 历史/Electron 主进程接入）。
- 阶段 9：三轮分块全量回归完成（第三轮失败出现次数 141 → 141，ADDED 项全部单独复跑通过）；根构建 **9/9**；`test/runtime` **91 pass / 0 fail**；`test/server` **12 fail**（与合并前一致，`origin/dev` 同口径 16）；故障注入与压力、Electron 42 主进程冒烟（3/3）、20 分钟 soak（7200 turn / 0 失败）、含 provider benchmark（5 轮）、真实 provider 委派验证均已执行。
- 仍未执行：renderer/UI 级 Electron E2E、8 小时稳定性、真实负载压力。

## 17.4 「可发布」判定

在 §17.3 的未执行项完成或由用户显式接受之前，**不宣称形成正式可交付版本**；当前状态为「发布门禁（构建 / 回归 / 性能 / 契约）已通过，剩余为体验与长稳验证项」。

## 17.5 验收范围再收窄（用户决策，2026-12-14）

| 项 | 用户决定 | 影响 |
|---|---|---|
| 正式安装包验收（签名/公证/安装/升级/卸载/回滚） | **不需要处理** | 从发布前必做项中移除；Electron 主进程冒烟（随包模式 + 退出清理）作为替代证据 |
| 更大规模真实负载压力 | **不需要处理** | 保留已完成的 12 轮顺序 + 5×3 并发 + 20 分钟/8 小时 soak |
| 打 tag / 发布 | **不需要** | 分支 `exp/harness-base-switch` 在 origin 上演进即可 |
| UI 级 Electron E2E | **待用户提供条件**（见 §17.6） | 未完成 |
| 60 项 Benchmark 全矩阵 + 压缩质量对比 | **待用户提供信息**（见 §17.6） | 未完成 |

## 17.6 待用户提供的内容

### UI 级 Electron E2E

1. 是否允许安装 Playwright（`playwright` / `@playwright/test`）作为 devDependency（或装在仓库外目录）
2. 确认用 **dev 模式**（`electron-vite dev`）而不是打包产物（安装包验收已不需要）
3. 桌面端进入聊天是否需要登录？若需要，提供**测试账号**或 bypass 开关（如 `OCTO_SKIP_AUTH`）
4. 是否允许我在本机**启动真实窗口**（会占用桌面）

### 60 项 Benchmark 全矩阵 + 压缩质量对比

1. 「之前配置过」的配置在哪里？（仓库路径 / 本机路径 / 文档）——我只需要**场景与参数定义**，不会读取密钥文件
2. 60 项是否按任务书 §10.1 Benchmark 分类 / §10.2 评测指标来生成矩阵（默认按它做）
3. 压缩质量对比的判定方式：**模型评审**（需要评审模型凭据/额度）还是**人工打分**；是否接受用同一 provider 自动评分
