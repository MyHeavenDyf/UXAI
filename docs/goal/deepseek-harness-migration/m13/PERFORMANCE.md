# M13 性能对照（草稿）

## 方法

- 相同机器（macOS 26.6.2 x86_64）、相同 DSH 0.3.0-rc.2、相同 Node 24.23.0、相同 bun 1.3.13。
- 模型使用本地 OpenAI 兼容 stub，记录请求数；纯 UI 耗时与模型网络耗时分开。
- 对照组：M12.3 基线 `62b8f57dd`；候选：本工作区改动。
- 测试临时目录必须在仓库外（`TMPDIR=/tmp/octo-m13-tmp`），否则 Node 会把测试生成的 `.js` 当作 ESM，污染结果。

## 已采集 / 待采集

| 指标 | 候选 | M12.3 基线 | 结论 |
|---|---|---|---|
| 普通会话模型请求数 | 2（一次 turn + 一次 M12 标题 provider；`M13_NORMAL_PROMPT_REQUESTS=2`） | 需补 | M13 未新增请求；标题请求属于 M12 基线 |
| `/goal` 查询模型请求数 | 0（真实 DSH 用例） | 0 | 无新增 |
| Goal 每轮模型请求数 | 1（真实 DSH 自动续轮用例） | 不适用 | 原生驱动行为 |
| 全局工具注册数 | 49（含 4 个 team 工具；`M13_TOOL_SURFACE`） | 需补 | 全局注册包含 team；native 会话 Team 关闭时 per-agent 会隐藏 team 与旧 plan 工具（M13 binds 用例已断言） |
| 全局工具 JSON 字节 | 1177（`runtime.control.tools()` 摘要，不含完整描述） | 需补 | 不能当作工具描述 token；完整描述需从 per-agent 工具定义采集 |
| native 每 Agent 工具数 | 34-48（含 3 个 goal 工具；team 关闭时无 team 工具；无 `octo_plan_*`；MCP 注册时序不同） | 需补 | `M13_TOOL_COMPARE`；native 34 样本缺 MCP，最终 run 16 native 48 注册了 pixso MCP；不能把 34/48 vs 54 全归因于引擎 |
| legacy 每 Agent 工具数 | 54（含 9 个 `octo_plan_*`；无 goal 工具；含 pixso MCP） | 需补 | 同上；引擎专属差异是 plan 工具 vs goal 工具 |
| 30 次短历史读取 P50/P95 | 单独 44.3/55.7ms；全量内 27.5/29.5ms；`--parallel=4` 113.3/127.0ms；10.0/341.6ms；122.5/230.9ms；`--parallel=2` 156.5/214.5ms；4.2/659.8ms；3.2/192.8ms；run 26 4.6/208.7ms；run 27 4.3/206.9ms；run 28 5.0/637.0ms；run 29 15.4/291.0ms；run 30 4.0/208.6ms；run 31 159.1/299.9ms；run 33 172.1/294.7ms（后端，非 UI 切换） | 需补 | 仅作 API 读路径代理；多次采样 P95 29.5-659.8ms 抖动明显，受并发负载/单点异常影响，不是会话切换 P95 |
| 会话切换 P95 | 未采集 | 未采集 | 未完成 |
| 主线程长任务 | 未采集 | 未采集 | 未完成 |
| 活跃监听数 | 组件测试验证：GoalBar dispose 时 abort；CollabPanel 折叠/切换时 abort；代码审查每会话一个 SSE | 基线无这些监听 | 实机计数未采 |
| 内存趋势 | 未采集 | 未采集 | 未完成 |
| 工具描述 Token | 未采集 | 未采集 | 未完成 |

## 当前结论

- 普通会话没有新增模型请求路径：实测普通 prompt 2 次（turn + M12 标题 provider）；`/goal` 查询 0 次；Goal 每轮 1 次。M13 未新增普通会话的模型请求。
- 真实 DSH 每 Agent 工具面：native 34（3 个 goal 工具，无 `octo_plan_*`，team 关闭无 team 工具）vs legacy 54（9 个 plan 工具，含 pixso MCP）；native 样本的 MCP 注册时序不干净，引擎专属差异按 goal vs plan 工具看。全局工具 49（含 4 个 team 工具）。
- 30 次短历史读取（后端 `getRuntimeSessionMessages`）：单独 P50 44.3ms / P95 55.7ms；全量内 P95 29.5-341.6ms，抖动明显；这是 API 读路径代理，不是 UI 会话切换 P95；最终样本 P50 3.2ms / P95 192.8ms；run 26 P50 4.6ms / P95 208.7ms；run 27 P50 4.3ms / P95 206.9ms；run 28 P50 5.0ms / P95 637.0ms；run 29 P50 15.4ms / P95 291.0ms；run 30 P50 4.0ms / P95 208.6ms；run 31 P50 159.1ms / P95 299.9ms；run 33 P50 172.1ms / P95 294.7ms；此前样本 P95 峰值 659.8ms，P95 单点异常需在受控环境复测。
- 新增 UI 监听：目标栏为每个 runtime 会话维护一个 SSE，dispose 时 abort（组件测试）；协作面板折叠时不保持任务/作业/交付件订阅，仅在会话打开或状态变化时做一次轻量探测（team tasks、agent instances，必要时当前会话 jobs 与 diff）；展开时按根+子会话订阅并在折叠/切换时 abort。没有新增固定轮询；SSE 仍是持久连接，实机监听数未采。
- 未完成 M12.3 vs 候选的 30 次会话切换 P95、主线程长任务、内存趋势和完整工具描述 Token 采集；不能宣称性能门槛通过。
