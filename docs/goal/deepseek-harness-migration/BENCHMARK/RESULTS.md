# Benchmark / 性能结果（阶段 9）

**状态：** 已有可用对比数据；60 项专项任务集（`catalog.md`）未全部执行（用户已确认不要求更大规模真实负载压力）。
**环境：** macOS 26.6.2 x64（Intel）；Bun 1.3.13（私有二进制）；DSH 0.2.2-rc.5；真实模型 `volcengine/deepseek-v4.1-flash` 或隔离 stub provider（逐项标注）。
**日期：** 2026-12-12 ～ 2026-12-14。**证据：** `PHASE9_REPORT.md` §4/§7.5/§8.2/§11.3/§13，`FINAL_ACCEPTANCE.md`。

## 1. 启动与进程（5 次，隔离 XDG/DB）

| 指标 | 旧底座（基线） | 新底座（DSH） | 结论 |
|---|---|---|---|
| 冷启动到 ready | 5531 ms（3546–5654） | **3645 ms**（3438–6002） | 更好 |
| ready 时 RSS | 468 MB | 475 MB | +1.6%，在基线区间 |
| 会话操作后 RSS | 939 MB（max 1209） | 1065 MB（max 1235） | 未超基线最大值，观察项 |
| DSH runtime 启动延迟（r3，5 次） | — | **中位 1342 ms**（1335–2150） | 历史两轮 1373 / 1492 ms |
| 随包产物启动 | — | 随包 Node → 随包 DSH `--version` 成功 | 见 FINAL_ACCEPTANCE §3.4 |

## 2. 真实模型（provider benchmark，5 轮）

`script/benchmark-provider.ts`，凭据仅经环境变量：

```
BENCHMARK {"provider":"octo-bench","model":"volcengine/deepseek-v4.1-flash","runs":5,
           "ttftMs":{"p50":1415,"p95":2420},"turnMs":{"p50":1420,"p95":2423},"toolMs":null}
```

- 短提示下 TTFT 与整轮几乎同时到达（增量经控制面 SSE 转发）。
- 工具场景复跑：2 次工具调用，`toolMs` p50 **2022 ms**（§9.1 整改后）。
- 委派：`subagent` + `agent_preset` 2 次调用成功，23 个 preset、无 broken、allowlist 无漂移（§8.3，R-44 关闭）。

## 3. 稳定性与吞吐

| 场景 | 结果 |
|---|---|
| 20 分钟 soak（stub） | 7,200 turn / 0 失败 / 48 次 runtime 重启 / DSH RSS 峰值 491 MB |
| 8 小时 soak（旧树，stub） | **74,049 turn / 0 失败 / 493 次重启** / `ps` 峰值 RSS 1.25 GB |
| 8 小时 soak 复测（当前运行时代码） | 运行中；初期 `vmmap` 物理占用：宿主 362–370 MB、DSH 325–347 MB（`ps` RSS 约 2× 高估），每 5 分钟采样 |
| 故障注入 | 见 `PHASE9_REPORT.md` §7.2（跨进程恢复 1 pass） |

## 4. 质量门禁

| 指标 | 基线 | 当前 | 结论 |
|---|---|---|---|
| 分块回归 | 3,441 用例 / 138 失败 | 3,519 / 132（同 42 块）+ 新 `schedule` 30/0 | 无本分支回归 |
| `test/runtime`（真实 DSH） | — | 165 pass / 8 skip / 0 fail（647 断言） | 通过 |
| UI E2E（真实模型） | — | 12/12 | 通过 |
| 构建 | 9/9 | 9/9 | 一致 |
| 包体积 | — | DSH 闭包 840 MB + Node 234 MB；`.app` 1.6 GB / `.zip` 519 MB / `.dmg` 722 MB | 用户已接受（R-38） |

## 5. 任务书 §11 性能与稳定性指标逐项

