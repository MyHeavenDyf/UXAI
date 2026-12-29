# OctoAgent M15 DSH 原生能力对齐与稳定性修复验收记录（V2）

- 日期：2026-12-28
- 分支：`exp/harness-base-switch`
- 任务书：[M15 V5.1](./OctoAgent_M15_DSH原生能力对齐与稳定性修复任务书_V5.1.md)
- 评审基线：`0a5bd3334daad4fd49b2b78af674f4e371b8262e`
- 候选提交：`b8925ddf474c1ca2105cf2af5883116829be261f`
- 运行时：DSH `0.3.0-rc.2`（使用仓库桌面包内的实际二进制）
- 平台：macOS arm64；Bun `1.3.13`
- 结论：**代码与自动化证据已落地，但完整 29 项人工、跨平台、性能与贯穿验收未执行，不能宣告完整交付。**

> 本记录只把实际执行过的自动化用例记为通过。未执行、未复现或只有源码断言的路径一律记为「未测」，不以 V1 记录或旧候选结果替代。

## 1. 候选范围

候选 `b8925ddf4` 在 `0a5bd3334` 之上实现 T1–T4、T6 的代码与回归测试，并保留 V5.1 任务书。T5 的重复问题按任务书要求先定位层级，本次未获得可复现的页面级证据，因此未做猜测性修复。

工作区另有 4 个与本次无关的未提交改动（macOS 文件夹访问权限提示相关），未包含在候选提交中：

- `packages/desktop/electron-builder.config.ts`
- `packages/desktop/scripts/predev.ts`
- `packages/opencode/src/runtime/process.ts`
- `packages/opencode/test/runtime/process.test.ts`

## 2. 实现摘要

### T1 插件安装与首次使用

- 检查请求增加代次保护，只接收当前来源的最新响应；手动 spec/registry、市场条目、索引、搜索文本、目标 profile 变化时立即作废旧检查。
- 确认安装前检查 `inspectPending`/`installPending`；安装入口增加并发锁，连续确认只发起一次。
- 取消按钮只在原生 `installing` 阶段展示；`too-late` 时切换到 `applying`。
- 安装状态改为模块级、按目录保存：关闭并重新打开设置界面后，用原 `requestId` 调用 `wait-install` 恢复等待；`wait-install` 返回 `null` 时刷新已安装列表并显示「结果待核对」，不推断成功或取消；提供「重新检查」。
- 应用重启后的恢复不做承诺，界面显示明确提示。
- market 索引加载中显示加载态；加载失败提供重试；错误与安装诊断做脱敏。
- 对话预填来源后自动走同一 `inspect` 规则。

### T2 命令反馈与单轮上下文隔离

- `interpretSessionCommandResult` 识别 DSH `session/query` 的 `{ kind: "command", execution: { result } }` 结构；没有可识别回执时返回 `unknown`，不再默认 `accepted`。
- `verifyCommandState` 对 `goal clear` 只在读取到显式 `goal: null` 时判为 `accepted`；读取失败或缺少目标字段返回 `unknown`。
- Make 在超时、传输异常和回执不足时各核对一次原会话；显式拒绝保留原生错误并恢复原稿。
- Insight 改为共用 `interpretSessionCommandResult` / `verifyCommandState`，不再保留第二套 `result.error` / `info.error` 判定。
- 服务端 `/goal` 原生命令错误不再包装成普通 assistant message，而是返回带原生原因的错误响应。
- 新增 DSH `/session/turn-context`：插件/工作流选择作为单轮上下文在命令执行前设置、执行后清理；工作区/长期指令仍走会话上下文。Make/Insight 的正常 prompt 和命令路径都携带工作流意图。

### T3 工作流历史与后台控制

- 新增有界尾部读取 `getRuntimeWorkflowTrace`（只返回 `tool-workflow/*` 事件和 `workflow` 工具调用），不再由客户端从 0 固定扫描十页。
- 面板只在可见消息已出现 `workflow` 工具调用时才请求工作流历史；普通会话不发起工作流 trace 请求。
- 历史与实时按 `runId` 合并；`mergeWorkflowRuns` 保留终态、结束序号、已知 `jobId`/模式。
- 后台 `jobId` 只在「工具调用区间唯一包含该 run 的 `run-start`」时关联；同名、多候选或名称不一致时不关联，避免按名称/时间邻近猜测。
- 历史不完整时显示「部分历史未加载，请核对后再操作」；无可靠关联时显示「待核对」，不提供定向停止。
- 子会话跳转先通过 `agentInstances` 解析 `productSessionID`；解析失败时说明原因，不进入空白页。

