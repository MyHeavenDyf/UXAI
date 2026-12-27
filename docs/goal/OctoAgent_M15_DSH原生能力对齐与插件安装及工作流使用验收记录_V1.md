# OctoAgent M15 DSH 原生能力对齐与插件安装及工作流使用验收记录（V1）

- 日期：2026-12-27
- 分支：`exp/harness-base-switch`
- 候选提交：`af79f840f185e571766ae99febc4e30a97884c9a`
- 基线：`fd66ab1569e1b8f0ab44bff93674fce478d1698c`（已包含；自基线共 46 个提交）
- 任务书：[OctoAgent_M14_核心交互修复任务书_V3.1.md](./OctoAgent_M14_核心交互修复任务书_V3.1.md)
- 上一版记录：[OctoAgent_M14_核心交互修复验收记录_V1.md](./OctoAgent_M14_核心交互修复验收记录_V1.md)

> **结论：候选实现，未完成完整验收，不能宣告完整交付。**  
> T1–T14 的主要代码与针对性自动化用例已落地。T2.2 已实现 `/` 命令来源列表、`+ → 插件` 当前会话工具选择、每轮隐藏意图（真实 DSH 测试验证意图到达模型并触发真实工具调用）、来源未知标签、插件详情使用方式与行加载诊断、队列快照；工具列表为空时会读取原生插件/ bundle 状态，显示加载失败插件名、停用数量、bundle 错误及其原生 diagnostic（认证/加载/连接原因据此透传，不猜来源）。新增 `/session/commands` 原生桥后，Make/Insight 可列出并执行 DSH 插件命令，真实插件命令测试已记录 `command/run` + `command/done` 与 `definitionId`；仍缺「未认证」等能力的独立分类标签。T2.3 已实现走原生 `plugin_manager` 的逐次审批路径、审批原因展示与默认 ask，真实 DSH 模型驱动测试验证了 `plugin_manager` 审批、拒绝零变更、允许一次安装和真实 `tool/call` 事件，也验证了模型经 `plugin_market` 读取真实索引并得到安装 target；从 `plugin_market` 结果打开预填来源的插件设置确认页已实现，但真实模型对话中的发现→预填安装/返回草稿以及管理工具缺失回退未做 E2E。PL05 仍未完全通过，PL06 尚未完成完整 E2E 验收；PL01–PL04、W01–W04、X01、V01–V10、A01–A08 的完整用户路径多数尚未执行；G0–G3 未全部关闭；V10 性能对照、贯穿验收、人工页面点击记录和桌面打包副本重建未执行。未执行的用例在本记录中如实标记为「未测」，不以 M14 结果替代。
>
> 当前候选额外重跑的 M13 Goal 生命周期/暂停重启/plan projection（6 pass）、M13 运行中重启（1 pass）、手动 `/compact`（1 pass）、profile 生成/幂等/配置保留（9 pass）均通过；这些作为 V09/V01–V03/A03/A06/PL01 的部分证据，不改变完整验收未完成的结论。

## 1. 环境与候选

- macOS，Asia/Shanghai
- DSH：`0.3.0-rc.2`
- DSH bin：`/Users/blue-zone-mac/Desktop/octo-project/UXAI-new/packages/desktop/dist/mac-arm64/Octo Agent Dev.app/Contents/Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`
- 打包 Node：`/Users/blue-zone-mac/Desktop/octo-project/UXAI-new/packages/desktop/dist/mac-arm64/Octo Agent Dev.app/Contents/Resources/node/bin/node`
- Bun：`1.3.13`（`bunx --bun bun@1.3.13`）
- 真实 DSH 测试模型：`octo-test/test-model`（本地 mock 模型服务，声明 `attachment: true` 与 text/image modalities；不依赖真实付费模型）
- 隔离 profile：每个集成测试使用独立临时 DSH home（`OPENCODE_RUNTIME_DSH_HOME`）与独立工作区；未改动开发者日常 profile。
- 启动组合（T1 隔离 profile 实测）：`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-sdk-app`、`@deepseek-ai/dsh-experimental-plugin-market-bundle`；`tool-plugin-market` 行挂载 `@deepseek-ai/dsh-plugin-market/tools`；permission preset 为 `read-only`、`workspace-write`，默认 `workspace-write`。
- App 构建：`packages/app` 执行 `bunx --bun bun@1.3.13 run build` 通过；最后一次构建在 T13 之后，T14 与 T1 测试改动不改变 App 生产代码。桌面打包 shell 未重建，集成测试使用现有打包 DSH 0.3.0-rc.2。

