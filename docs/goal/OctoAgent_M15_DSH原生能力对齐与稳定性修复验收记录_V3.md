# OctoAgent M15 DSH 原生能力对齐与稳定性修复验收记录（V3）

- 日期：2026-12-28
- 分支：`exp/harness-base-switch`
- 任务书：[M15 V5.3](./OctoAgent_M15_V5.3_桌面端与DSH稳定性修复任务书.md)
- 评审基线：`4806f523e0b450e7ef24f1ac65930526f3380290`
- 候选代码提交：`d3c864b7af783eb99cc1032b45ea3b2bf50268c3`
- 运行时：DSH `0.3.0-rc.2`（仓库桌面包内二进制）；DSH 集成测试 Node `24.22.3`
- 平台：macOS arm64；Bun `1.3.13`
- 结论：**F1–F6 的已确认代码缺陷已修复并取得自动化证据；F7 未复现，未做猜测性修改；F8 的自动化回归通过。真实打包桌面、实际企业模型、页面 E2E、Windows 与性能对照未执行，按 V5.3 的 P0 门禁，不能宣告完整验收或放行。**

> 本记录只把实际执行过的用例记为通过。未执行、未复现、只有源码断言或用替身运行环境取得的路径一律记为「未测」；不以 V2 或旧候选结果替代。

## 1. 候选范围

候选 `d3c864b7a` 在 `4806f523e` 之上完成 V5.3 的 F1–F6 代码修复与回归测试，并提交 V5.3 任务书。没有修改 DSH 源码，没有升级 DSH。F7 没有代码修改。

工作区原有、在本次候选中一并提交的未完成改动如下（它们分别支撑可读的服务端错误和 macOS 受保护目录下的运行时启动）：

- `packages/app/octoapp/context/sync.tsx`
- `packages/app/octoapp/utils/server-errors.ts`
- `packages/app/octoapp/utils/server-errors.test.ts`
- `packages/opencode/src/runtime/process.ts`
- `packages/opencode/test/runtime/process.test.ts`

本次新增：

- V5.3 任务书；
- 本 V3 验收记录（在候选代码提交之后单独提交，不改变候选代码 SHA）；
- F1–F6 的行为测试、组件测试和纯函数测试。

## 2. 实现摘要

- **F1**：Effect HttpApi 与 legacy Hono 的本地 CORS 允许头补齐 app SDK 实际携带的 `uiplustoken`、`X-Auth-Token`、`x-opencode-w3-account`、`x-opencode-models-api-source`、`x-opencode-models-api-url`；保留既有 Origin、认证和其它请求头限制。两套后端均加预检回归。
- **F2**：检查记录增加来源、目录、来源引用和检查身份；DSH profile 由 workspace 目录派生，因此目录身份同时覆盖目标 profile。来源、目录、索引、Registry、搜索文本、预填/手动输入变化时递增代次并清空旧结果，旧请求的成功、失败和 finally 都不能回写。确认时重新比对当前来源与目录；A→B 不重新检查时不会安装 A，连续确认只安装一次 B。
- **F3**：Goal `resume` 判定要求 `live === true`、`phase === "active"`、`activation === "armed"`；active 但 disarmed、冷会话、缺少激活信息均返回待确认，不再误报已生效。
- **F4**：上传清单从稳定会话上下文移出，成为带 `turnContext` 与 `uploadManifest` 元数据的单轮上下文；工作区指令仍走原会话通道。命令上下文应用改为按会话串行，覆盖收尾不会清除下一条命令的材料。
- **F5**：Insight 队列项增加 `workflow` 快照；入队成功后清理已提交选择，出队、编辑回填、立即指导和全局后台投递共用同一意图。
- **F6**：工作流尾部窗口按 `lastSeq + 1` 作为原生游标末端，避免漏掉最新 `run-end`；新增 `beforeSeq` 显式加载更早记录并补面板加载入口。只有结束事件时保留可识别的待补全节点，迟到的开始事件合并；重复的终态事件不回退。
- **F7**：当前 DSH 预设实际暴露的委派工具默认名为 `subagent`，不是任务书示例中的 `task`；保留该取证记录。没有页面级复现证据，不修改消息渲染。
- **F8**：文件刷新、请求取消/重试、macOS TCC CWD 降级和错误显示的自动化测试通过；实际打包版 TCC、Windows 和性能对照未执行。

## 3. 验证环境与命令

DSH 集成测试使用桌面包内的二进制：