### T4 工作流发起与对话展示

- `+ → 工作流` 与 `/workflow` 快捷项改为切换「本轮是否使用 DSH `workflow` 工具」的意图，不再插入 prompt 模板。
- 意图以可移除标签展示，默认前台，可切换后台；随本轮 parts 传递并进入队列快照，下一轮不继承。
- 不引入命名工作流目录、注册表或第二套执行系统；标签只表达意图，未调用工具时明确说明未启动。
- 运行失败/成员失败时面板自动展开；与 T3 共用历史读取和渲染路径。

### T5 多 Agent 正确性

- 已执行真实 DSH Teams 集成测试（见 3.3），覆盖两名真实子 Agent 共享任务板、单独停止、任务重派与成员消息投递。
- 已执行部分既有 M15 T6/T8 UI 测试；T10 源码测试未在本次重跑。未新增按文本去重的实现。

### T6 普通会话开销

- 工作流面板不再调用 `composition.trace`；仅在 `hasWorkflow` 为真时调用一次有界 `workflowTrace`。
- 无工作流工具调用的普通会话不发起工作流历史请求；实时事件订阅仍保留，作为轻量状态通知。
- 未执行 100 次切换的 P95、长任务、请求/监听/内存趋势测量；未执行 Windows 覆盖。

## 3. 自动化验证

### 3.1 类型检查

```bash
cd packages/app && bunx --bun bun@1.3.13 typecheck   # 通过
cd packages/opencode && bunx --bun bun@1.3.13 typecheck  # 通过
```

### 3.2 App 单元/源码回归

```bash
cd packages/app && bunx --bun bun@1.3.13 test \
  ./octoapp/utils/command-receipt.test.ts \
  ./octoapp/utils/command-dispatch.test.ts \
  ./octoapp/utils/queue-receipt-match.test.ts \
  ./octoapp/pages/make/m15-t5-command-receipts.test.ts \
  ./octoapp/pages/insight/m15-t5-command-receipts.test.ts \
  ./octoapp/utils/workflow-runs.test.ts \
  ./octoapp/utils/workflow-intent.test.ts \
  ./octoapp/utils/m15-t3-workflow-entry.test.ts \
  ./octoapp/utils/plugin-tool-intent.test.ts \
  ./octoapp/pages/make/m15-t22-plugin-tools.test.ts \
  ./octoapp/pages/make/m15-t23-plugin-install.test.ts \
  ./octoapp/utils/plugin-install-intent.test.ts \
  ./octoapp/utils/plugin-market-install.test.ts \
  ./octoapp/pages/insight/utils/asset-send.test.ts \
  ./octoapp/pages/insight/m15-t8-insight-steer.test.ts \
  ./octoapp/pages/insight/utils/slash-command.test.ts \
  ./octoapp/pages/session/m15-t6-subtask-binding.test.ts
```

结果：**77 pass，0 fail**。

### 3.3 真实 DSH 集成

```bash
cd packages/opencode
export OCTO_DSH_BIN=".../dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
export OCTO_NODE_BIN=".../Contents/Resources/node/bin/node"
bunx --bun bun@1.3.13 test test/runtime/m15-t3-workflow.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m15-t22-plugin-command.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m13-native-teams.integration.test.ts
```

| 测试 | 结果 | 覆盖 |
| --- | --- | --- |
| `m15-t3-workflow.integration.test.ts` | 3 pass | 真实 workflow run/phase/member/outcome/end；后台 job id；并行评审后串行汇总；新增 `getRuntimeWorkflowTrace` 返回持久事件与 workflow 工具调用 |
| `m15-t22-plugin-command.integration.test.ts` | 1 pass | 真实插件命令列表与 `command/run`、`command/done` 回执 |
| `m13-native-teams.integration.test.ts` | 4 pass | 两名真实子 Agent 共享任务板、单独停止、任务重派、成员消息投递 |

### 3.4 UI 组件测试

```bash
cd packages/app
OCTO_M15_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/settings-plugins.test.tsx
OCTO_M15_WORKFLOW_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/native-workflow-panel.test.tsx
OCTO_M15_PLUGIN_TOOLS_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/plugin-tool-menu.test.tsx
```

