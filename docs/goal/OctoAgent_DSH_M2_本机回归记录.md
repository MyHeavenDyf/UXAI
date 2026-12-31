# OctoAgent DSH · M2 本机回归记录

2026-12-30 至 2026-12-31 · `exp/harness-base-switch` · `61b20108d` 加工作区改动

范围沿用 [M0/M1 本机基线](OctoAgent_DSH_M0_M1_本机基线与复跑记录.md)，仅当前 Mac x64。依据 [V1.1 第 5 节](OctoAgent_DSH_底座切换测试与修复方案_V1.1.md#h07) 记录首轮修复。全量 M2 验收仍开放。使用脚本化本机模型，实际运行 DSH、宿主服务、工具和 Chrome。

远端同名分支新增了 `c24c102c9`，涉及运行时和模型桥。本轮沿用 M0 冻结版本，未合入或验证该提交。

## 第二轮本机结果

[第二轮脱敏证据](deepseek-harness-migration/m02-local-followup.json) 包含保留宿主的逐次计时、模型请求摘要、任务负责人和失败对照。运行时 13 个测试文件 131 项通过，前端 5 个文件 39 项通过。本轮共 170 项通过，覆盖与首轮重叠，不能叠加为累计数。前端、E2E、opencode 类型检查通过。H01 双工作区基线、H03 允许与拒绝及停止均复跑通过。H02 追加核对原会话和新会话的持久化消息，两个方向均未串入对方答复。下表只统计第二轮保留宿主的 H07 复验，每次使用全新的两个工作区。

| 操作 | A 断流后恢复，毫秒 | B 崩溃后恢复，毫秒 |
|---|---|---|
| 关闭旧标签页，新标签页重开 | 4494、3592、3552 | 2179、2219、2154 |
| 原页刷新 | 4108、3170、3473 | 1806、1837、2021 |

计时从第二次授权写入完成且发送按钮恢复后开始，到重开后唯一答复出现为止。6 次运行、12 个工作区全部通过，保留 55 秒原断言。B 在首次写入与工具回执之间终止测试专用 DSH，宿主进程始终保留。相同调用标识重投和新标识拒绝后都只写入 1 次，明确允许再做后文件与计数各 2 行。未覆盖回合结束前立即强制刷新。

### H07 超时定位

1. 采样显示工具全局注册时，每个预设在短时间内反复请求 MCP 作用域和权限，宿主累计加载项目实例约 1.9 万次。现在同一预设串行刷新，刷新中的变化合并到下一次，保留末次状态并限制请求等待时间。100 次变更对照从 101 次查询降到 2 次。真实 DSH 的动态权限、工具注册、委派隔离通过。单独合并请求仍有超时。
2. 隔离宿主的 JS 调用栈多次落在 Arborist 的 audit-report、依赖元数据解析与版本匹配。原测试为每个工作区创建空 HOME，漏掉了桌面端使用的 `OPENCODE_PLUGIN_SDK_DIR`，启动时会在宿主内安装插件 SDK。带诊断的运行也曾在第二次写入落盘后收不到答复。
3. 夹具现在复用桌面捆绑的 `@opencode-ai/plugin` 1.14.41，启动前检查清单、包版本和入口，发送前检查实际安装标记。保留 npm 的审计设置和宿主目录归属检查。这些结果适用于使用该 SDK 的本机环境。没有捆绑 SDK 或用户自行管理依赖的目录仍可能进入在线安装路径，未验证其高负载表现。

### 其余 P0

| 场景 | 本轮结果与边界 |
|---|---|
| H02 | 同一标签页看到首项目流式前缀后切到另一项目，两个仓库有同名输入和写入文件。新项目在页面批准，旧项目经原会话 API 迟到批准或拒绝。两个分支的审批、文件内容及答复按项目隔离。 |
| H04 | 去掉预热消息后复现 409 `SESSION_NOT_LIVE`。仅对已映射且尚未创建 Agent 的原生根会话暂存开关，Agent 创建时在首次工具解析前应用。普通冷会话写入仍拒绝。Make 和 Insight 还复现了缺少目录导致的 404，现请求随 SDK 携带工作区。两页各派发两个子任务，B 先于 A 完成，两个负责人不同，最终汇总各一条。首次选择在 DSH 进程内暂存，设置成功到首次发消息之间若 DSH 退出，选择可能丢失。 |
| H05 | 真实 DSH 子任务一方落盘，另一方命令退出 17 并返回 H05_FAILED。父任务等待时经宿主停止，确认停止后再观察 2.2 秒，计数未增加。保留一份成功文件，失败任务未误报完成。只验证了本次停止观察窗口。 |
| H08 | 复现显式 null 被当成空对象、无参工具实际执行一次。修复后，截断的 HTTP JSON、缺必填字段、类型错误、null、数组和省略参数均返回 400，工具账本为空。合法空对象执行一次。此处覆盖工具桥入口，模型流中参数截断与重试上限仍待验证。 |

H04 初版测试给父任务的每次进度通知都返回相同文字，导致页面上出现三条相同内容。修订后的本地模型区分派发、进度和最终汇总，测试同时核对真实任务板和最终答复。该结果不能证明任意重复模型内容都会被去重。

## 首轮本机回归汇总

按文件取最后一次结果，运行时 47 个文件 259 项通过、1 项跳过，前端 17 个文件 130 项通过。共 389 项通过，分多批执行。M9-37 客户端断开端到端用例因 Bun 1.3.13 未检测到连接关闭事件而跳过。前端、E2E 和 opencode 类型检查均通过。

H01 双工作区基线与 H03 三个审批分支通过。H07 已复现并修复未授权二次写入，首轮页面恢复曾有失败，第二轮复验已通过。JSON 的 `browser` 保存通过的运行，`attempts` 单列诊断记录。失败记录保留各自退出码，不纳入通过统计。

## 问题与修复

- **R-101**。外部记账后、回执持久化前终止 DSH。恢复时 DSH 写入结果未知标记。模型不再请求时原始账本保持 1 次，主动换 ID 重试时变为 2 次。问题出在第二次调用仍能进入工具。现在工具桥在执行前按会话增量读取 DSH 历史，匹配同轮同步骤的调用与结果。遇到 `TOOL_OUTCOME_UNKNOWN`，同 ID 拦截，换 ID 且工具和参数匹配时要求单次人工确认。无人值守拒绝，拒绝和断开都不清除未决状态。已完成的计划步骤另由 TaskPlan 的认领与证据机制保护。
- **R-119**。原工具上下文的 `callID` 为空，钩子只收到合成名称。现在把 DSH 调用 ID 传给宿主、工具上下文和前后钩子。真实外部计数服务收到了原始 ID。该 ID 只标识一次调用，模型换 ID 时仍需检查先前结果。
- **审批送达**。浏览器向旧会话接口提交决定时返回 404。DSH 审批存在 AppRuntime，改走能查到该请求的 `/permission/{requestID}/reply`。恢复审批不继承自动放行，隐藏永久允许选项，展示中英文风险提示。原生 Bash 在工作区内可能不触发 DSH 主动审批，现对直接会话额外检查宿主命令规则。子任务使用自身预设。中断重放检查覆盖两种路径。
- **边界**。保护依赖当前 DSH 会话的历史与工具执行钩子。参数按结构匹配，Bash 忽略描述。改写命令、跨工具、跨会话、绕过钩子的操作以及缺少业务幂等键的外部系统均没有通用去重保证。审批仅说明人同意再次执行，无法据此推断上次操作的结果。插件安装走了原生审批回归，尚未完成安装提交点崩溃验证。

## H07 证据

[本机脱敏记录](deepseek-harness-migration/m02-local-evidence.json) 保留修复前后账本、真实调用 ID、浏览器模型请求和按测试文件归并的结果。原始失败路径见 [M0/M1](deepseek-harness-migration/m01-local-evidence.json)。

| 变体 | 故障与核对 |
|---|---|
| A | 首次工具结果已进入模型请求，发送正文前缀后断流。恢复后前缀与答复各出现一次，读回一行 |
| B | 在临时脚本已写文件与计数、尚未返回时终止其 DSH 祖先进程。重开后可见未知结果。无法确认时暂停，拒绝后计数保持 1，随后独立读回 |
| C | 真实模型请求再次使用同一 ID。工具结果返回拦截，HTTP 账本与文件仍各 1 次 |
| D | 模型实际提交新 ID 的相同操作。无人值守返回 `OCTO_REPLAY_BLOCKED`，交互路径由用户拒绝。两条路径均只写 1 次 |
| E | 读回首次结果后，独立发送第二次请求。中断路径另点允许一次，宿主重启后计数和文件均为 2 |

运行时 C/D 使用不同的崩溃会话及每次重置的 HTTP 账本，负向对照直接提交两次且验证单次断言会失败。浏览器 A/E 与 B/C/D/E 各自串行执行，计数用独立文件。B 的“不可查”通过先不读回、拒绝重试验证，未模拟外部查询接口宕机。尚未逐组独立复跑所有页面变体或验证附件去重。

## H03 首次审批与恢复

首次提交时，服务端已有审批，Make 页面未能稳定显示。用例 `octo-767303a2-7ea4-498d-a934-54cd62b8b663` 在刷新前失败。现在 Make 同时订阅权限表中新出现的会话键。复验要求首次弹窗可见、刷新后仍待处理且文件为空，再操作界面。停止通过宿主 abort 接口触发，未点击停止按钮。

| 分支 | 操作 | 本机结果 |
|---|---|---|
| allow | A 点击允许一次 | 文件和写入计数均为 1，重开不增加 |
| deny | B 点击拒绝 | 文件为空，写入 0 次 |
| stop-while-pending | B 再次发起写入，等待审批时停止 | 弹窗消失，待处理列表清空，迟到批准返回 404，重开仍为 0 次 |

## 关联回归与排障

- **H06**。本地 HTTP 200 的 SSE 分别为空、发送正文后结束、发送正文与 `[DONE]` 但缺少结束原因。真实 AI SDK 在这些情况下连续发出 error 与 finish。原先三个用例均得到两个终止块，修复后只保留首个错误。没有任何终止事件时按错误结尾。保留正常结束对照、前缀和迟到工具调用断言，见 [H06 测试](../../packages/opencode/test/runtime/h06-terminal.test.ts)。
- **Teams**。对所有 Bash 请求强制要求宿主映射会误拦独立子任务，A24 和 A14 已复现。限定新增命令检查范围后，子任务停止和重叠目录回归通过。已补齐旧控制面夹具缺失的可选 `systemPrompt` 注入接口，读写共 46 项通过。
- **测试环境**。首次插件命令安装卡在 Corepack 下载 pnpm。改用同版本 12.31.0 的本机缓存，与打包 Node 放在临时目录并由 `OCTO_NODE_BIN` 指向该目录的 node 链接，真实安装和命令回执通过。并发 bunx 改写缓存曾导致 ENOEXEC，独立复跑通过。
- **异常留档**。四个工作区同时运行时出现前缀未到达及提交确认超时，另一次授权后两次写入均已落盘但页面仍停在 Running tool。断流夹具现在给首帧 250 ms 的发送时间，再主动断开。各测试套件按顺序运行，未验证高负载下的稳定性。
- **H07 页面恢复**。本机运行 `octo-519a268a-9044-457b-8388-07a868f6ed7e` 授权后停在 Running tool。`octo-7508cd76-cc50-4586-9580-111ec1353438` 已看到第二次答复，刷新后只显示侧栏。两次都未观察到第 3 次写入。等待发送按钮恢复后再刷新，`octo-91b032da-6274-41dd-8477-610ab5236a26` 再次失败。Trace 显示多个会话请求未返回，55 秒内未看到第二次答复。B 留存计数为 2。关闭旧标签页后用新标签页打开相同 URL，`octo-e2da2135-49ab-430b-bf77-17bae928a6f2` 在同一断言超时，文件与计数仍为 2。后续诊断与复验见第二轮结果。
- **宿主重启对照**。运行 `octo-507f7864-3d5a-4943-894d-e97f7c614a49` 在两组明确再做、收到答复后关闭标签页，分别终止测试宿主并在原端口、原数据目录重新启动。两个工作区均能重开原会话，第二次答复各出现一次，写入计数和文件各 2 行。该结果证明此次数据已持久化。保留原宿主时的重开在首轮未稳定通过，执行中和回执前终止宿主的 H18 用例也尚未验收。

## 复跑

本轮复跑使用本地桌面资源。若未生成插件 SDK，可在 `packages/desktop` 运行 `bun ./scripts/prepare-plugin-sdk.ts`。浏览器脚本主动校验 SDK 版本和安装标记。

从仓库根目录逐段运行，浏览器套件每次内部启动两个隔离工作区。请串行运行各套件，避免并发安装改写 Bun 可执行文件。每次运行的目录由命令输出，含基线、JUnit、两份工作区结果与失败时的 Trace。

```sh
# 关闭旧标签页，在新标签页重开
(cd packages/app && bun run test:octo:h07)
# 第二次答复出现后重启测试宿主再重开
(cd packages/app && OCTO_H07_RESTART=1 bun run test:octo:h07)
# 保留宿主，原页刷新
(cd packages/app && OCTO_H07_RELOAD=1 bun run test:octo:h07)
(cd packages/app && bun run test:octo:h02)
(cd packages/app && bun run test:octo:h03)
(cd packages/app && bun run test:octo:h04)
(cd packages/app && bun run test:octo:m1)
(
  cd packages/opencode || exit 1
  export OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 OCTO_MODEL_MATRIX_TEST=1
  export OPENCODE_PLUGIN_SDK_DIR="$PWD/../desktop/resources/plugin-sdk"
  export OCTO_NODE_BIN="$PWD/../desktop/runtime/node/bin/node"
  export OCTO_DSH_BIN="$PWD/../desktop/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
  bunx --bun bun@1.3.13 test test/runtime/{tool-bridge,m10-a7-loopback,h07-policy-refresh,m9-preset-rules,m8-b05-bridges}.test.ts --timeout 300000
  bunx --bun bun@1.3.13 test test/runtime/{m10-a2-a5-dynamic-scope.integration,m10-c5-permission-alias,h07-recovery,m10-tool-side-effect,m10-a6-approval}.test.ts --timeout 300000
  bunx --bun bun@1.3.13 test test/runtime/{m13-native-teams.integration,m10-c4-s2-write-bridge,m10-c4-s1-read-bridge}.test.ts --timeout 300000
)
(
  cd packages/app || exit 1
  export OCTO_M13_UI_TEST=1
  for file in ./octoapp/components/native-{agent-panel,session-engine,collab-panel}.test.tsx ./octoapp/{utils/runtime-composition,pages/make/m15-t10-teams}.test.ts; do
    bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts "$file" || exit 1
  done
)
(cd packages/app && bun typecheck e2e/octo/tsconfig.json && bun typecheck)
(cd packages/opencode && bun typecheck)
```

## M2 余项

以下为现有测试可提供的部分证据和缺项，不能直接把单元或集成测试数量换算成 V1.1 场景通过率。

| 场景 | 仍需验证 |
|---|---|
| H04、H05 | 首次开关与发送间的进程中断，更多失败时点和停止后长时间观察 |
| H06、H08、H09 | 页面断流三个时点、模型流参数截断与重试边界、限额鉴权和取消分支 |
| H10–H13 | Goal 恢复后的实际推进、附件跨轮、压缩后 Fork 各位置、插件来源与 profile 竞态 |
| H18–H21 | 宿主和 DSH 各中断点、独立同文提交、审批切会话与重启、空间不足和部分写入 |
| U02、U06、U08 | Insight 入队和插话、子任务文件预览与刷新、停止后重发和旧会话重开 |
