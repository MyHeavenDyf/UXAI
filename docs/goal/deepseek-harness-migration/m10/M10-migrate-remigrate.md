# M10 / R-137：为已迁移但重启后不可用的会话提供「重迁」入口

- 日期：2026-12-18（北京时间）　执行：子 agent `m10-remig`
- 分支：`exp/harness-base-switch`　基线 HEAD：`6b8abcc5d`（**未 commit、未 push、未切分支**）
- 来源缺陷：`docs/goal/deepseek-harness-migration/m10/M10-migrate-restart.md`（旧迁移器不写 protected head `system/message`）
- 环境：macOS 26.5 arm64；DSH `.tmp/dsh`；Node `.tmp/node24`；固定 bun 二进制
  `/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe`
- 环境变量：`OCTO_DSH_BIN="$PWD/../../.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" OCTO_NODE_BIN="$PWD/../../.tmp/node24" OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1`
- 隔离：临时 `dshHome` / workspace / stub provider / 临时数据库（`os.tmpdir()`），**未读写真实用户数据库、会话、附件、配置**。

## 0. 结论

- 复核成立：`migrated` 标记 + `migrateSessions` 的跳过语义，使**旧代码迁移的会话无法通过既有入口修复**；
  `--rollback` 本身安全（只删 DSH 侧产物、源行从不写），但**不是无损的**：迁移之后在 DSH 里跑过的轮次只存在于 DSH 日志里，回滚即删除。
- 已实现 `--remigrate`（CLI 最小改动 + `migrate-batch.ts` 新增 `remigrateSession` / `inspectMigratedSession` / `backupSessionArtifacts` / `classifyMigratedLog`）。
- 安全性：**先备份、再回滚、再重迁**；迁移后读回日志验证 protected head；失败（含验证失败）→ **完整回滚到「未迁移」干净态**，绝不留下半迁移。
- 幂等：健康会话（首个 surface 事件是 `system/message`）**只读跳过、零副作用**。
- 红 → 绿证据见 §3；相邻 3 套件 + `bun typecheck` 全绿（退出码 0）。

---

## 1. 复核结论（行号已核验）

| 关注点 | 结论 |
| --- | --- |
| `migrated` 标记 | 只由 `src/runtime/migrate-session.ts:31-38` 的 `RuntimeSessionMap.upsert({ migrated: true })` 写入；`rollbackSession` 删映射行后该标记随之消失。标记**只表达「这条 DSH 会话是迁移产物」**，不记录「由哪一版迁移器写入」，因此**无法区分新旧迁移器**，这正是缺陷不能自愈的结构性原因。 |
| 批量跳过 | `src/runtime/migrate-batch.ts:29-33`：`existing?.migrated` → `skipped`。⇒ 已迁移会话**永远不会被再次导入**，只能先回滚。 |
| `--rollback` 语义 | `migrate-batch.ts:77-96`：删 `dshHome/sessions/*/<id>` 目录、`storages/session_projcache/sessions/<id>.json`、`runtime_session_map` 行、`runtime_session_projection` 行；**源 `session`/`message`/`part` 行从不写**。 |
| 回滚是否安全 | **对源数据安全**（只删 DSH 侧派生物）；**对迁移后新增的 DSH 轮次不安全**——这些消息只存在于 DSH 日志，回滚即删除，产品侧无法找回。本轮据此给 `--remigrate` 加了「备份 + 无 `--force` 拒绝」两道闸。 |
| 回滚是否幂等 | CLI 层幂等：映射不存在 → `nothing to roll back`（`migrate-cli.integration.test.ts` 已覆盖二次回滚）；库层 `rollbackSession` 对不存在的会话是 no-op（`removed: false`）。 |
| 回滚后重迁是否可行 | 可行且已被既有测试证明（`migration.integration.test.ts`「rollback … and re-migration works」）。本轮再次实测：重迁后日志首个 surface 事件为 `system/message`，连续 3 次「重启 + 发一轮」全部 `ok`。 |
| CLI 边界 | `runRollback` **拒绝**回滚非迁移产生的会话（`migrated=false`，避免误删运行时原生历史）。库层 `rollbackSession` **不做**该判断，因此新的 `remigrateSession` 自己在入口处校验 `mapping.migrated`。 |
| **新发现的边界（本轮实测）** | **回滚时若同一 `dshHome` 上还有存活的 DSH 进程，DSH 会把被删的会话日志重新落盘**（本轮测试中观察到：产品 runtime 存活时回滚后的日志文件重新出现）。⇒ 必须「应用关闭后运行」（与 M10-0-7 §6.1 的既有约束一致），且 `--remigrate` 的迁移子进程**先启动、后回滚**：子进程起不来时**一个会话都不会被回滚**。 |

