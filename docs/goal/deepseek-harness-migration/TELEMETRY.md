# Telemetry：日志与 Trace

**状态：** 已落地（结构化日志 + 控制面状态 + 事件流）；无 OpenTelemetry/指标导出（见 §5）。
**范围：** 产品服务（`packages/opencode`）、DSH 宿主插件（`packages/octo-*`）、桌面端（`packages/desktop`）。

## 1. 结构化日志

| 项 | 说明 |
|---|---|
| 实现 | `@opencode-ai/core/util/log`：`Log.create({ service })`，级别 `DEBUG/INFO/WARN/ERROR` |
| 文件 | `<XDG_DATA_HOME>/opencode/log/<ISO 时间>.log`（dev 为 `dev.log`），启动时截断/新建 |
| 轮转 | 只保留最近 **10** 个日志文件（`Log.init` 的 `cleanup`） |
| 初始化 | 服务入口 `Log.init({ level })`；soak 等长进程用 `level: "ERROR"` 抑制诊断噪声 |
| 插件日志 | 只写 **stderr**（stdout 属 SDK JSON-RPC 传输）：`[octo-runtime]`、`[octo-agent-presets]`、`[octo-model-bridge]`、`[octo-agent-tools]` |

常用检索：`grep '\[octo-runtime\]'`、`grep fetch-debug`、`grep -E 'MEASURE_FAILED|SOAK '`。

## 2. 运行时状态与控制面

- `GET /runtime/status`（产品 API）：`mode`（dsh/in-tree）、`started`、`pid`、`profile`、`dshHome`、五个桥地址（model/tool/mcp/agent/task）、`workspaces`、`sessionCapabilities`（`RUNTIME_CAPABILITY_MATRIX`）、最近错误。
- 响应头 **`x-opencode-runtime: dsh`** 标记由 DSH 提供结果的请求（in-tree 无该头），用于端到端归因。
- 控制面（`octo-runtime` 插件，loopback + bearer）：`GET /sessions`、`GET /events`、`GET /state`、`GET /tools?agentPreset=`、`GET /agents/presets`、`POST /migrate/session` 等；错误以 `{error:{name,message,code}}` 返回，code 可直接分类（`session/busy`、`agent-preset/conflict` 等）。
- SSE `GET /stream`：提交事件与 `message.part.delta` 增量（心跳 15s），供 UI 实时渲染。

## 3. 会话与事件追踪

- 每个会话有稳定的产品 id = DSH session id（`runtime_session_map`），事件带 `seq`，读模型按 `seq` 增量追平；分页游标即事件序号。
- 长程任务：`submit-receipt` 持久化幂等键与 receipt（`receipt pending` 可诊断重复提交）；任务表记录步骤与证据。
- 迁移：`POST /migrate/session` 返回 `{sessionId, events, turns}`，投影刷新记录 `lastSeq`。

## 4. fetch-debug（开发诊断）

`packages/opencode/src/provider/provider.ts` 在 fetch 包装器内记录 LLM 请求生命周期（序号、URL、方法、状态、超时、首帧/分块、结束），用于定位挂起与流中断：

- **脱敏**：headers 经 `sanitizeHeaders`；body 中键名匹配 `key|token|secret|password|auth` 的值写 `<redacted>`；非 JSON body 只记长度/类型。
- **成本**：INFO 级，8 小时 soak 曾产生约 76 GB 临时日志 → soak 脚本已把日志级别设为 `ERROR`（`measure-runtime.ts`），正常运行不受影响。
- 该块有明确移除说明（`provider.ts:44`），可按需整体删除。

## 5. 已知缺口

1. 无 OpenTelemetry / metrics exporter / Prometheus 端点；观测依赖日志与 `/runtime/status`。
2. 无跨进程 trace id（桌面端 ↔ 产品服务 ↔ DSH）；归因靠会话 id、事件 `seq` 与 `x-opencode-runtime` 头。
3. 无持久化的重启/失败计数（soak 的 `restarts`、`START_LATENCY_MS` 只写 stdout）。
4. 日志为纯文本，未做字段级索引；大体量检索需外部工具。

## 6. 发布排查清单

- [ ] `<data>/log` 最新文件无 `ERROR` 级异常（除已登记风险）
- [ ] `GET /runtime/status` 的 `mode` 符合预期（默认 `dsh`）
- [ ] DSH 子进程 stderr 无 preset / permission 注册失败
- [ ] `x-opencode-runtime: dsh` 出现在会话读写响应
- [ ] 迁移/回滚操作在日志中可追溯（`runtime-history-export`、`octo-runtime`）