```text
OCTO_DSH_BIN=packages/desktop/dist/mac-arm64/Octo Agent Dev.app/Contents/Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js
OCTO_NODE_BIN=packages/desktop/dist/mac-arm64/Octo Agent Dev.app/Contents/Resources/node/bin/node
```

### 3.1 类型检查

```bash
cd packages/app && bunx --bun bun@1.3.13 typecheck   # 通过
cd packages/opencode && bunx --bun bun@1.3.13 typecheck   # 通过
```

### 3.2 定向自动化测试

```bash
cd packages/app
OCTO_M15_UI_TEST=1 OCTO_M15_WORKFLOW_UI_TEST=1 \
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/utils/plugin-inspection.test.ts \
  ./octoapp/components/settings-plugins.test.tsx \
  ./octoapp/utils/command-receipt.test.ts \
  ./octoapp/utils/command-dispatch.test.ts \
  ./octoapp/utils/workflow-runs.test.ts \
  ./octoapp/components/native-workflow-panel.test.tsx \
  ./octoapp/pages/insight/utils/asset-send.test.ts \
  ./octoapp/pages/insight/m15-t4-insight-workflow-queue.test.ts \
  ./octoapp/pages/make/utils/retryable-fetch.test.ts \
  ./octoapp/pages/make/utils/artifact-file-api.test.ts \
  ./octoapp/pages/make/utils/artifact-refresh.test.ts \
  ./octoapp/utils/server-errors.test.ts
# 93 pass / 0 fail / 249 expect
```

最终一次 `runSearch` 失效调整后，重新运行：

```bash
cd packages/app
OCTO_M15_UI_TEST=1 bunx --bun bun@1.3.13 test --conditions=browser \
  --preload ./happydom.ts --preload ./solid.preload.ts \
  ./octoapp/components/settings-plugins.test.tsx
# 7 pass / 0 fail
```

```bash
cd packages/opencode
bunx --bun bun@1.3.13 test \
  test/server/httpapi-cors.test.ts \
  test/runtime/m15-t2-context.test.ts \
  test/runtime/session-run-queue.test.ts \
  test/runtime/workflow-trace-window.test.ts
# 13 pass / 0 fail
```

```bash
cd packages/app
bunx --bun bun@1.3.13 test ./octoapp/context/global-sync/event-reducer.test.ts
# 19 pass / 0 fail
```

### 3.3 真实 DSH 集成测试

```bash
cd packages/opencode
bunx --bun bun@1.3.13 test test/runtime/m15-t3-workflow.integration.test.ts
# 3 pass / 0 fail
```

```bash
cd packages/opencode
bunx --bun bun@1.3.13 test test/runtime/m13-native-teams.integration.test.ts
# 4 pass / 0 fail
```

```bash
cd packages/opencode
bunx --bun bun@1.3.13 test test/runtime/m13-goal-lifecycle.integration.test.ts \
  -t "a context part stays out"
# 1 pass / 5 filtered out
# 另分别运行 "paused goal stays disarmed" 与 "editing a paused goal"：
# 1 pass / 5 filtered out，各 1 pass
```

```bash
cd packages/opencode
bunx --bun bun@1.3.13 test test/runtime/process.test.ts
# 在上述 OCTO_NODE_BIN 下 7 pass / 0 fail；默认 Node 24.3.0 时 DSH 进程用例按环境跳过
```

真实 DSH 集成测试只替代模型 provider；DSH 进程、事件、工作流、Goal 和 Teams 路径使用真实运行时。`m15-t3` 的 3 个通过用例覆盖前台、后台和并行工作流；`m13-native-teams` 覆盖真实子 Agent 的共享任务操作；Goal 用例覆盖冷会话 disarmed、resume 单轮、上下文不进入 Goal 目标正文。

## 4. F1–F8 判定