---

## 2. CLI 设计

```
bun run script/migrate-sessions.ts --remigrate --session <id> [--session <id> ...] [--force]
bun run script/migrate-sessions.ts --remigrate --all --yes [--force]
```

（`package.json` 已有 `migrate:sessions` 脚本，**未新增脚本名**。）

**参数与退出码**

| 情况 | 行为 | 退出码 |
| --- | --- | --- |
| `--remigrate` 缺 `--session` 且缺 `--all` | 打印清单 + 提示，零副作用 | 2 |
| `--remigrate --all` 缺 `--yes` | 打印清单 + 拒绝，零副作用 | 2 |
| `--remigrate` 与 `--rollback` 同用 | 拒绝 | 2 |
| 目标不是 `migrated`（`legacy`/`runtime`/`empty`） | 逐条 `skipped (…)` 说明原因 | 0 |
| 健康会话（首个 surface 事件是 `system/message`） | `already healthy`，**只读、零副作用** | 0 |
| 可读但日志里有 in-tree 历史没有的消息，且无 `--force` | 明确报错、**整批拒绝、不回滚任何会话** | 1 |
| DSH 子进程起不来（阶段 1 或阶段 3） | `nothing was rolled back`，全部保持原状 | 2 |
| 某个会话重迁失败 | 该会话**完整回滚**（无日志/无映射/无投影），其余继续 | 1 |
| 全部成功 | 打印备份目录 + 复查提示 | 0 |

**三阶段**

1. **只读检查**（独立子进程，检查完即销毁）：分页读整条日志 → `classifyMigratedLog` 判定
   `protectedHead`（首个 surface 事件是否为 `system/message`）与 `unknownMessageIDs`
   （`user/message` / `assistant/message` 里 in-tree 历史没有的 id）。
   读不出来（`stored log is corrupt: …`）= 受损，需要重迁。
2. **决策**：健康 → 跳过；可读且含未知消息 → 无 `--force` 则整批拒绝；其余进入重迁。
3. **备份 → 回滚 → 重迁**（新起一个子进程，**先起进程再回滚**）：`<dsh-home>/octo-remigrate-backups/<ISO 时间>/<sessionID>/session/…`
   保存旧日志与 projcache；随后 `rollbackSession` → `migrateSessionToDsh` → `refreshSessionProjection` →
   **读回新日志验证 protected head**；任何一步失败 → 再次 `rollbackSession` 清理 → 抛出。

**安全边界**

- 源行（`session`/`message`/`part`）**从不写入**。
- 旧 DSH 日志**先备份再删**；`--force` 只影响「是否允许丢弃仅存在于旧日志的消息」，备份始终保留。
- 失败不留半迁移：要么完整重迁成功，要么回到干净的「未迁移」态（可直接 `--session <id>` 再次迁移）。
- 迁移后**结构性验证**（读回日志确认 protected head）；「重启 runtime 后发一轮」的端到端验证在测试里完成（§3），
  生产 CLI 只打印可复查提示（不启动应用、不发轮次）。

**幂等**

- 重跑 `--remigrate`：健康会话被只读跳过，日志字节、备份目录数量、源行全部不变（测试断言）。
- 对同一受损会话重复执行：第一次修复，之后全部 `already healthy`。

---

## 3. 红 → 绿证据

命令（`packages/opencode` 下，固定二进制）：

```
OCTO_DSH_BIN="$PWD/../../.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
OCTO_NODE_BIN="$PWD/../../.tmp/node24" OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 \
/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe \
  test test/runtime/migrate-remigrate.integration.test.ts --timeout 300000
```

**红**（实现 `git stash` 掉、测试文件为最终版）：**1 pass / 5 fail，退出码 1**

```
(fail) … > re-migrates the affected session, keeps its data and the result survives restarts
       expect(received).toBe(expected)  Expected: 0  Received: 1      # CLI: unknown option: --remigrate
(fail) … > re-running --remigrate changes nothing (idempotent)        Expected: 0  Received: 1
(fail) … > refuses --all without --yes …                             Expected: 2  Received: 1
(fail) … > a DSH child that cannot start leaves every session untouched   Expected: 2  Received: 1
(fail) … > a failed re-migration leaves the session fully rolled back …
       TypeError: remigrateSession is not a function
 1 pass / 5 fail / 13 expect() calls
```