### 候选提交

```
af79f840f feat(M15-T2.3): guide missing plugin_market to settings discovery
c48198256 feat(M15-T2.2): refresh the open tool menu on plugin changes
f892af2ce feat(M15-T2.2): refresh native plugin commands on plugin changes
a4b2185bd feat(M15-T2.2): list and run DSH plugin commands
d0606eba7 test(M15-T2.3): verify model-driven plugin_market discovery
1c286405e test(M15-T1): verify an offline market index is reported
ed0f50437 feat(M15-T2.2): show native plugin diagnostics for unavailable tools
f4c43b0b2 test(M15-T3): verify parallel review then serial summary
896640e86 test(M15-T9): verify the native /goal command path
4972d3537 feat(M15-T2.2): explain unavailable plugin tools with native status
5d3d29d47 test(M15-T2.3): verify model-driven plugin approval and install
d25faec79 test(M15-T8): cover two queued items and steer retention
7fb4aae18 test(M15-T2.2): verify the hidden plugin intent reaches the model
604fbb07e feat(M15-T2.3): open prefilled plugin settings from market results
f493c0fc2 feat(M15-T2.2): show plugin usage guidance and row diagnostics
9eecf40cd fix(M15-T2.3): gate plugin_manager approvals and show the native reason
19018d737 feat(M15-T2.2): expose plugin commands and per-turn tools
18b480392 test(M15-T1): wait for the native market service before listing indexes
0f8c59fd2 test(M15-T14): cover command, attachment and directory boundaries
15d83ec03 feat(M15-T13): deduplicate jobs and show owner/detail
0c99bf6f5 feat(M15-T12): open an on-demand member inspector and usage
d1a28583a feat(M15-T10): teams first turn and stable member references
1a059bade feat(M15-T6): surface subtask request sources and waiting state
d60c5b6c6 feat(M15-T7): reopen historical plan reviews read-only
6b04d9206 feat(M15-T8): add native steer for insight queues
cb7229bc9 feat(M15-T5): distinguish rejected and unknown command results
b1831537e feat(M15-T9): restore cold goals with the durable revision
35ab58565 feat(M15-T4/T11): separate continue from rollback and add session permissions
7b8ef94ff feat(M15-T3): add workflow entry and durable run panel
440385e55 feat(M15-T2): add plugin settings and installation flow
b0c8af774 feat(M15-T2): bridge DSH plugin manager and market
5a92ea722 feat(M15-T1): preserve DSH profile config and expose plugin market
```

## 2. 实现摘要

- **T1**：profile 初始化保留/合并用户配置；挂载 `plugin-market` bundle 与 `tool-plugin-market`；T1 集成测试断言 `plugin_manager`、`plugin_market`、`workflow` 工具可见，market 索引为空，profile 包与 cordis patch 含市场 bundle/tool。
- **T2**：设置 → 插件页，已安装/发现页签，bundle/行级启停、更新列表、卸载、市场索引添加/移除/刷新、搜索/详情/安装、手动来源 inspect/确认、安装进度/脱敏日志/取消、restart-required 提示、Octo 必需扩展只读保护、插件变更 SSE。T2 本地 bundle 安装/进度/列表/卸载真实 DSH 集成通过。
  - **T2.2**：Make/Insight 的 `/` 列表包含当前加载命令（不再只显示 MCP），并新增原生 `/session/commands` 桥：DSH 插件命令以「来源未知」合并、名称冲突不覆盖已有命令；来源无法映射时显示「来源未知」。新增 `+ → 插件` 当前会话工具菜单，经新原生 `/session/tools` 桥读取模型可见工具，支持每轮可移除选择、隐藏上下文意图、Insight 排队快照；工具归属未暴露时保留原名不猜来源。已安装 bundle 展开后显示使用方式与行加载诊断；工具列表为空时读取原生插件/bundle 状态，显示加载失败插件名、停用数量、bundle 错误及其原生 diagnostic。插件管理器变更时，打开的插件工具菜单与 Make/Insight 的命令列表都会刷新。T3 真实 DSH 测试验证隐藏意图随普通 prompt 转换到达模型并触发真实 `workflow` 工具调用；T2.3 真实 DSH 模型驱动测试记录到真实 `plugin_manager` 的 `tool/call` 事件；T2.2 真实插件命令测试记录到 `command/run` + `command/done` 并以真实 `definitionId` 返回描述。剩余缺口是「未认证」等能力缺少独立分类标签（当前透传原生 diagnostic）以及各能力的配置入口细节。
  - **T2.3**：发现走已挂载的 `plugin_market`，变更走已授权的原生 `plugin_manager`；`plugin_manager` 默认权限改为逐次 `ask`，两个权限弹窗显示原生审批原因（精确参数），并对 `plugin_manager` 隐藏持久 `always`。从 `plugin_market` 的 `entries/defaultVersion/versions` 结构化结果可打开原生插件设置的预填来源确认页，点击只预填不自动安装。真实 DSH 模型驱动测试验证：拒绝审批后 profile 不变，允许一次后安装一次，随后可移除；模型经 `plugin_market` 读取本地 format-1 索引并得到安装 target 也已验证。当前会话未暴露 `plugin_market` 时，`+ → 插件` 菜单会明确提示并打开设置页的发现页；UI 测试已覆盖。**真实模型发现后进入预填页、返回草稿与 `plugin_manager` 缺失时的真实 E2E 仍未完成。**