| 项 | 自动化 / 组件证据 | 真实 DSH / 打包证据 | 完整验收判定 |
| --- | --- | --- | --- |
| F1 | CORS 双栈预检 6 用例通过，两套允许头一致 | 打包版已登录 `oc://renderer` 预检、脱敏网络记录未执行 | **未测（打包）**；自动化通过 |
| F2 | 身份单测 2 通过；插件设置组件 7 通过（含 A→B 与连续确认） | 真实 DSH 插件管理器与真实 profile 安装未执行 | **未测（真实管理器）**；组件通过 |
| F3 | 判定纯函数 12 通过 | DSH Goal 冷会话 disarmed、resume、上下文用例通过；两端页面超时交互未执行；目标被替换的身份核对未实现 | **未测（页面/身份）**；纯函数与 DSH 状态证据通过 |
| F4 | 上下文分类/命令派发/会话串行单测通过（13 项合计） | DSH Goal 上下文不进入目标正文通过；Make 实际上传清单、原轮读取和 Goal 续跑未做端到端 | **未测（实际上传路径）**；单测与部分 DSH 证据通过 |
| F5 | 队列投递单测 10 通过（含 workflow）；入队接线源码回归 2 通过 | Insight 真实页面、模型输入与切换会话未执行 | **未测（真实页面/模型输入）**；投递侧通过 |
| F6 | 工作流投影 10、面板 3、窗口边界 2 通过 | 真实 DSH 工作流 3 用例通过；20,000 事件、更早记录和页面翻页未在真实 DSH 中执行 | **未测（长历史真实路径）**；单测/面板/DSH 尾部通过 |
| F7 | 事件归并 19 通过；真实 DSH Teams 后端 4 通过；实际工具名为 `subagent` | 无页面级复现，未执行录屏/页面证据采集 | **未复现 / 未测（页面）**；无代码变更 |
| F8 | 文件刷新/重试 29、DSH 进程与 TCC 7、错误显示 10 通过 | 打包版 macOS TCC、Windows、性能对照未执行 | **未测（打包/跨平台/性能）**；自动化通过 |

补充：

- F1 的两套允许头已由 `httpapi-cors.test.ts` 的静态列表精确断言；legacy root 与 `InstanceRoutes` 的静态列表都已覆盖。
- F2 的组件测试使用替身 runtime，断言的是传给该替身的操作、来源和调用次数；它不等同于真实 DSH Plugin Manager 的安装。
- F3 的 `CommandStateReader` 已保留 `live`、`phase`、`activation`。`active + disarmed` 不再判成功；`clear` 对显式 `goal: null` 的原有逻辑保持不变。目标被替换的基线 ref 目前没有来源，未新增读前查询。
- F4 的 `turnContext` 通路与会话串行队列均有单测；真实 Make 上传清单端到端未执行。
- F5 的 `workflow` 快照、入队清理、编辑回填和实际投递均有代码或测试证据；真实页面未执行。
- F6 的 `run-end` 单事件节点、迟到 `run-start` 合并、重复终态不回退、尾部窗口和 `beforeSeq` 分页均有测试；长历史真实路径未执行。
- F7 的 `task` 工具名与当前 DSH 预设不匹配；实际默认工具名为 `subagent`。该事实已记录，但没有把它当作页面修复。
- F8 的 `process.ts`、`server-errors.ts` 等改动原本位于工作区；本次纳入候选并执行了测试。未执行打包后 TCC 授权流程和 Windows。

## 5. 29 项回归结论

本轮未执行 V5.1 的 29 项完整人工/页面验收。以下结论不把自动化或后端测试等同于完整验收：