（唯一通过的是「缺陷复现」用例：旧迁移日志首个 surface 事件是 `user/message`，第 1 轮 `ok`、
第 2、3 轮 `system/message requires a protected first surface head` —— 缺陷在产品迁移器 + 真实 DSH 上成立。）

**绿**（实现恢复，含最后一次「迁移后读回验证」的改动后重跑）：**6 pass / 0 fail / 51 expect() calls，退出码 0**

```
(pass) the session the pre-fix migrator imported really is broken after the first turn [11928.06ms]
(pass) re-migrates the affected session, keeps its data and the result survives restarts [14368.61ms]
(pass) re-running --remigrate changes nothing (idempotent) [5151.11ms]
(pass) refuses --all without --yes and refuses a session whose log holds messages the source lacks [8101.11ms]
(pass) a DSH child that cannot start leaves every session untouched [659.14ms]
(pass) a failed re-migration leaves the session fully rolled back, never half migrated [2512.91ms]
 6 pass / 0 fail / 51 expect() calls
```

**测试装置（无 mock）**：「旧迁移器」= 把 `packages/octo-runtime` 复制到临时目录并**删掉 protected head 代码块**的副本
（`OPENCODE_RUNTIME_PLUGIN_ROOT` 指向它），由**产品 CLI** 迁移出与生产同形的坏日志；再用**当前迁移器**执行 `--remigrate`；
最后用**产品 runtime + 本地 stub provider** 连续 3 次「`stopRuntime` → `getRuntime` → `submit` → `wait`」验证全部 `ok`。

**相邻套件与类型检查（全部退出码 0）**

| 命令 | 结果 | 退出码 |
| --- | --- | --- |
| `test test/runtime/migrate-cli.integration.test.ts --timeout 300000` | 3 pass / 0 fail | 0 |
| `test test/runtime/migration.integration.test.ts --timeout 300000` | 4 pass / 0 fail | 0 |
| `test test/runtime/migrate-restart.integration.test.ts --timeout 300000` | 3 pass / 0 fail（**未改动该文件**，其 `previousEnv` 快照/还原保持原样） | 0 |
| `bun run typecheck`（`packages/opencode`） | `tsgo --noEmit` 无错误 | 0 |

手工冒烟（临时 fixture，非用户数据）：

```
$ bun run script/migrate-sessions.ts --remigrate --session ses_r137_a …
ses_r137_a: needs re-migration (first surface event is not system/message)
[1/1] re-migrating ses_r137_a
ses_r137_a: re-migrated (events=10 turns=1) backup=…/octo-remigrate-backups/2026-12-18T11-44-06-890Z/ses_r137_a
done: re-migrated=1 skipped=0 failed=0        # 退出码 0
$ （再次执行）
ses_r137_a: already healthy (first surface event is system/message); nothing to re-migrate
done: re-migrated=0 skipped=1 failed=0        # 退出码 0
```

---

## 4. 改动清单

| 文件 | 类型 | 说明 |
| --- | --- | --- |
| `packages/opencode/script/migrate-sessions.ts` | 修改 | 新增 `--remigrate` / `--force`、三阶段重迁流程、帮助文本（「旧会话不会自愈」+ 判据 + 备份说明）、`--list` 追加已迁移提示 |
| `packages/opencode/src/runtime/migrate-batch.ts` | 修改 | 新增 `classifyMigratedLog` / `readSessionEvents` / `inspectMigratedSession` / `backupSessionArtifacts` / `remigrateSession`（含失败清理与迁移后验证）；既有 `migrateSessions` / `rollbackSession` **未改语义** |
| `packages/opencode/test/runtime/migrate-remigrate.integration.test.ts` | 新增 | 6 用例（缺陷复现 / 重迁 + 3 次重启发轮 / 幂等 / `--all` 无 `--yes` + 数据保护拒绝 + `--force` / 子进程起不来保持原状 / 失败后完整回滚） |

**未修改**：`src/runtime/migrate-session.ts`、`packages/opencode/package.json`、其它 `src/runtime/**`、`src/server/routes/global.ts`、
`packages/octo-runtime/index.js`、`packages/app/**`；未 commit / push / 切分支；未回滚或覆盖其他 agent 的未提交改动。

---

## 5. 受影响会话的判据与运维步骤

**判据（二选一）**