- **T3**：Make/Insight 的 `+ → 工作流`、`/workflow`、只读历史工作流面板、DSH 持久事件解析、前景/后台、runId/jobId、成员/phase/子会话。T3 真实前景 + 后台 workflow 集成通过。
- **T4**：「从这里继续」只构造草稿与 Fork 边界，不调用 `executeRevert`；显式文件/消息回滚保留独立确认入口；Fork 发送复用 `SubmitReceipts` 与 `restoreSubmittedDraft`；T4 源码级测试 4 个通过。
- **T5**：命令结果区分 DSH `result.kind=error`、in-tree `info.error`、传输错误；`/plan`、`/goal`、`/permission` 12 秒超时后读取原生 plan/goal/permissions 状态；不匹配或读取失败为 `unknown` 并提示「结果待确认」，不自动重放；命令循环区分 rejected/unknown。队列回执文本兜底只允许无附件的回执与无附件的宿主行配对，附件/乱序/身份冲突不误配。T5 单元与源码测试 26 个通过。
- **T6**：父子会话的 question/permission 请求在父视图显示来源会话与「等待你的答复」；答复仍使用请求自身 `requestID`/`sessionID`；协作面板显示等待成员与任务阻塞原因。T6 源码/UI 测试通过。
- **T7**：`/plan` 进入、冷会话 plan projection 回读、`/plan off` 退出真实 DSH 集成通过；历史 `exit_plan_mode` 工具调用渲染为只读计划复审卡片，可展开计划正文，不提供批准按钮；实时审阅仍由 question dock 承载。
- **T8**：Make 队列 steer/edit/remove；Insight 本地队列在原生运行中提供「指导」并挂载 `NativeQueueDock`；本地项先移除锁定、原生接收后不重复投递；prompt 被拒绝时恢复本地项，prompt 已接收但 steer 失败时保留原生队列项。真实 DSH 队列集成验证 enqueue/edit/停止后保留/remove/steer。
- **T9**：冷会话读取持久 `goal/change` projection，使用真实 id/revision；`getRuntimeGoal` 优先 projection，清空返回 null，旧日志回退 summary；active-but-disarmed 文案改为「目标已保留，继续执行」。真实 DSH 验证冷目标读取不自动续跑、显式继续在轮次上限处被原生拒绝且目标不变。
- **T10**：新会话提供受控 Teams 开关；Make/Insight 首条消息发送前在根会话启用 Teams，失败恢复草稿并提示，不静默降级；协作面板可插入带 session id 与父路径的成员引用，与「打开」直接进入子会话区分；单独停止成员需确认并说明其他成员继续运行。T10 源码/UI 测试通过。
- **T11**：新增原生当前会话权限控件：读取 `permissions` projection，通过 `/permission` 命令切换 `read-only`/`workspace-write`，先确认影响范围，再回读 projection；不写 profile、不自动开放完全访问。真实 DSH 验证 `/permission` 目录、A/B 会话隔离、projection 与 sandbox/approval 事件。
- **T12**：协作面板按需打开成员 Inspector/Usage；区分请求模型与实际模型（含 reasoning effort），从 Trace per-attempt usage 取 `reasoningTokens` 显示；缺失值保持 unknown；压缩成功/失败/停滞状态由现有消息时间线展示。T12 UI/源码测试通过。
- **T13**：协作面板作业列表按原生 job id 去重，显示 owner/detail；保留按偏移读取日志、省略提示、停止请求/确认/自然结束/未知状态。T13 UI/源码测试通过。
- **T14**：Slash 解析拒绝代码块、引号与正文中的 `/goal`/`/plan`；Make 命令边界只在显式开头 `/` 且命令名边界匹配时进入控制路径；控制命令附件拒绝与草稿恢复、目录/会话切换清理、当前会话 Skill 数据来源有源码检查。
- **T1 测试稳定性**：market 服务启动存在短暂竞态，T1 集成测试增加有限重试；首次运行曾出现 `ConnectionRefused`，重试后通过。

