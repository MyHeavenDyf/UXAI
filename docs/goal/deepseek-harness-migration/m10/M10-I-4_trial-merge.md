# M10-I-4 试合并报告（`origin/dev` → `exp/harness-base-switch`）

> **M11-A-1 重跑（第一百五十二批，2026-12-19）**：当前 HEAD `efc75b205` vs `origin/dev` `876429e37` → **36 文件 / 133 块**，`src/runtime` 仍 0 冲突；详见 `m11/M11-A-1_trial-merge.md`。本报告保留为旧基线（30 文件 / 100 块）。

- 日期：2026-12-19（第一百一十六批）　执行者：子代理 `trial-merge`（lead 复核）
- 授权：用户 2026-12-19 裁决 **`M10-I-4=授权试合并`**（**仅试合并**：不解决冲突、不提交、不推送、不碰 `dev`）
- 环境：临时 worktree `/tmp/m10-trial-merge`（detached HEAD，**已 `git merge --abort`，工作区 0 条改动，保留供复核**）
- 原始数据：`/tmp/m10-conflict-files.txt`、`/tmp/m10-conflict-counts.tsv`、`/tmp/m10-merge-output.txt`

## 1. 三个 SHA

| 项 | 值 |
| --- | --- |
| 本分支 HEAD | `99251c230`（比任务书预期的 `3ef62193e` 多 1 个提交＝裁决落账，**仅 2 个 docs 文件**，`packages/**` 无改动） |
| `origin/dev` | `bd3b92db2` |
| merge-base | `aab55d6d8`（与 M10-I-2 记录一致） |

## 2. 冲突总量（实测）

- **冲突文件 30 个**（24 个 UU 两侧修改 + 6 个 AA 两侧新增）；**冲突块 97 个**；无 delete/delete、无二进制冲突
- 与本会话「hunk 区间相交」估算对照：估算 63 文件 / 332 区间 → **真实 30 / 97（约 29%）**
- **`packages/opencode/src/runtime` 实测 0 冲突**（与估算一致）⇒ **升级改造与 dev 集成互不干扰，可并行**

| 目录 | 文件数 | 冲突块 |
| --- | --- | --- |
| `packages/app/…` | 13 | 58 |
| `packages/opencode/src/server/…` | 10 | 22 |
| `packages/sdk/…` | 1 | 8 |
| `packages/desktop/…` | 1 | 2 |
| `packages/opencode/src/runtime/…` | **0** | **0** |
| 其它（`bun.lock`、`config.ts`、`schedule.ts`、`worker.ts`、`httpapi-bridge.test.ts`） | 5 | 7 |

**Top 10**：`utils/perf-log.ts`(9)｜`sdk/js/src/v2/gen/types.gen.ts`(8)｜`components/schedule-create-dialog.tsx`(8)｜`pages/make/index.tsx`(7)｜`context/global-sdk.tsx`(7)｜`httpapi/handlers/global.ts`(5)｜`hooks/use-schedule-sessions.ts`(5)｜`components/schedule-sidebar-section.test.tsx`(5)｜`httpapi/handlers/session.ts`(4)｜`context/sync.tsx`(4)

## 3. 与 M10-I-2 记录的 6 条交叉冲突对照

| 条目 | 本次是否成为真实冲突 | 结论 |
| --- | --- | --- |
| **X-1** dev 删 `question.ask({id})` | **否（自动合并）** | **旧结论需更正**：合并结果仍保留 `id?: QuestionID`（`question/index.ts:128-129,165`），`runtime/question.ts:99` 仍可编译——「取 dev 会编译失败」在当前基线**不成立** |
| **X-2** `model-status.tsx` 依赖 `globalSDK.connected` | **是**（`global-sdk.tsx` 7 块 + 2 个测试文件） | dev 新增 `connected` signal 与本分支 M10-D-9 的 `createEventStreamAlerts/Resume` 争用同区域；`model-status.tsx` 本身为 dev 独有新增（干净加入） |
| **X-3** `perf-log.ts` 不导出 `perfLogEnabled` | **是**（`perf-log.ts` 9 块 AA + `long-task.ts` 2 块 AA） | ours `export function perfLogEnabled()`（override `=1/=0/DEV`）vs theirs `function disabled()`（仅 `=== "0"` 关闭）——**R-88-B 取舍点** |
| **X-4** `permission.reply` 返回 `void → boolean` | **否（自动合并）** | dev 的 `Effect<boolean>` 已进入合并结果；本分支忽略返回值类型兼容，**404 语义复核项仍成立** |
| **X-5** `instance/schedule.ts` 的 `model: null` 语义相反 | **是**（`instance/schedule.ts` h1 + `types.gen.ts` h7） | ours `null` 清除 vs theirs `null → undefined`（保留原值）——**R-88-A 取舍点** |
| **X-6 / R-88-E** `ForkInput.title` 在 runtime 分支被静默丢弃 | **是（文本冲突）+ 合并后仍残留语义冲突** | `session/session.ts` 自动合入 `ForkInput.title?` 与 `forked_from` 列，而 `runtime/session-view.ts` 的 `forkRuntimeSession` 不接受该参数 ⇒ **即使解决文本冲突，runtime 路径仍静默丢弃 `title`**——**必须人决策** |

