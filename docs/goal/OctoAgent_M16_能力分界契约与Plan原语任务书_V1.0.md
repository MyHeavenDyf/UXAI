# OctoAgent M16 能力分界契约与 Plan 原语任务书

**V1.0 · 2026-12-28 · 按能力分界表收口 DSH 底层架构(契约固化 + Plan Mode 原语 + legacy 冻结 + 事件面原生化)**

| 项目 | 约定 |
|---|---|
| 分支 | MyHeavenDyf/UXAI · `exp/harness-base-switch` |
| 评审基线 | [0a5bd3334](https://github.com/MyHeavenDyf/UXAI/commit/0a5bd3334) · DSH 0.3.0-rc.2 |
| 适用范围 | `packages/opencode/src/runtime/` 桥接层、`packages/octo-runtime` 控制面插件、Make/Insight 的计划审阅消费层、`docs/goal/deepseek-harness-migration/CONTRACTS/` |
| 使用方式 | M15 之后的新里程碑。输入是「能力分界表」(见 §0)与 M15 验收记录的剩余缺口 |
| 明确排除 | 不把模型调用/工具执行迁入 DSH(见 D1);不删除 legacy 引擎(只冻结,见 T2);不为 Workflow 面板新增启停控件;不改 in-tree 回滚路径 |

**验收目标**　七项核心能力在代码与文档中呈现同一分界:DSH 拥有执行语义,Octo 拥有资源层与呈现层;Plan Mode 具备原生审阅/修改/批准路径(不再借道通用 question dock 双轨);legacy 路径冻结后不再增长;任务板事件从轮询改为订阅。

## 0. 能力分界表(修订版)

输入是同事提交的「4.1 DSH 原生提供的核心能力」表。经与代码核对,三处修订:

| 能力 | DSH 职责 | Octo 职责 | 现状 |
|---|---|---|---|
| Agent Loop | 循环控制与 turn 语义;模型/工具经回环桥由 Octo 资源层执行 | Provider 栈、ToolRegistry、MCP 凭据与代理;发起请求、展示过程 | ✅ 已对齐(D1 契约化) |
| Goal | 持续推进、轮次、暂停与恢复 | 目标栏、操作入口 | ✅ 已对齐 |
| Plan Mode | 计划模式、计划生成与退出 | 审阅、修改、批准界面 | ❌ **T1 补齐** |
| Subagent | 创建、执行、控制子 Agent | 展示、跳转、停止控制、persona/preset 注入 | ✅ 已对齐 |
| Agent Teams | 成员协作、消息及共享任务 | 团队开关和协作面板 | ✅ native 默认;T2 冻结 legacy |
| Workflow | 并行、串行、阶段编排 | 发起入口和运行展示(只读) | ✅ 已对齐 |
| Jobs | 后台任务执行、日志、取消 | 后台任务列表、kill 请求+确认、去重 | ✅ 已对齐 |
| (跨切面)权限与审批 | 原生审批语义、逐次 ask | 审批/问题转发 dock、审批原因展示 | ✅ 已实现,入契约 |
| (跨切面)队列与会话权限 | 队列存储、/permission 语义 | steer 投递、权限控件 | ✅ 已实现,入契约 |

已核实的代码事实(区别于 M11 时点台账):

- native 引擎已是新会话默认:`engine.ts` `engineForNewRoot` = 回滚开关 → 活跃 legacy 计划 → native;`nativeAgentEnabled` 未设置时为 true。
- 任务板 flag 默认 `write`:`task-board.ts:34`(in-tree 强制 off 仍保留)。
- Plan Mode 现状:`/plan` 走 M13 命令面;历史 `exit_plan_mode` 渲染只读复审卡片、无批准按钮;实时审阅由 question dock 承载;控制面无 plan 专用原语(对比 goal 有 `goalAction`/`goal`)。
- 任务板 SSE 为 2 秒轮询(M11 第一百九十九批),非事件订阅。

## 1. 决策点

### D1　模型调用归属:保留回环桥并契约化(建议已采纳,执行时不再重开)

`model-bridge.ts` 把 DSH 的 LLM 调用转回 Octo Provider 栈;`tool-bridge.ts` 把产品 ToolRegistry 暴露给 DSH。**不迁移**。理由:Octo Provider 栈是唯一权威(凭据、状态灯、provider 插件、`directory+provider+model` 路由);DSH 为 rc 版且 protocol client→server 仅 8 个方法,复制凭据等于维护两套 provider 体系。代价(回环一跳、DSH 升级双侧重验)由 T4 版本矩阵管控。分界表按 §0 修订版措辞。

### D2　Plan 批准形态:Spike 定桥,两种落地都合法

- **首选**:DSH 的 `exit_plan_mode` 批准语义若可结构化识别(专用批准面或 question 载荷含结构化 plan/revision),则控制面加 `POST /session/plan`(approve/reject,带 revision CAS)。
- **降级**:若批准只能走 question 应答,则原语降级为对 question 的结构化封装(绑定 requestID + 计划正文投影),批准最终落 question 应答;契约如实记录该边界。

## 2. 开发任务

### T0　契约固化(纯文档,1 批次)

**风险**　分界长期停留在口头/表格,后续开发会重新出现双写或第二控制权威。

- [ ] `docs/goal/deepseek-harness-migration/CONTRACTS/` 新增 `capability-ownership`:七行 + 跨切面的分界、D1 决策、回环桥的定位(语义权威 vs 资源层)。
- [ ] `DECISIONS.md` 登记 D1(回环桥从隐含变显式)与 D2 的 Spike 结论。
- [ ] `src/runtime/` 各桥模块头部注释指向对应契约条目(只加指针,不改逻辑)。

**DoD**　契约评审通过;`bun typecheck`(packages/opencode)通过;无代码行为变更。

### T1　Plan Mode 原语与批准界面(核心缺口,4–6 批次)

**风险**　批准界面缺失使 Plan Mode 成为分界表中唯一未闭环能力;陈旧批准会破坏计划一致性。

- [ ] **Spike(S1)**:真实 DSH 0.3.0-rc.2 验证 `exit_plan_mode` 的批准语义——question 载荷是否含结构化 plan/revision、有无专用批准面。结论写入 `SPIKES.md` 并决定 D2 形态。
- [ ] **控制面原语**:`octo-runtime` 插件加路由;`control.ts` 加方法(参照 `goalAction` 的 CAS 模式,`control.ts:463`);`session-view.ts` 加 `getRuntimePlan`(projection 读,冷会话回读)与批准/拒绝操作。
- [ ] **Octo 消费层**:`NativePlanReview`——审阅(展开计划正文)、修改(经 M13 命令面注入 `/plan` 消息)、批准/拒绝(走新原语)。替代「只读卡片 + 通用 question dock」双轨;question dock 保留为降级路径。
- [ ] 陈旧 revision 的批准被 CAS 拒绝并提示重新读取。

**DoD**　真实 DSH 集成测试全链路:进入 plan → 模型提交计划 → 拒绝 → 修改意见 → 再提交 → 批准 → 执行;陈旧 revision 批准被拒;冷会话 projection 回读。`packages/opencode` 与 `packages/app` typecheck 通过。

### T2　Legacy 引擎冻结(3 批次)

**风险**　双引擎长期并行维护;`task-plan.ts`(2054 行)持续增长。

- [ ] 用 `hasActiveLegacyPlan`(`engine.ts:33`)统计存量活跃 legacy 计划,给出迁移/完成窗口;存量不清零不删除任何 legacy 代码。
- [ ] `OPENCODE_RUNTIME_NATIVE_AGENT=0` 回滚路径保留(安全网,至少保留到 DSH 出正式版)。
- [ ] legacy 路径「只修不增」:新能力一律只做 native 侧;`LEGACY_DENY`/`NATIVE_DENY` 工具互斥表收敛为单一权威表。
- [ ] 冻结声明入 `DECISIONS.md`;`task-plan.ts` 行数不再增长作为回归断言。

**DoD**　新会话 100% native(回归既有断言);legacy 冻结声明登记;互斥表单一权威并有测试覆盖。

### T3　事件面原生化(2 批次)

**风险**　2 秒轮询是事件面最后一个非原生化点;轮询与事件混用会造成顺序歧义。

- [ ] `octo-runtime` 利用既有 SSE 转发基础设施(assistant-stream 同路径)加 tasks/board 事件源。
- [ ] `agent-task-events.ts` 从轮询切订阅;轮询降级为冷启动兜底(订阅建立前的首读)。
- [ ] 事件顺序与 `boardPlanSignature` 一致性断言(沿用 M11 第一百九十九批语义)。

**DoD**　board 变更延迟从 ≤2s 降到事件级(真实 DSH 集成测试断言);冷启动兜底路径有测试。

### T4　版本矩阵与合入演练(并行,持续)

- [ ] DSH 正式版发布后加入版本矩阵(现有 0.3.0-rc.2 / 0.2.2-rc.5 回归基线扩一列);升级先跑 `test/runtime` 全量双侧。
- [ ] 定期 merge-tree 试合并演练(不真合并),冲突文件数超 45(M11 时点 39 + 阈值)向用户报警。

## 3. 顺序与依赖

```
T0(契约)─→ T1(Plan 原语)─→ T2(legacy 冻结)
              │                  │
              └─→ T3(事件面)←───┘   (均依赖契约先行)
T4 与所有阶段并行
```

优先级:T1 > T2 > T3。T1 是分界表唯一真正缺失的能力;T2 是最大的架构简化收益;T3 是体验优化。

## 4. 验收记录

按仓库惯例另建 `OctoAgent_M16_能力分界契约与Plan原语验收记录_V1.md`;未执行的用例如实标「未测」。每批次更新 `PROGRESS.md`。