## 3. 验证结果

### 3.1 类型检查与构建

```bash
cd packages/app && bunx --bun bun@1.3.13 typecheck        # 通过
cd packages/opencode && bunx --bun bun@1.3.13 typecheck   # 通过
cd packages/app && bunx --bun bun@1.3.13 run build        # 通过
git diff --check                                           # 通过
```

### 3.2 真实 DSH 集成测试

```bash
cd packages/opencode
export OCTO_DSH_BIN=".../Octo Agent Dev.app/Contents/Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
export OCTO_NODE_BIN=".../Octo Agent Dev.app/Contents/Resources/node/bin/node"
bunx --bun bun@1.3.13 test test/runtime/m15-t1-profile-market.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m15-t2-plugin-install.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m15-t3-workflow.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m15-t7-plan.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m15-t8-queue.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m15-t9-goal-recovery.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m15-t11-permission.integration.test.ts
```

| 测试 | 结果 | 关键断言 |
|---|---|---|
| `m15-t1-profile-market` | 2 pass | DSH 版本 0.3.0-rc.2；tools 含 `plugin_manager`/`plugin_market`/`workflow`；passthrough preset 含 `plugin_market`；bundle 含 `dsh-base`；market 索引为 `[]`；profile 包与 patch 含市场 bundle/tool；不可达索引：`market-search` 以生产 query 形状失败，`market-list-indexes` 报出错误而非静默丢弃 |
| `m15-t2-plugin-install` | 通过 | 隔离 profile 本地 bundle inspect/install/进度/list/remove |
| `m15-t3-workflow` | 3 pass | 真实前景 run/phase/member/outcome/end；后台 workflow run 与 job id；真实会话 `session/tools` 返回 `workflow`；隐藏插件意图到达模型并触发真实 `tool/call`；并行评审两成员后串行汇总，阶段/成员/结果/run end 通过 |
| `m15-t7-plan` | 通过 | `/plan` 进入、冷会话 plan projection、`/plan off` 退出 |
| `m15-t8-queue` | 通过 | 两条排队、edit、steer 到 next-step、停止后 next-turn/next-step 保留、remove |
| `m15-t9-goal-recovery` | 通过 | 冷目标真实 revision、无自动续跑、显式继续在轮次上限处被拒且目标不变 |
| `m15-t11-permission` | 通过 | `/permission` 目录、A/B 隔离、projection、permission/preset + sandbox/mode + approval/policy 事件 |
| `m15-t23-plugin-dialog` | 通过 | 真实 DSH + 受控模型：`plugin_manager` 审批 reason、拒绝后 profile 不变、允许一次后安装一次、真实 `tool/call` 事件、随后移除 |
| `m15-t23-plugin-market-discovery` | 通过 | 真实 DSH + 受控模型 + 本地 format-1 市场索引：`plugin_market` `list_plugins` 结果为 `m15-market-bundle@1.0.0`，真实 `tool/call` 事件 |
| `m15-t22-plugin-command` | 通过 | 真实 DSH 插件命令 bundle 安装后重启；`session/commands` 返回 `m15-command` 的 description/input/definitionId；`/m15-command hello world` 返回 success 与文本；真实 `command/run` + `command/done` |