| 测试 | 结果 | 覆盖 |
| --- | --- | --- |
| `settings-plugins.test.tsx` | 6 pass | 已安装/受保护项、启停、诊断、对话预填、关闭后重开恢复等待 |
| `native-workflow-panel.test.tsx` | 2 pass | 运行/成员/后台 job、子会话跳转、无工作流时不请求历史 |
| `plugin-tool-menu.test.tsx` | 6 pass | 会话工具列表、未知来源、缺失管理工具引导、可移除意图标签 |
| `native-collab-panel.test.tsx` | 13 pass | Teams/Jobs 面板既有回归 |
| `native-agent-panel.test.tsx` | 13 pass | Goal/Plan/Teams 控件既有回归 |
| `native-queue-dock.test.tsx` | 7 pass | 原生队列既有回归 |
| `native-permission-control.test.tsx` | 1 pass | 权限切换既有回归（单独运行） |

> 多文件合并运行 UI 测试时，`native-permission-control.test.tsx` 会因其他测试文件的 `mock.module("@/utils/runtime-composition")` 缺少 `projectionUnit` 而失败；该文件单独运行通过。这是测试模块 mock 隔离问题，不是产品路径失败。

## 4. 29 项验收矩阵

状态只使用：通过 / 失败 / 未测 / 受阻 / 不适用。

| 编号 | 状态 | 证据与说明 |
| --- | --- | --- |
| P01 | 未测 | 新旧 profile 启动、升级/回退未执行；候选未改动 profile 生成主路径 |
| P02 | 未测 | 取消、权限拒绝、受保护项、缺 pnpm、不兼容版本未执行 |
| P03 | 未测 | 全新 profile 无索引 → 添加 → 搜索安装 → 启用 → 首次调用未执行；market 加载/重试代码已补 |
| P04 | 未测 | Git/tarball 预检、非 bundle、重复安装未执行 |
| P05 | 未测 | 两页插件工具/命令真实 E2E 未执行；现有源码/集成证据仅覆盖部分路径 |
| P06 | 未测 | 真实模型 `plugin_market` 发现 → 预填 → 返回草稿 E2E 未执行 |
| W01 | 未测 | 真实 workflow 后端测试通过；可用子会话跳转与成员失败/取消未做页面 E2E |
| W02 | 未测 | 后台 run/job 后端测试通过；切会话/刷新/重放/Jobs 关联未做页面 E2E |
| W03 | 未测 | 两页「+ → 工作流」/斜杠/自然语言/撤销/排队/不继承未做页面 E2E |
| W04 | 未测 | 前后台历史回看、返回原消息、只读、重新提交未做页面 E2E |
| X01 | 未测 | 工作流运行中修改需重启插件配置未执行 |
| V01 | 未测 | Make/Insight Goal 工作区与图片输入未做真实页面验证 |
| V02 | 未测 | 模型/推理档位对照请求记录未执行 |
| V03 | 未测 | Plan 详情、自定义反馈、刷新展示未执行 |
| V04 | 未测 | 回执丢失/拒绝/不可判定/迟到响应的真实模拟未执行；纯函数测试通过 |
| V05 | 未测 | 首条/中间/末条继续、Fork 失败、显式回滚未做真实点击 |
| V06 | 未测 | A→B 快速切换、Teams 元数据迟到未做真实进程测试 |
| V07 | 未测 | 同文不同附件逆序确认、编辑/停止/删除/指导未执行 |
| V08 | 未测 | 繁忙折叠新增成员、子任务提问/授权定位未做页面 E2E |
| V09 | 未测 | M13 Goal 生命周期/暂停重启/plan projection 未在本次候选重跑 |
| V10 | 未测 | 未执行 0a5bd3334 vs 候选的性能对照 |
| A01 | 未测 | Plan 提修改/刷新/批准/拒绝写入/回看旧计划未做真实页面操作 |
| A02 | 未测 | 两条排队、指导与原轮结束竞争未做真实页面操作 |
| A03 | 未测 | 断连/退出运行时/限流后继续未执行 |
| A04 | 未测 | Goal+Teams 四组合、同名成员引用/返回/停止未做页面 E2E |
| A05 | 未测 | A/B 会话权限隔离、目录外写入、过期审批、切回未执行 |
| A06 | 未测 | 工具失败/输出上限/重试/审批/压缩后的时间线未执行 |
| A07 | 未测 | >50,000 字符日志尾部错误、并行作业、重连、单独停止未执行 |
| A08 | 未测 | 正文命令误触发、带图命令、本地文件、Skill/MCP、目录切换、失联未执行 |