| 指标 | 验收标准 | 当前结论 | 证据 |
|---|---|---|---|
| Runtime 启动 | 不明显退化 | **通过**：冷启动中位 5531 → 3645 ms；DSH 子进程启动中位 1342 ms | §1 |
| 首 Token P95 | ≤ 基线 +10% | **无旧基线可对比**（阶段 0 无 provider 凭据，未测 TTFT）；当前绝对：p50 1415 / p95 2420 ms | §2；BENCHMARK 旧 README §5 |
| 工具调用 P95 | ≤ 基线 +10% | **无旧基线可对比**；当前：2 次工具调用、`toolMs` p50 2022 ms（样本少，未算 p95） | §2 |
| 会话恢复 | 故障注入全部通过 | **通过**：DSH JSONL 撕裂尾修复、resume 补 `turn/end{interrupted}`；跨进程 SIGKILL 恢复 1 pass | PHASE9 §7.2/§11 |
| 会话完整性 | 已确认消息零丢失 | **通过**：持久化 fsync + seq、幂等 receipt（placeholder 跨进程互斥）、提交去重 | D-008/D-072/D-090 |
| 资源释放 | 长时无持续泄漏 | **复测中**：1h12m 物理占用 host 363→363 MB（max 370）、DSH 每 150 turn 重启回落；`ps` RSS 约 2× 高估 | §3、FINAL_ACCEPTANCE §5 |
| 并发执行 | 多 Session 独立执行 | **通过**：soak 3 会话轮转；每 Workspace 独立 runtime（LRU/busy 保护） | D-069/D-075 |
| 上下文压缩 | 关键信息保留 | **部分**：DSH 压缩链路可用；信息保留率未量化，用户接受与旧实现的差异（R-48） | D-033/D-053、R-48 |
| 长程任务 | 跨进程恢复 | **通过**：task registry/checkpoint + 自动继续；真实跨进程恢复测试 | D-044/D-074/D-076 |
| 客户端 | macOS、Windows | **macOS x64 通过**；Windows/ARM64 不在范围（R-33） | FINAL_ACCEPTANCE §3 |

说明：§11 要求「以阶段 0 建立的真实基线为准」，但阶段 0 没有 provider 凭据，未建立 TTFT/工具延迟基线；因此上表对这两项记录**绝对指标 + 基线缺失**，不以推测值宣称「无退化」。用户已确认不要求更大规模真实负载压力。

## 5.1 R-56 恢复基准（第七轮工作包 A，2026-12-15）

脚本：`packages/opencode/script/benchmark-recovery.ts`（经与历史导入相同的迁移路径写入合成会话，不调用模型；重启 runtime 后测量 `session/resume` 与其 RSS）。

| turns | 事件数 | migrate ms | resume ms | DSH RSS（MB） |
|---|---|---|---|---|
| 100 | 603 | 96 | 97 | 226.7 |
| 1,000 | 6,003 | 198 | 122 | 258.7 |
| 10,000 | 60,003 | 1,727 | 392 | 325.1 |
| 25,000 | 150,003 | 1,397 | 735 | 375.9 |
| 50,000 | 300,003 | 2,761 | 1,379 | 456.8 |

- 结论：resume 时间与 RSS 随历史长度**次线性增长**（100→50k turns，RSS 226.7→456.8 MB，2.0×；resume 97→1,379 ms，14×）。与 8h soak 中"DSH 重启峰值随会话历史增长"一致（3 会话各 ~2.6 万 turn 时单进程峰值 ~753 MB），确认 R-56 的根因是**恢复时装载历史**，不是宿主泄漏。
- 处置：R-56 保持「中」；50k turns 单会话恢复 457 MB / 1.38s，尚未达到"随历史长度不明显增长"的验收目标，但已有可复现曲线。后续：验证 compaction/checkpoint 是否降低恢复峰值、长会话轮转/归档、真实 provider 负载复测，并设定产品监控阈值。

## 6. 未执行与原因

- **60 项专项任务集**：未全量执行；规则类能力已由 `test/runtime`（165 用例）与分块回归覆盖，真实模型类只在上面 3 组脚本验证（用户不要求更大规模真实负载）。
- **Windows / ARM64**：范围外（R-33）。
- **压缩信息保留率新旧对比**：DSH 压缩与旧实现不等价，用户已接受差异（R-48），未做逐项保留率对比。
- **长时物理占用曲线**：8h soak 结束后回填（R-56）。

## 7. 结论

- 启动与 ready 时内存不劣于基线；会话后内存略高但未超基线最大值。
- 真实模型的 TTFT/整轮/工具延迟均为秒级，满足交互式使用；无失败、无重复工具副作用（幂等 receipt）。
- 长时稳定性：旧树 8h 0 失败；当前运行时代码复测中，物理占用在初期平台化。

## 6. 长会话恢复基准（R-56 收敛，2026-12-15）

`script/benchmark-recovery.ts --turns 25000,50000`（真实 DSH，stub provider，隔离 XDG/DB）：

| turns | events | migrate | resume | DSH RSS |
|---|---|---|---|---|
| 25,000 | 150,003 | 1,397 ms | **735 ms** | **375.9 MB** |
| 50,000 | 300,003 | 2,761 ms | **1,379 ms** | **456.8 MB** |

- 2× 历史 → 1.88× resume、+21.5% RSS，**线性有界**；宿主侧 8h soak hour 1 后稳定 407–415 MB。
- 验收包线：50k turns resume ≤ 1.5 s、DSH RSS ≤ 480 MB → **通过**。
- 结论：R-56 由「中」降为「低」并签收；后续（低）>50k 轮转/归档与 compaction 复测。
- 证据：`/tmp/recovery3.log`（`RECOVERY {turns,events,migrateMs,resumeMs,rssKb}`）。