> T1 首次运行出现 `http://127.0.0.1:<port>/plugins/market/indexes` 的 `ConnectionRefused`；增加对 market 服务启动的有限重试后通过。该现象是原生 market 服务启动竞态，不是组合未挂载；生产 UI 仍需对同类启动竞态显示加载/重试。
>
> T2.2/T2.3 改动后重新运行 T1、T2、T3 真实 DSH 测试均通过。`m15-t23-plugin-dialog` 用真实 DSH 和受控模型验证 `plugin_manager` 审批 reason、拒绝零变更、允许一次安装与真实 `tool/call`；`m15-t23-plugin-market-discovery` 验证模型经原生 `plugin_market` 读取索引并得到安装 target；`m15-t22-plugin-command` 验证真实插件命令被发现和回执执行；`approval-adapter.test.ts` 保留为适配器单测。

### 3.2.1 当前候选重跑的既有回归

| 测试 | 结果 | 覆盖 |
|---|---|---|
| `m13-goal-lifecycle.integration.test.ts` | 6 pass | 模型完成 Goal 后停止与新 Goal 身份；暂停 Goal 跨运行时重启保持 disarmed、不自动续跑；编辑暂停 Goal 后恢复只跑一轮；context part 不进入 `/goal` objective 但到达模型；命令图片到达模型且 objective 保持干净；plan mode 从 DSH plan projection 可读 |
| `m13-a09-a31-restart.integration.test.ts` | 1 pass | old/native 家族在运行中重启，不交叉补偿 |
| `compaction.integration.test.ts` | 1 pass | 手动 `/compact` 写入持久 compaction 生命周期 |
| `m15-t9-goal-recovery.integration.test.ts` | 2 pass | 冷 Goal 真实 revision、显式继续受轮次上限拒绝且 Goal 不变；`/goal` 真实进入 native `session/command` 路径并投影 objective |
| `profile.test.ts` | 9 pass | profile bundle/controller/plugin 行生成、DSH 0.3 组合与启动等待；重复初始化幂等；保留用户 package/bundle/row/disable 记录；冲突行拒绝覆盖；损坏 profile 报解析错误；技能目录合并 |

### 3.3 App/UI/源码测试

UI 测试使用：

```bash
cd packages/app
OCTO_M13_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts <path>
```

| 范围 | 结果 |
|---|---|
| `command-receipt.test.ts` + `command-dispatch.test.ts` + `queue-receipt-match.test.ts` + `m15-t5-command-receipts.test.ts` | 26 pass |
| `native-queue-dock.test.tsx` | 7 pass |
| `native-agent-panel.test.tsx` | 13 pass |
| `native-collab-panel.test.tsx` | 13 pass |
| `question-dock.test.tsx` | 1 pass |
| `plan-review-history.test.tsx` + `m15-t7-plan-review.test.ts` | 1 + 2 pass |
| `m15-t4-continue-from-here.test.ts` | 4 pass |
| `m15-t6-subtask-binding.test.ts` + `m15-t6-subtask-source.test.tsx` | 3 + 2 pass |
| `m15-t8-insight-steer.test.ts` + `asset-send.test.ts` | 2 + 9 pass |
| `m15-t10-teams.test.ts` | 3 pass |
| `native-permission-control.test.tsx` | 1 pass |
| `agent-inspector.test.tsx` + `m15-t12-inspector.test.ts` + `task-center-a11y-i18n.m10.test.tsx` | 3 + 3 + 11 pass |
| `m15-t13-jobs.test.ts` | 2 pass |
| `slash-command.test.ts` + `m15-t14-commands.test.ts` | 2 + 4 pass |
| `plugin-tool-intent.test.ts` + `m15-t22-plugin-tools.test.ts` + `asset-send.test.ts` | 3 + 5 + 9 pass |
| `plugin-tool-menu.test.tsx`（UI gate `OCTO_M15_PLUGIN_TOOLS_UI_TEST=1`） | 6 pass |
| `settings-plugins.test.tsx`（UI gate `OCTO_M15_UI_TEST=1`） | 5 pass |
| `approval-adapter.test.ts`（fake DSH 适配器；含 `plugin_manager` 权限映射） | 2 pass |
| `plugin-install-intent.test.ts` + `plugin-market-install.test.ts` + `m15-t23-plugin-install.test.ts` | 2 + 3 + 4 pass |

### 3.4 未执行的验证