## 4. **新出现的冲突面（10 项，账本此前未记录）**

| 编号 | 内容 | 风险 |
| --- | --- | --- |
| **N-1** | **全局 SSE 回放/订阅时序重构**（`server/routes/global.ts` 3 + `httpapi/handlers/global.ts` 5 = 8 块）：dev 引入 `GLOBAL_REPLAY_SCOPE`、`MemoryConfigReload`、「先建立实时订阅再确定回放边界」与 `Last-Event-ID`；本分支为 `EventBuffer.Frame` + `eventResponse()` + 心跳合并 | **高**（两套时序语义正面冲突，非取值可解） |
| **N-2** | **CORS 允许头集合**（`httpapi/server.ts` h1、`instance/index.ts` h1）：本分支 R-131/R-142 的多头条 vs dev 的 6 项 + `x-octo-trace-id` | **高（安全相关，不可单侧覆盖）** |
| **N-3** | 服务端会话分页（`make/index.tsx` h3、`schedule-sidebar-section.test.tsx` h1/h3/h5、`sync.tsx` h1/h2） | 中（dev 引入 cursor 分页 + load-more 连续翻页回归） |
| **N-4** | 定时任务弹窗新功能（文件附件、时间校验、嵌套模型 ID 解析、成功 toast、`24:00` 非法时间断言） | 中（与本分支 `model:null` 清除语义同区域） |
| **N-5** | 本分支 M10-D-5/D-9 新增机制与 dev 同区域改动冲突（`perf-log.ts` 生命周期、`make/index.tsx` `childRestoreToasts`、`sync.tsx` `createReconnectResync`、`global-sdk.tsx` alerts/resume） | 中（此前未记账） |
| **N-6** | `schedule/schedule.ts` 语义对撞（ours `scheduleFieldsSent` + 「不得重验已触发 once 任务」vs theirs `scheduleTouched`） | 中 |
| **N-7** | 测试去抖窗口：本分支 `Bun.sleep(400)`（200ms 去抖）vs dev `Bun.sleep(50)` | 中（取值错误直接产生假绿/假红） |
| **N-8** | `bun.lock` 1 块 | 低（应 `bun install` 重新生成，不手工合并） |
| **N-9** | `test/server/httpapi-bridge.test.ts` 1 块（本分支 `boardCovers` 断言） | 低 |
| **N-10** | `make/index.tsx` h2：dev 新增「模型桥：Make 页选择器 → Runner 下行分发的内存桥」 | 中（与本分支 runtime 模型选择路径潜在语义重叠） |

## 5. 生成物处置

- `packages/sdk/js/src/v2/gen/types.gen.ts` **8 块**（Top 2）→ **不要手工合并**；冲突解决后按 AGENTS.md 跑 `./packages/sdk/js/script/build.ts` 重新生成（`sdk.gen.ts` 虽自动合并成功，也应一并重生成）
- `bun.lock` → `bun install` 重新生成

## 6. 结论与后续

1. 真实冲突 **30 文件 / 97 块**，远低于区间估算；**`src/runtime` 零冲突**（升级与集成可并行）；
2. M10-I-2 的 6 条中 **4 条成为真实冲突**（X-2/X-3/X-5/X-6），**2 条自动合并**（X-1 风险不成立——**旧结论需更正**；X-4 已合入 boolean）；
3. **X-6/R-88-E 存在合并后仍残留的语义冲突**（`title` 被 runtime 静默丢弃），**必须人决策**；
4. **新增 10 个冲突面**，其中 **N-1（全局 SSE 时序重构）** 与 **N-2（CORS 头集合，安全相关）** 风险最高，**建议优先纳入裁决**；
5. 本次**只做试合并**：未解决冲突、未提交、未推送、未触碰 `dev` 与主工作区。

## 7. 待用户裁决（新增）

- **D-TM-1**：N-1 全局 SSE 回放/订阅时序——以哪一侧为准？（本分支 `EventBuffer.Frame` 心跳合并 vs dev 的 `GLOBAL_REPLAY_SCOPE` + 先订阅后定边界）
- **D-TM-2**：N-2 CORS 允许头集合——是否合并两侧头集合（**安全相关**，需评审）
- **D-TM-3**：X-6/R-88-E `ForkInput.title`——runtime 路径是否补 `title` 支持（合并后仍静默丢弃）
- **D-TM-4**：R-88-A（`model: null` 语义）——试合并已确认为真实冲突；**R-88-B（perf 遥测默认值）由既有 `D-I4-1` 覆盖**

> 编号说明：本节原用 `D-I4-1…4`，与既有 dev 集成决策 `D-I4-1…4`（`m10/M10-I-4_M10-I-5.md`）撞号，
> 已于第一百二十七批改名为 `D-TM-1…4`。


---

## 8. **基线已过期（第一百二十九批，2026-12-19 04:49Z）**