**贯穿验收**：未测。  
**Octo 产品冒烟**：未测。  
**Windows 覆盖**：未测。  
**性能 P95/长任务/请求/监听/内存趋势**：未测。

## 5. 限制与剩余工作

1. **T5 重复问题未复现**：本次没有在真实模型/页面上复现「子Agent执行成功」重复。已执行 Teams 真实 DSH 集成测试和既有源码/UI 测试，未做按文本去重、隐藏工具记录或只保留最后一条回复的改动。需要在目标环境按 V5.1 的最小输入补一次真实复现，记录原生派发次数、事件序号、消息身份和页面观测，再决定是否修改。
2. **T6 性能数据缺失**：代码层已避免普通会话调用 `composition.trace`，但没有桌面自动化环境测量 100 次切换的 P95、长任务、请求、监听和内存趋势。
3. **页面级 E2E 缺失**：29 项中多数需要真实页面点击、跨会话竞争、真实企业模型/环境；本次只完成了自动化与真实 DSH 后端测试，不能把 V1 的旧记录直接转为通过。
4. **Windows 未覆盖**：本候选只在 macOS arm64 验证。
5. **工作区保留项**：4 个与 M15 无关的未提交改动仍在工作区，未进入候选 SHA；候选 SHA 只包含本次 M15 改动。
6. **T1 安装恢复的边界**：模块级状态只跨设置界面关闭/重开；应用重启后不承诺恢复，已在界面提示。`wait-install` 返回 `null` 时只刷新已安装列表并显示待核对，不自动重装。

## 6. 复现命令索引

```bash
# 类型检查
cd packages/app && bunx --bun bun@1.3.13 typecheck
cd packages/opencode && bunx --bun bun@1.3.13 typecheck

# App 非 UI 回归（77 pass）
cd packages/app && bunx --bun bun@1.3.13 test \
  ./octoapp/utils/command-receipt.test.ts \
  ./octoapp/utils/command-dispatch.test.ts \
  ./octoapp/utils/queue-receipt-match.test.ts \
  ./octoapp/pages/make/m15-t5-command-receipts.test.ts \
  ./octoapp/pages/insight/m15-t5-command-receipts.test.ts \
  ./octoapp/utils/workflow-runs.test.ts \
  ./octoapp/utils/workflow-intent.test.ts \
  ./octoapp/utils/m15-t3-workflow-entry.test.ts \
  ./octoapp/utils/plugin-tool-intent.test.ts \
  ./octoapp/pages/make/m15-t22-plugin-tools.test.ts \
  ./octoapp/pages/make/m15-t23-plugin-install.test.ts \
  ./octoapp/utils/plugin-install-intent.test.ts \
  ./octoapp/utils/plugin-market-install.test.ts \
  ./octoapp/pages/insight/utils/asset-send.test.ts \
  ./octoapp/pages/insight/m15-t8-insight-steer.test.ts \
  ./octoapp/pages/insight/utils/slash-command.test.ts \
  ./octoapp/pages/session/m15-t6-subtask-binding.test.ts

# UI 回归（按文件单独运行，避免 mock 互相污染）
cd packages/app
OCTO_M15_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/settings-plugins.test.tsx
OCTO_M15_WORKFLOW_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/native-workflow-panel.test.tsx
OCTO_M15_PLUGIN_TOOLS_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/plugin-tool-menu.test.tsx
OCTO_M13_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/native-collab-panel.test.tsx
OCTO_M13_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/native-agent-panel.test.tsx
OCTO_M13_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/native-queue-dock.test.tsx
OCTO_M15_PERMISSION_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/native-permission-control.test.tsx

# 真实 DSH 集成
cd packages/opencode
export OCTO_DSH_BIN=".../dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
export OCTO_NODE_BIN=".../Contents/Resources/node/bin/node"
bunx --bun bun@1.3.13 test test/runtime/m15-t3-workflow.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m15-t22-plugin-command.integration.test.ts
bunx --bun bun@1.3.13 test test/runtime/m13-native-teams.integration.test.ts
```