- V10 性能对照（`7c58656f3` 基线 vs 候选，同机/同数据/同 DSH/同模型，普通、1 主 3 子展开、1 主 3 子折叠各 100 次切换）未执行；没有 P95/长任务/请求/监听/内存趋势表。
- A01–A08 的人工页面点击记录未执行；现有 UI 测试为自动化 DOM 测试，不替代人工页面记录。
- 贯穿验收未执行。
- 桌面打包 shell 未重建；App 构建产物已生成，但未重新打包桌面副本。
- 插件状态前后差异未保存为独立 diff 产物；T2 集成测试在隔离 profile 中断言了安装/列出/移除。
- 工作流 runId/jobId 对照未保存为独立产物；T3 集成测试断言了真实 run 事件与后台 job id。
- T2.2 已通过真实插件命令事件并覆盖插件变更后的工具/命令列表刷新；仍缺「未认证」等能力的独立分类标签（当前透传原生 diagnostic）与各能力配置入口细节。T2.3 已通过真实模型 `plugin_market` 发现，`plugin_market` 缺失时会引导至设置发现页；仍缺发现后进入预填页、返回草稿与 `plugin_manager` 缺失时的真实 E2E。PL05 未完全通过，PL06 未完成完整 E2E 验收。

## 4. 验收矩阵

状态只用：通过 / 受限通过 / 失败 / 未测 / 不适用 / 差距受阻。

| 编号 | 状态 | 证据与说明 |
|---|---|---|
| PL01 | 未测 | T1 组合/版本/profile 检查 2 pass；profile.test.ts 9 pass（幂等与用户配置保留）；新旧 profile 分别启动、安装/停用/重启/升级迁移/回退未完整执行 |
| PL02 | 未测 | 本地 bundle inspect/install/进度/list/remove 通过；索引离线经 `market-search`/`market-list-indexes` 报错通过；取消、权限拒绝、受保护项、缺 pnpm、不兼容版本未完整执行 |
| PL03 | 未测 | 全新 profile 无索引 → 添加索引 → 搜索安装 → 启用 → 首次调用未完整执行 |
| PL04 | 未测 | Git 与 tarball 来源有限预检未执行 |
| PL05 | 失败 | T2.2 已实现 `/` 命令来源列表与 `/session/commands` 桥、`+ → 插件` 当前会话工具菜单、每轮隐藏意图、来源未知标签、插件详情使用方式/行加载诊断、停用/加载失败/bundle 错误及其原生 diagnostic、队列快照；真实插件工具事件（`plugin_manager`/`plugin_market`/`workflow`）与真实插件命令事件（`command/run`+`command/done`）均通过；插件变更后的工具/命令刷新已覆盖；仍缺「未认证」独立分类标签与能力配置入口细节，PL05 未完全满足 |
| PL06 | 未测 | T2.3 已走原生 `plugin_manager` 路径并实现逐次审批、原生原因展示、默认 ask；真实模型驱动测试已验证拒绝零变更、允许一次安装与真实 `tool/call`；真实 `plugin_market` 读取本地索引得到安装 target 已通过；`plugin_market` 缺失时引导至设置发现页已实现；从结果打开预填设置页已实现，但真实模型发现后的预填安装/返回草稿与 `plugin_manager` 缺失时的真实 E2E 未做 |
| W01 | 未测 | T3 真实并行评审（两个 review 子 Agent）后串行 summary 通过，阶段/成员/结果/run end 已核对；可用子会话跳转、成员失败/取消未完整执行 |
| W02 | 未测 | T3 后台 run + jobId 通过；后台继续发消息、切会话、刷新、重复回放、停止及 Jobs 关联未完整执行 |
| W03 | 未测 | 两页 + → 工作流、斜杠、自然语言、正文误触发、撤销、工具未调用、失败恢复、排队、下一条普通消息不继承未完整执行 |
| W04 | 未测 | 前台/后台各一次、后台从 Jobs 返回原消息、历史只读、用户主动重新提交独立运行记录未完整执行 |
| X01 | 未测 | 工作流运行中修改需重启插件配置并选择稍后重启未执行 |
| V01–V03 | 未测 | T7 计划进入/冷回读/退出与历史计划卡片部分通过；M13 Goal 回归当前候选 6 pass（context/命令图片/plan projection）；Make/Insight 的 Goal 工作区、模型/推理档位、Plan 详情/自定义反馈、失败后下一轮不携带旧附件的完整 UI 路径未执行 |
| V04 | 未测 | T5 命令回执单元/源码测试通过；服务已执行但回执丢失、明确拒绝、状态不可判定、迟到响应未做真实模拟 |
| V05 | 未测 | T4 源码级测试通过；首条/中间/末条继续真实点击、刷新、Fork 失败、显式回滚确认/取消未完整执行 |
| V06–V08 | 未测 | T6/T8 的目标测试通过（来源、等待/阻塞、迟到成员、队列歧义、真实队列操作）；真实进程 A→B 快速切换、Teams 元数据迟到、队列逆序确认、繁忙折叠新增成员、子任务提问/授权未完整执行 |
| V09 | 未测 | M13 Goal 生命周期/暂停重启/plan projection 当前候选 6 pass；T9 `/goal` 真实 native `session/command` 路径通过；legacy `/goal` 入口未测，完整 V09 仍不计通过 |
| V10 | 未测 | 性能对照未执行，无对照表 |
| A01 | 未测 | Plan 提修改/刷新/批准最新版/拒绝写入/回看旧计划未完整执行 |
| A02-M | 未测 | T8 真实队列集成现已覆盖两条排队、edit、steer 到 next-step、停止后保留与 remove；原轮自然结束与页面刷新完整场景未执行 |
| A02-I | 未测 | Insight 原生 steer 已实现并有源码/afterSend 测试；DSH 队列两条项 edit/steer/停止保留已通过；Insight 页面两条排队完整场景未执行 |
| A03 | 未测 | T9 冷目标真实集成、`/goal` 命令路径与 UI 冷目标测试通过；M13 暂停 Goal 跨重启不自动续跑通过；断开页面连接、限流、已有文件改动后连续继续未完整执行 |
| A04 | 未测 | T10 Teams 首轮开关/启用 wiring、成员引用、停止确认的源码/UI 测试通过；Goal/Teams 四组合、同名不同父路径、直接发给成员、返回、停止成员、旧/失效成员未完整执行 |
| A05 | 未测 | T11 真实 `/permission` A/B 隔离通过；工作区内外写入、子成员继承、过期审批、切回未完整执行 |
| A06 | 未测 | T12 Inspector/Usage/推理 token 测试通过；`compaction.integration.test.ts` 手动 `/compact` 持久生命周期通过；工具失败、输出上限、重试、审批、刷新后完整时间线未执行 |
| A07 | 未测 | T13 作业去重/owner/detail、输出尾部/停止状态测试通过；>50,000 字符日志、并行工作流、重连、单独停止另一任务、文件变更回看未完整执行 |
| A08 | 未测 | T14 命令边界/附件拒绝/目录清理源码测试通过；普通正文含命令、真命令带图、本地文件引用、Skill/MCP、切换目录、模拟失联未完整执行 |