推送本分支后 `git fetch origin dev` 发现 **`origin/dev` 已前进 8 个提交**：

```
bd3b92db2 → 876429e37   （8 条）
  876429e37 Merge pull request #1299 from MyHeavenDyf/docs/make-log-upload-plan-v1.1
  fac27f77a fix(octoagent): 修复连接级 Ledger 的两个生命周期边界
  4fe1ad999 fix(octoagent): 连接级在途账本跨 Scheduler 生命周期 + 请求创建异常边界
  6e00a83b7 fix(octoagent): 最后一轮合入修复（生命周期/在途/隔离/统计/测试/同步 dev）
  054993a4a merge: 同步 origin/dev 并解决 schedule-content.test.tsx 冲突
```

⇒ **本报告 §1–§7 的全部数字（30 文件 / 97 块、6 条交叉冲突对照、10 个新冲突面）都是对旧基线
`bd3b92db2` 测得的，现已过期**；其中 `schedule-content.test.tsx` 已在 dev 侧被解决。
按 M10-I-1 的纪律（**每次 fetch 后重算**），**必须对 `876429e37` 重跑试合并**才能作为集成依据。
本轮已重新发起试合并（见 README 批次索引）。


---

## 9. **重跑结果（新基线 `origin/dev = 876429e37`，第一百三十一批）**

| 项 | 值 |
| --- | --- |
| 本分支 HEAD | `af2083df2`（比上轮 `99251c230` 前进 **24** 个提交，含桌面端安全修复与 0.3 升级代码） |
| `origin/dev` | `876429e37`（比上轮 `bd3b92db2` 前进 **8** 个提交） |
| merge-base | `aab55d6d8`（**未变**） |
| 结果 | **冲突文件 30 个（24 UU + 6 AA）/ 冲突块 100 个**（上轮 30 / 97） |
| worktree | `/tmp/m10-trial-merge-2`（已 `merge --abort`，工作区 0 改动，保留供复核） |

### 9.1 与上一轮的差异

- **冲突文件集合完全相同（0 消失 / 0 新增）**——dev 的 8 个新提交**没有引入任何新冲突面，也没有消掉任何一个**；
- **`packages/opencode/src/runtime` 仍为 0 冲突** ⇒ 「升级改造与 dev 集成互不干扰、可并行」**继续成立**；
- 块数变化 6 处：`context/sync.tsx` 4→**7**、`context/global-sdk.tsx` 7→**8**、`context/global-sync.tsx` 2→**3**、
  `utils/long-task.ts` 2→**3**、`desktop/src/main/ipc.ts` 2→**3**（**本分支**新增 `ipc-file-guard` 接线）、
  `utils/perf-log.ts` 9→**5**（dev 重写 +653 行，AA 冲突覆盖整文件，单块更大）；
- 分布：app 13/**60**、server 10/22、sdk 1/8、desktop 1/**3**、runtime **0**、其它 5/7。

### 9.2 X-1…X-6 / N-1…N-10 复核结论

**全部仍成立，无一条消失**；其中：

| 条目 | 变化 |
| --- | --- |
| **X-3 / R-88-B** | **显著升级**：dev 重写 `perf-log.ts`（+653 行），**API 形状已分叉**——theirs 导出 `perfLogStats()` / `perfConnectionKey()` / `disposePerfLogger()` + `createPerfLogger(client, { directory, identity })`（**选项对象**）；ours 导出 `perfLogEnabled()` + `createPerfLogger(client, directory?)`（**位置参数**）。**dev 同时新增 `perf-log.test.ts`(666 行) + `perf-log.sdk.test.ts`(333 行) 钉住新 API** ⇒ 取 ours 会打断约 **1000 行** dev 测试；取 theirs 会打断 ours 的 `long-task.ts`（`:8` import `perfLogEnabled`）与 `perf-log.m10.test.ts`。**R-88-B 的取舍成本需重新裁决** |
| **X-2** | **加剧**：`global-sdk.tsx` 7→8 块，`get connected()` 落在冲突区内 |
| **N-3** | **加剧**：`sync.tsx` 4→7 块；dev 新增「分页槽位被定时执行会话占满 → 一次 load-more 连续翻页」回归测试（整体落在冲突块内） |
| **N-9** | **降级为平凡可解**：仍 1 块，但冲突内容**仅是 ours 的 3 行注释 vs theirs 空**；`boardCovers` 断言本体在冲突块之外、两侧一致 ⇒ **可从待裁决清单移除** |
| X-1 / X-4 / X-5 / X-6 / N-1 / N-2 / N-4 / N-5 / N-6 / N-7 / N-8 / N-10 | 结论不变（N-1 仍 8 块最高风险；N-2 仍安全相关；X-6 合并后仍残留语义冲突） |

### 9.3 生成物（不变）

`packages/sdk/js/src/v2/gen/types.gen.ts` **8 块**、`bun.lock` 1 块 → **重新生成，不手工合并**。
新增提示：若 X-3 取 ours 侧，需一并处理 dev 新增的 `perf-log.test.ts` / `perf-log.sdk.test.ts` 失效问题。
