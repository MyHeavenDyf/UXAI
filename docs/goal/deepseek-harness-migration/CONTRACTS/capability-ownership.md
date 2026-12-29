# 能力分界契约(capability-ownership)

**版本:** 1.0　**最后更新:** 2026-12-28　**责任阶段:** M16 起,全程有效

> 定义七项核心能力 + 跨切面能力在 DSH 与隔离层之间的分界:DSH 拥有**执行语义**,隔离层(经边界宪章的四个公开面)拥有**资源、安全与呈现**。决策:D-122;边界约束见 [boundary-charter.md](./boundary-charter.md)。

## 1. 分界表

| 能力 | DSH 职责(语义权威) | Octo 职责(全部经隔离层) | 代码落点 | 状态 |
|---|---|---|---|---|
| Agent Loop | 循环控制与 turn 语义 | Provider 栈 / ToolRegistry / MCP 凭据经**回环桥**执行(D1:模型与工具的实际执行在 Octo 资源层);发起、展示 | `model-bridge` / `tool-bridge` / `mcp-bridge` | ✅ |
| Goal | 持续推进、轮次、暂停与恢复 | 目标栏、操作入口 | `goalAction`(`control.ts`)/ `NativeGoalBar` | ✅ |
| Plan Mode | 计划模式、计划生成与退出 | 审阅、修改、批准界面(**revision 由隔离层自维护**) | 命令面 + projection;M16-T1 补原语 | ❌ M16-T1 |
| Subagent | 创建、执行、控制 | 展示、跳转、停止控制、persona/preset 注入 | `agent-instance.ts` / `octo-agent-persona` | ✅ |
| Agent Teams | 成员协作、消息及共享任务 | 团队开关、协作面板 | `plan-board.ts` / `NativeCollabPanel` | ✅ |
| Workflow | 并行、串行、阶段编排 | 发起入口、只读展示 | `workflow-runs.ts` / `NativeWorkflowPanel` | ✅ |
| Jobs | 后台任务执行、日志、取消 | 列表、kill 请求+确认、按原生 id 去重 | jobs 桥(`control.ts`)/ 协作面板 | ✅ |
| 权限与审批(跨切面) | 原生审批语义、逐次 ask | 审批/问题转发 dock、审批原因展示 | `approval.ts` / `question.ts` | ✅ |
| 队列与会话权限(跨切面) | 队列存储、`/permission` 语义 | steer 投递、权限控件 | `NativeQueueDock` / `/permission` 路径 | ✅ |

## 2. D1:回环桥定位(显式化)

DSH 不直连模型 API:其 LLM 调用经 `octo-model-bridge` 转回 Octo Provider 栈,工具经 `octo-tool-bridge` 走 Octo ToolRegistry,MCP 经 `octo-mcp-bridge` 代理(含 OAuth 凭据)。理由:Octo Provider 栈是唯一权威(凭据、状态灯、provider 插件、`directory+provider+model` 路由);DSH 为黑盒(边界宪章),把凭据塞进黑盒违反隔离方向。代价(回环一跳、DSH 升级双侧重验)由版本矩阵管控。

## 3. 引擎互斥(过渡期,已冻结)

`SessionEngine = native | legacy`(`engine.ts`):native 引擎下 DSH 拥有 Goal/Teams/Subagent/Jobs,产品只观察;legacy 保留产品 TaskPlan 为步骤权威。工具可见性按引擎互斥(`LEGACY_DENY`/`NATIVE_DENY`,**单一权威定义在 `octo-runtime/index.js`**,host 侧零副本)。**legacy 自 M16-T2 起冻结为 fix-only(D-124)**:新能力只做 native 侧,`task-plan.ts` 行数封顶 2055;回滚开关 `OPENCODE_RUNTIME_NATIVE_AGENT=0` 保留,删除条件见 D-124。

## 4. 变更规则

- 新能力一律只做 native 侧(legacy 冻结);
- 任何一侧职责移动 = 本契约递增版本 + `DECISIONS.md` 登记;
- UI 原则:服务端拥有状态机,UI 只读 + 显式操作。