## 5. 阶段门禁

| 门禁 | 状态 | 说明 |
|---|---|---|
| G0 | 未关闭 | T1 组合/版本/profile 检查通过；PL01 完整持久化/迁移/回退未执行 |
| G1 | 未关闭 | T2 本地安装与 T3 前后台主路径通过；PL02–PL06、W01–W04、X01 未完整执行；PL05/PL06 失败 |
| G2 | 未关闭 | T4–T6 代码与目标测试通过；V04–V08 完整真实场景未执行 |
| G3 | 未关闭 | T7–T14 代码与目标测试通过；A01–A08、V01–V03、V09–V10、贯穿验收未完整执行 |

> 任务书要求 P0 未通过前不进入 P1 收尾。本候选在 PL05/PL06 未通过的情况下推进了 P1 代码实现与目标测试；因此不能按任务书宣告完整交付，也不能把本记录当作 G0–G3 全部通过。

## 6. 剩余限制与下一步

1. 完成 T2.2 剩余：「未认证」独立分类标签（当前透传原生 diagnostic）与各能力配置入口细节；继续核对来源映射与目录切换后的刷新。
2. 完成 T2.3 剩余：真实模型经 `plugin_market` 发现后进入预填页、返回草稿与 `plugin_manager` 缺失时的真实 E2E；`plugin_market` 缺失时的设置发现页引导已实现并有 UI 测试；原生 `plugin_manager` 逐次审批与拒绝零变更/允许一次安装已由真实 DSH 模型测试验证，但完整发现→预填→来源确认链仍未做 E2E。
3. 按任务书执行完整 PL01–PL06、W01–W04、X01、V01–V10、A01–A08 与贯穿验收；优先补真实页面点击、跨会话真实竞争、超时/丢回执模拟、Teams 首轮真实 DSH、Insight 页面 steer、Plan 审阅批准/拒绝/旧版、压缩/审批时间线、>50,000 日志、Skill/MCP/目录切换/失联。
4. 执行 V10 性能对照并保存 P95/长任务/请求/监听/内存趋势表。
5. 重建桌面打包副本，保存插件状态前后 diff、工作流 runId/jobId 对照、人工页面点击记录。
6. T1 market 服务启动竞态已在测试中加有限重试；生产市场页仍需加载/重试反馈，建议在完整验收中覆盖。