1. 重启应用后在该会话发一轮：报
   `stored log is corrupt: SessionFormatError: system/message requires a protected first surface head` ⇒ 受影响。
   （注意：**第一次**发轮通常还能成功，坏在**下一次读**——所以必须至少发两轮。）
2. 读 DSH 日志：`<dsh-home>/sessions/<workspace-slug>/<sessionID>/session.v4.jsonl.zstd` 的**首个 surface 事件**
   （`system/message` / `developer/message` / `user/message` / `assistant/message` / `tool/result`）不是 `system/message` ⇒ 受影响
   （即使当前仍可读，也会在下一轮之后损坏）。

**运维步骤**

1. **关闭应用**（同一 `dshHome` 上不得有其它 DSH 写者）。
2. `bun run script/migrate-sessions.ts --list` 确认已迁移会话。
3. 单个：`bun run script/migrate-sessions.ts --remigrate --session <id> --dsh-home <path> --dsh-bin <path>`；
   批量：`… --remigrate --all --yes`。
4. 若某会话被拒绝（日志里有 in-tree 没有的消息 = 迁移后在 DSH 里跑过的轮次），先确认备份可接受，再加 `--force`。
5. 复查：重启应用，在该会话发一轮（**至少两轮**），不得再出现 `stored log is corrupt`。
6. 旧日志保留在 `<dsh-home>/octo-remigrate-backups/<timestamp>/<sessionID>/`，确认无误后可人工清理。

---

## 6. 遗留风险

1. **`--force` 是有损的**：仅存在于旧 DSH 日志的消息（迁移后跑过的轮次）不会进入新日志，只保留在备份里；
   本轮**没有**实现「把迁移后轮次合并回新日志」。
2. **并发写者**：与运行中的应用共用 `dshHome` 时，DSH 可能把被回滚的日志重新落盘（本轮实测到）。
   CLI 仍**不检测**运行中的应用（沿用 M10-0-7 风险 1），靠「应用关闭后运行」的操作约束。
3. **损坏日志无法盘点内容**：日志不可读时 `unknownMessageIDs` 为空，CLI 会直接重迁（备份仍在），
   无法在重迁前告知「这段历史里有几轮只在 DSH 中」。
4. **大日志成本**：检查与迁移后验证各读一遍整条日志（分页，500/页，上限 5000 页）；10k+ turn 的会话会明显变慢。
5. **备份增长**：每次重迁都会在 `dshHome` 下留一份旧日志；未实现自动清理/保留策略。
6. **附件仍丢失**（既有行为，本轮未改）：`toContentBlock` 只处理 `text`/`reasoning`。
7. **测试对 `octo-runtime/index.js` 的代码形状敏感**：「旧迁移器」夹具用正则删掉 protected head 块；
   若并行 agent 改动该块的结构，夹具断言会失败（属预期提醒，不是产品回归）。

---

## 7. 新决策点（需 lead 拍板）

1. 是否把 `migrate-remigrate.integration.test.ts` 纳入 M10-0-7 / AT-16 必跑清单（建议：是）。
2. `--force` 的有损语义是否可接受，或是否要求「先把迁移后轮次导出/合并再重迁」。
3. 备份目录的保留策略（永久保留 / N 天 / 人工清理）与是否允许放在 `dshHome` 内。
4. 是否给 CLI 加「检测到运行中的应用则拒绝执行」的互斥检查（当前仅文档约束）。
5. 是否需要设置页/产品内入口（当前只有 CLI）。

---

## 8. 未执行 / BLOCKED

| 项 | 状态 | 原因 / 最小可行步骤 |
| --- | --- | --- |
| 真实用户 home 中已迁移会话的清点与修复 | **BLOCKED（纪律禁止读写真实用户数据）** | 需用户授权；最小步骤：只读列出会话 → 关闭应用 → `--remigrate --all --yes` → 逐个发两轮复查 |
| 真实脱敏会话 / 真实 provider 下的重迁验证 | **未执行** | 需授权与凭据；测试用 in-tree 夹具 + stub provider |
| 50k turn 长历史重迁耗时与内存 | **未执行** | 仅功能验证；最小步骤：`script/measure-long-history.ts` 口径下加 remigrate 段 |
| 应用侧（`packages/app`）入口 | **未执行（越界）** | 其他 agent 正在并行改 `packages/app/**` |
| `git commit` / `push` | **未执行（纪律）** | 工作区有其他 agent 未提交改动 |
| `package.json` 新增 `migrate:remigrate` 脚本名 | **未执行（判定不需要）** | `--remigrate` 复用既有 `migrate:sessions` 脚本 |
