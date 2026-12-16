# 灰度与回滚手册（DSH 底座）

> 适用于 `exp/harness-base-switch` / `exp/harness-integration`。**本手册尚未演练**，首次灰度前
> 需在预发环境按 §6 走一遍。相关实测基线见 `TEST_MATRIX.md` §11/§12/§14/§15。

## 1. 开关与默认值

| 开关 | 默认 | 作用 |
|---|---|---|
| `OPENCODE_RUNTIME` | **缺省即 `dsh`** | `in-tree` 关闭 DSH 底座，回到旧循环 |
| `OPENCODE_RUNTIME_DSH_BIN` | 打包内置（`runtime-manifest.json`） | DSH 入口；开发环境指向本地 checkout |
| `OPENCODE_RUNTIME_NODE_BIN` | 打包内置 Node 24 | DSH 需要的真实 Node（≥ 24.9） |
| `OPENCODE_RUNTIME_DSH_HOME` | 缺省用户目录 | DSH 事件日志与会话数据所在 |
| `OPENCODE_RUNTIME_PROFILE` | `octo` | DSH profile（插件集合） |
| `OCTO_TASK_AUTO_CONTINUE` | 缺省开启 | 关闭后扫描不再自动继续计划 |

**当前默认是 DSH**：新装与升级用户都会走 DSH 底座；`in-tree` 是显式回退开关。

## 2. 灰度放量步骤

1. **单工作区灰度**：只对选定工作区设置 `OPENCODE_RUNTIME=dsh`，其余保持 `in-tree`。
   （进程级开关；同一进程内所有工作区一致，因此按进程/用户切分，不按目录切分。）
2. **按用户放量**：桌面端按用户注入环境变量启动；服务端按请求方进程注入。
3. **全量**：去掉 `OPENCODE_RUNTIME=in-tree`，使用默认值。
4. 每一步放量后至少观察 §3 的全部指标一个完整工作日，再进入下一步。

## 3. 监控指标与阈值

| 指标 | 本轮实测基线 | 告警线（建议） |
|---|---|---|
| runtime 启动延迟 | 中位 1.6 s（1467–1890 ms） | p95 > 5 s |
| 一轮 prompt（HTTP 口径） | p50 113 ms / p95 165 ms | p95 > 1 s |
| 首 token（stub） | p50 72 ms / p95 104 ms | p95 > 500 ms |
| 会话列表（30 会话 / 2 目录） | p50 43 ms / max 65 ms | p95 > 500 ms |
| 50k turns 恢复 `session/resume` | 1.09 s | > 3 s |
| DSH 子进程 RSS | 恢复场景 582 MB；持续跑 turn 峰值 808 MB | > 1.2 GB |
| soak 失败率 | 43,053 turn / 0 失败 / 287 次重启 | 任意失败即告警 |
| 退出残留 | `childExitsWhenParentCloses=true` | 存在残留 DSH/MCP 子进程 |

同时观察：`runtimeStatus()` 的 `error` 字段、非零退出码的工具结果比例、计划步骤的
`awaiting_confirmation` 数量（应接近 0，堆积说明副作用步骤反复被中断）。

## 4. 回滚

**立即回滚（分钟级）**

```bash
export OPENCODE_RUNTIME=in-tree   # 或在桌面端启动环境里设置
```

重启宿主进程即可。回滚后：

- 新会话与所有读取走旧 in-tree 循环；
- **DSH 会话不再出现在列表中**（列表合并只在 `runtimeEnabled()` 时进行）；
- DSH 事件日志、映射表（`runtime_session_map`）与投影表（`runtime_session_projection`）
  **不会被删除**——没有任何代码在模式切换时清理它们。

**部分回滚**：只把出问题的用户/进程切回 `in-tree`，其余保持 DSH。

**回滚后再次切回 DSH**：映射与投影仍在，DSH 会话会重新出现在列表中，历史从 DSH 事件日志
读取，不会丢失。

## 5. 数据处理（务必遵守）

- **不要**为了"清理"而删除 `runtime_session_map` / `runtime_session_projection`：它们是
  DSH 会话在产品侧的身份证，删掉后历史仍在 DSH 日志里但产品无法再关联。
- **不要**删除 DSH home。50k turns 的会话日志是唯一历史来源。
- 回滚不会把 DSH 会话导入 in-tree：两条后端的数据模型不同，跨后端迁移不在本次范围。
  需要保留的会话，请在回滚前用产品自带的会话导出（`exportRuntimeSession`）留存。
- 计划（plan）在 DSH 侧持有 claim 与 fence；回滚后这些计划不再被扫描继续，属于"冻结"状态，
  切回 DSH 后由扫描按 `Dispatch`/`waitingPlans` 恢复。

## 6. 演练清单

**已在本机完成一次真实演练**（`script/rehearse-rollback.ts`，三个独立进程共享同一数据根，
因为运行开关是进程级的）：

| 阶段 | 模式 | 结果 |
|---|---|---|
| create | DSH | 建会话 + 2 轮对话，映射 1 条 |
| in-tree | 回滚 | 会话**不在列表中**；映射 1 条、投影 1 条**均未被清理** |
| verify | 切回 DSH | 会话**重新出现**，标题保持显式标题 `rollback rehearsal`，历史 4 条（2 问 2 答）完整 |

即 §4/§5 的行为经实测成立：回滚不丢数据、不清理映射，切回即恢复。

复现：

```bash
cd packages/opencode
ROOT=$(mktemp -d)
for phase in create in-tree verify; do
  OCTO_DSH_BIN=<dsh>/lib/bin.js OCTO_NODE_BIN=<node 24> \
    bunx --bun bun@1.3.13 run script/rehearse-rollback.ts --phase $phase --root "$ROOT"
done
```

仍未完成：

- [ ] **预发环境**（含打包后的桌面端）按 §4 再演练一次，并观察回滚期间是否有残留
      DSH/MCP 子进程（`pgrep -f dsh/lib/bin.js`）。
- [ ] 确认监控面板具备 §3 的全部指标与告警。
- [ ] 确认值班同学知道：性能代价（每 turn ~200ms、新目录冷启动 ~1.8s、50k 恢复 RSS 超旧基线
      约 21%）属于已知取舍，不是回归。

## 7. 已知代价（发布时需告知）

- DSH 本地请求比 in-tree 慢数十毫秒（HTTP 口径 p95：prompt 165 ms vs 2 ms、list 26 ms vs 2 ms），
  相对值不满足任务书「p95 不高于 dev 基线 20%」，绝对值每次请求 ≤ 165 ms。
- 新目录第一条消息 ~1.8 s（为该目录启动 DSH 进程）。
- 额外内存：DSH 子进程 ~460 MB（恢复场景）至 ~808 MB（持续跑 turn）。
- 安装包体积：`.app` 1.8 GB（DSH 闭包 1.0 GB + Node 116 MB + Electron 266 MB）。