## 7. 与 M14 / fd66ab156 的关系

- 候选 `af79f840f` 包含 `fd66ab156`；自基线共 46 个提交，均在 `exp/harness-base-switch`。
- M15 的 V01–V10 全部重新列出并重新验收，不以 M14 记录替代；本记录中 V01–V10 仍为「未测」，表示 M15 的完整重新验收尚未完成，而不是沿用 M14 结论。
- M14 已完成的 Goal、Plan、队列、协作等实现被复用，但 M15 新增的 T4/T5/T7/T8/T9/T10/T11/T12/T13/T14 目标测试与本记录中的真实 DSH 集成结果，仅证明对应实现路径和局部验收，不构成完整交付。

## 8. 复现命令索引

```bash
# 类型检查
cd packages/app && bunx --bun bun@1.3.13 typecheck
cd packages/opencode && bunx --bun bun@1.3.13 typecheck

# App 构建
cd packages/app && bunx --bun bun@1.3.13 run build

# 普通单元/源码测试（按文件）
cd packages/app && bunx --bun bun@1.3.13 test \
  ./octoapp/utils/command-receipt.test.ts \
  ./octoapp/utils/command-dispatch.test.ts \
  ./octoapp/utils/queue-receipt-match.test.ts \
  ./octoapp/pages/make/m15-t5-command-receipts.test.ts \
  ./octoapp/pages/make/m15-t7-plan-review.test.ts \
  ./octoapp/pages/make/m15-t10-teams.test.ts \
  ./octoapp/pages/make/m15-t12-inspector.test.ts \
  ./octoapp/pages/make/m15-t13-jobs.test.ts \
  ./octoapp/pages/make/m15-t14-commands.test.ts \
  ./octoapp/utils/plugin-tool-intent.test.ts \
  ./octoapp/utils/plugin-install-intent.test.ts \
  ./octoapp/utils/plugin-market-install.test.ts \
  ./octoapp/pages/make/m15-t22-plugin-tools.test.ts \
  ./octoapp/pages/make/m15-t23-plugin-install.test.ts \
  ./octoapp/pages/insight/utils/asset-send.test.ts \
  ./octoapp/pages/insight/m15-t8-insight-steer.test.ts \
  ./octoapp/pages/insight/utils/slash-command.test.ts \
  ./octoapp/pages/session/m15-t6-subtask-binding.test.ts

# UI 测试（示例）
cd packages/app && OCTO_M13_UI_TEST=1 bunx --bun bun@1.3.13 test \
  --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/native-collab-panel.test.tsx
cd packages/app && OCTO_M15_PLUGIN_TOOLS_UI_TEST=1 bunx --bun bun@1.3.13 test \
  --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/plugin-tool-menu.test.tsx
cd packages/app && OCTO_M15_UI_TEST=1 bunx --bun bun@1.3.13 test \
  --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/settings-plugins.test.tsx

# 真实 DSH 集成（按文件；OCTO_DSH_BIN/OCTO_NODE_BIN 指向打包 DSH 0.3.0-rc.2）
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t1-profile-market.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t2-plugin-install.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t3-workflow.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t7-plan.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t8-queue.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t9-goal-recovery.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t11-permission.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t23-plugin-dialog.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t23-plugin-market-discovery.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m15-t22-plugin-command.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m13-goal-lifecycle.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m13-a09-a31-restart.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/compaction.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/profile.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/approval-adapter.test.ts
```