| 编号 | 判定 | 说明 |
| --- | --- | --- |
| P01 | 未测 | 真实 profile 启动、升级、回退未执行；F2 只覆盖检查失效 |
| P02 | 未测 | 取消、拒绝、受保护项、缺 pnpm、不兼容版本未执行 |
| P03 | 未测 | 全新 profile 无索引到首次调用未执行 |
| P04 | 未测 | Git/tarball/本地目录预检未执行；A→B 竞态由组件测试覆盖 |
| P05 | 未测 | 两页插件工具/命令真实 E2E 未执行 |
| P06 | 未测 | 对话 `plugin_market` 到预填的真实页面 E2E 未执行 |
| W01 | 未测 | 真实 DSH 工作流后端通过；页面与子会话跳转未执行 |
| W02 | 未测 | 真实 DSH 前后台工作流通过；页面刷新、重放和 Jobs 关联未执行 |
| W03 | 未测 | F5 队列投递单测通过；两页工作流选择/排队页面未执行 |
| W04 | 未测 | F6 面板与投影单测通过；长历史真实回看未执行 |
| X01 | 未测 | 工作流运行期间修改需重启的插件配置未执行 |
| V01 | 未测 | Make/Insight Goal 工作区与图片输入页面未执行 |
| V02 | 未测 | 模型/推理档对照请求未执行 |
| V03 | 未测 | Plan 详情、自定义反馈和刷新展示未执行 |
| V04 | 未测 | 共享判定纯函数通过；两端真实超时交互与目标引用未验证 |
| V05 | 未测 | 首条/中间/末条继续、Fork 失败和显式回滚未执行 |
| V06 | 未测 | A→B 快速切换与 Teams 元数据迟到未执行 |
| V07 | 未测 | 同文不同附件、编辑、停止、删除、指导未执行；F5 投递单测仅覆盖队列意图 |
| V08 | 未测 | 繁忙折叠新增成员、子任务提问和授权定位未执行 |
| V09 | 未测 | DSH Goal 生命周期/暂停重启恢复/上下文有集成证据；真实页面未执行 |
| V10 | 未测 | 未执行 4806 与候选的性能对照 |
| A01 | 未测 | Plan 修改、刷新、批准、拒绝写入和回看未执行 |
| A02 | 未测 | 两条排队、指导与原轮结束竞争未执行；F5 只覆盖队列投递 |
| A03 | 未测 | 断连、退出运行时、限流后继续未执行 |
| A04 | 未测 | Goal+Teams 四组合、同名成员引用/返回/停止页面未执行；Teams 后端通过不替代页面 |
| A05 | 未测 | A/B 会话权限隔离、目录外写入、过期审批和切回未执行 |
| A06 | 未测 | 工具失败、输出上限、重试、审批、压缩后的时间线未执行 |
| A07 | 未测 | 超过 50,000 字符日志尾部错误、并行作业、重连和单独停止未执行 |
| A08 | 未测 | 正文命令误触发、带图命令、本地文件、Skill/MCP 和目录切换未执行 |

补充结论：

- 桌面专项：**未测**。
- Octo 产品冒烟：**未测**。
- 一次贯穿验收：**未测**。
- 性能对照：**未测**。
- 29 项中当前没有可宣告通过的完整项；已执行的自动化证据见第 3、4 节，不得转写为这些编号的通过。

## 6. 未测、受阻和已知限制

- 未执行真实打包桌面客户端、真实登录态和 `oc://renderer` 网络抓包，因此 F1 的 P0 打包路径没有关闭。
- F2 未在真实 DSH Plugin Manager 上执行检查/安装；组件测试使用替身 runtime。
- F3 的两端真实超时交互未执行；超时后没有建立目标 id/revision 基线，目标被替换的身份核对未实现。当前只在 `activation`、`live`、读取结果或目标字段缺失时返回待确认。
- F4 未做 Make 实际附件上传清单的原轮输送、下一轮和 Goal 续跑端到端验证。
- F5 未在真实 Insight 页面验证工作流选择排队、切换会话、立即指导和页面卸载后的模型输入。
- F6 未在真实 DSH 上验证 20,000 事件、单次跨 5,000 条运行、更早记录加载、刷新/重连/连续翻页。
- F7 未在真实页面复现重复回复或大文本闪烁，也没有录屏或页面事件证据；不得以本次的真实 DSH Teams 后端通过结果代替消息页面验证。
- F8 未执行打包版 macOS TCC 同意/拒绝/重新授权、Windows 关键路径和性能量测。
- 未执行真实企业模型、真实企业插件来源、企业账号权限或 Windows 环境。
- 未执行 `OCTO_M13_UI_TEST=1` 的 `native-agent-panel.test.tsx` 完整 UI 套件：既有测试替身缺少 `reasoningTokensFromTrace`、`formatDuration` 等导出，测试无法加载；该文件在本次候选中未修改，不作为证据。
- 本轮没有修改 DSH 源码，也没有升级 DSH；F7 若定位到 DSH 内部，按 V5.3 边界应另立任务。

## 7. 交付判定与回退

- 候选代码提交：`d3c864b7af783eb99cc1032b45ea3b2bf50268c3`。本记录在其后单独提交。
- 代码、行为测试、V5.3 任务书和 V3 记录已提交；候选还包含前面列出的原有 TCC/错误显示改动。
- **P0 门禁判定：未完全关闭。** F1 的打包路径、F2 的真实管理器、F3 的页面超时和目标引用、F4 的实际上传清单路径均未取得任务书要求的证据；F5/F6/F8 的完整页面、跨平台或性能路径也未执行。
- 回退：撤销候选代码提交 `d3c864b7a`（或按文件选择性撤销）即可移除本次 F1–F8 代码及同时纳入的 TCC/错误显示改动；不会删除用户 profile、插件、会话或工作区文件。V3 记录可单独保留，不回滚历史证据。
- 不宣告完整验收、P0 放行或跨平台通过。
