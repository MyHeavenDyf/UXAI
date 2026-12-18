# M10 triage：migrate 进来的会话「重启 runtime 后再发一轮」失败

- 日期：2026-12-18（北京时间）　执行：m10-mig（子 agent）
- 分支：`exp/harness-base-switch`　HEAD：`b91651632ef91cb12faeffbdf6d241fcd2f4a506`（**未 commit、未切分支**）
- 来源：M10-J-2 §4 的新发现（`docs/goal/deepseek-harness-migration/m10/M10-J-2.md:98-109`）
- 环境：macOS 26.5 arm64；DSH `.tmp/dsh`（0.2.2-rc.5）；Node `.tmp/node24`；bun 固定二进制
  `/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe`
- 环境变量：`OCTO_DSH_BIN="$PWD/../../.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" OCTO_NODE_BIN="$PWD/../../.tmp/node24" OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1`
- 隔离：临时 `dshHome` / workspace / stub provider / 临时数据库（`os.tmpdir()`），**未读写真实用户数据库、会话、附件、配置**。

## 0. 结论（先说结果）

- **缺陷成立，且根因在本分支代码**（`packages/octo-runtime/index.js` 的 `migrateSession`）。
- J-2 的「不能排除是合成数据集所致」**已排除**：用**产品迁移器 `migrateSessionToDsh` + 本仓 in-tree 数据库夹具**（非 `control.migrate` 直喂合成行）复现出同一错误。
- **已修复**（只改 `packages/octo-runtime/index.js`，新增 1 个测试文件），红→绿证据见 §4；相邻 4 个套件 + `bun typecheck` 全绿。
- **不需要 DSH 升级（0.3）**，不需要自建绕过。

---

## 1. 复现装置与结果（含对照）

新增测试：`packages/opencode/test/runtime/migrate-restart.integration.test.ts`（真实 DSH 子进程 + 真实产品迁移器 + 本地 stub provider，无 mock）。

装置（每个会话连续 3 次「`stopRuntime` → `getRuntime` → `submit` → `wait`」）：

| 用例 | 数据源 | 迁移路径 | 修复前结果 | 修复后结果 |
| --- | --- | --- | --- | --- |
| ① 最小合成 in-tree 会话（1 user + 1 assistant） | 脚本写入 in-tree `session/message/part` 行 | `migrateSessionToDsh(control, SessionID)` | `[ok, corrupt, corrupt]` | `[ok, ok, ok]` |
| ② 「接近真实」in-tree 会话（2 turn + tool part + reasoning part + file part） | 同上 | 同上 | `[ok, corrupt, corrupt]` | `[ok, ok, ok]` |
| 对照：产品创建的会话 | `createRuntimeSession` | — | `[ok, ok, ok]` | `[ok, ok, ok]` |

错误文本（用例 ①，修复前）：

```
session "ses_mig_restart_mxsvmm60": stored log is corrupt:
SessionFormatError: system/message requires a protected first surface head
(raw log: …/dsh-home/sessions/…/ses_mig_restart_mxsvmm60/session.v4.jsonl.zstd)
```

同口径长历史复核（既有 J-2 脚本，未改口径）：
`run script/measure-long-history.ts --only restart-check --turns 10000 --samples 3`（退出码 0）

- 修复前（J-2 §4）：`migrated: [ok, corrupt, corrupt]`
- 修复后（本轮实测）：`{"product":["ok","ok","ok"],"migrated":["ok","ok","ok"]}`，`events: 60004`（修复前 60003，差 1 = 新增的 system head 事件）

**数据源说明（重要）**：② 是「接近真实」的构造（工具调用 / reasoning / 附件 part），**不是真实脱敏会话**——
in-tree 导出里不存在 `role: "system"` 的消息行（`history-export.ts` 只导出 `message/part`，迁移器也只处理 `user`/`assistant`），
且纪律禁止读取真实用户会话，**真实脱敏会话未获得**（见 §8）。因此「含 system 消息的真实会话」这一子项**未覆盖**，
但 DSH 侧约束只关心「首个 surface 事件是不是 `system/message`」，与历史里有没有 system 文本无关（§2）。

---

## 2. DSH 侧校验规则（file:line，均在 `.tmp/dsh/node_modules/@deepseek-ai/`）

1. **规则本体**：`dsh-session-format-v3-to-v4/src/relationships.ts:124-146`（`foldSurface`）
   - `:126-128`　`system/message` 出现时，若 `surface.length > 0 && protectedHead === undefined` → 抛
     `SessionFormatError('system/message requires a protected first surface head')`
   - `:129-132`　只有「**首个** surface 事件是 `surfaceOp: 'append'` 的 `system/message`」才会设置 `protectedHead`
   - `:141-144`　替换首个节点时必须由 `system/message` 精确替换该节点
   - 打包副本：`dsh-session-persistence-jsonl/lib/worker.cjs:12359-12379`（同规则）、`:11455`（v2→v3 恢复路径的同款守卫）
2. **校验在「读」时发生，不在「写」时发生**：
   - 读路径：`dsh-session-persistence-jsonl/src/format.ts:467`（`restore.finish()`）→ v4 恢复
     `worker.cjs:12676-12746`（`restoreReleasedV4Artifact` → `assertReleasedV4Relationships` → `assertV4LifecycleRelationships`）
     → `src/index.ts:789` / `:855` 包成 `stored log is corrupt: …`。
   - 活体追加路径：`SurfaceManager.validateNext` / `planSurfaceEvent`（`worker.cjs:3490-3531, 3582-3591`）
     **不检查** protected head（只检查 `assertSystemHeadRewrite` 的替换形态）。
   - ⇒ **这正好解释 `[ok, 坏, 坏]`**：迁移日志里没有 `system/message` → 第 1 次重启读日志**通过**；
     该轮 DSH 自己追加了 system prompt（`dsh-agent-loop/src/agent.ts:466`）→ 追加时**不校验**；
     第 2 次重启再读日志 → 已有 surface + 出现 `system/message` 且无 protected head → **拒绝**。
3. **写入 `system/message` 的字段约束**：
   - 必须落在打开的 turn/step 内且 `turn`/`step` 与 `step/start` 一致（`relationships.ts:8, 269`；`STEP_EVENT_TYPES`）
   - `turn`/`step` 必须为正整数、`message.id` 非空字符串、`message.content` 必须是数组
     （`dsh-session-format-v3-to-v4/src/system-message.ts:10-45`）
   - `message.role === 'system'` 且 `message.source.kind === 'system-prompt'`（`dsh-session/src/index.ts:365-372`）
   - **空 content 合法**：`dsh-llm/src/message.ts:279-285`（`createSystemMessage('')` → `content: []`），
     且 DSH 自己就是「首个 prompt 即使为空也占住 surface node 0」（`dsh-agent-loop/src/runtime-context.ts:70-80` 注释与 `systemNodes()`）。

---

## 3. 根因判断（证据）

**根因：本分支迁移器写入的 12 类事件里，首个 surface 事件是 `user/message`（或 `assistant/message`），从来不是 `system/message`。**

- 修复前 `packages/octo-runtime/index.js` 的 `migrateSession` 顺序为：
  `permission/preset`、`sandbox/mode`、`approval/policy`，然后每 turn：`turn/start` → `step/start` → `user/message`* →
  `assistant/message` → `tool/call` → `tool/result` → `step/end` → `turn/end`。
  其中 surface 类型集合（`index.js:215`）包含 `system/message`，但**迁移器从不写它**。
- 因此迁移日志的 `protectedHead` 永远为 `undefined`；只要 DSH 之后追加**任何**一条 `system/message`，
  该日志在下一次读取（= runtime 重启后的 resume / prompt）就不可读。
- 反向证据（排除其它假设）：
  - 「迁移会话缺少某个 head 事件」= 同一件事（缺的就是首个 `system/message`）；
  - 「重启后 DSH 的重放校验与首轮不同」= **不成立**：校验规则在读路径恒定，差异只来自「日志里是否已经出现 `system/message`」；
  - 「合成数据集所致」= **不成立**：产品迁移器 + in-tree 夹具（两种）复现一致（§1）。
- 责任边界：属于**本分支代码**（`packages/octo-runtime/index.js`），不是 DSH 缺陷，也不需要 DSH 升级。

---

## 4. 修复

### 4.1 改动（仅允许范围内的文件）

- `packages/octo-runtime/index.js`（`migrateSession`，新增约 25 行）：
  在**第一个 turn 的 `step/start` 之后、任何 `user/message` 之前**写入一条 `system/message`（`surfaceOp: 'append'`），
  作为日志的 **surface node 0 / protected first surface head**：

  ```js
  if (!systemHeadWritten) {
    systemHeadWritten = true
    push('system/message', {
      turn, step,
      message: { role: 'system', id: `${String(session.id)}_system_head`, source: { kind: 'system-prompt' }, content: [] },
    })
  }
  ```

  语义：迁移历史里没有 system prompt，**空 prompt** 如实记录「这段历史没有 system prompt」；
  下一轮由 DSH 自己的 `SystemPromptProjection` 决定替换 node 0 或在其后追加（两条路径都被 DSH 校验允许）。
  没有任何 surface 事件的会话（空会话）不写 turn，也就不写 head——此时 DSH 的首轮会正常占住 node 0。

- 新增测试：`packages/opencode/test/runtime/migrate-restart.integration.test.ts`（3 个用例 + 结构断言：
  迁移日志的**首个 surface 事件必须是 `system/message`**）。
- **未修改**：`migrate-session.ts`、`migrate-batch.ts`、`src/runtime/**` 其它文件、`packages/app`、`packages/desktop`、其它 `packages/octo-*`。

### 4.2 红 → 绿证据

命令（`packages/opencode` 下，固定二进制）：

```
OCTO_DSH_BIN="$PWD/../../.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" OCTO_NODE_BIN="$PWD/../../.tmp/node24" \
OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 \
/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe test \
  test/runtime/migrate-restart.integration.test.ts --timeout 300000
```

- **红（修复前）**：`1 pass / 2 fail`
  - ① `["ok", "…system/message requires a protected first surface head", 同上]`
  - ② 同上；对照 `[ok, ok, ok]` 通过
- **绿（修复后）**：`3 pass / 0 fail / 10 expect() calls`，**退出码 0**
- 断言**未降低、未删测试**：修复前后同一份测试文件、同一组断言（修复后只**增加**了 3 条结构断言）。

### 4.3 相邻套件与类型检查（全部退出码 0）

| 命令 | 结果 | 退出码 |
| --- | --- | --- |
| `test test/runtime/migration.integration.test.ts --timeout 300000` | 4 pass / 0 fail | 0 |
| `test test/runtime/migrate-cli.integration.test.ts --timeout 300000` | 3 pass / 0 fail | 0 |
| `test test/runtime/m3-recovery.integration.test.ts --timeout 300000` | 1 pass / 0 fail | 0 |
| `test test/runtime/repro-recovery.test.ts --timeout 300000` | 13 pass / 0 fail | 0 |
| `bun run typecheck`（`packages/opencode`） | `tsgo --noEmit` 无错误 | 0 |
| `run script/measure-long-history.ts --only restart-check --turns 10000 --samples 3` | `migrated: [ok, ok, ok]` | 0 |

---

## 5. 对 M10-0-7 / AT-16 的影响

- **M10-0-7（历史迁移）**：其验收装置（`migrate-cli.integration.test.ts`、`migration.integration.test.ts`）只验证
  「迁移 → 映射 / 投影 / 日志 → 回滚」，**没有验证「重启后发一轮」**，因此漏掉本缺陷。
  本轮新增的 `migrate-restart.integration.test.ts` 补上该缺口，建议**纳入 M10-0-7 / AT-16 的必跑项**。
- **已迁移会话的可用性**：用**旧代码**迁移出来的会话，在「迁移后第一次发轮」之后日志即变为不可读，
  **修复不会自动治愈它们**。最小缓解：对这些会话执行 `--rollback <sessionID>` 再重新迁移
  （`rollbackSession` 只删 DSH 侧日志 / 投影缓存 / 映射 / 读模型行，in-tree 源行从不改动，回滚安全）；
  注意 `migrateSessions` 会**跳过**已标记 `migrated` 的会话，所以必须先回滚。
  是否提供一键「回滚 + 重迁」由 lead 决定（见 §7）。
- **投影 / 读模型无影响**：`read-model.ts:87` 与 `buildMessageViews` 只统计 / 渲染 `user|assistant|tool`，
  新增的 `system/message` 不进消息视图；`migration.integration.test.ts` 的 `messageCount=2`、`views=[user, assistant, tool]` 仍通过。
- **事件计数**：`POST /migrate/session` 返回的 `events` 每个有历史的会话 +1（10k turn：60003 → 60004）；
  现有断言（`> 8`）不受影响。

---

## 6. 遗留风险

1. **旧迁移产物不可自动修复**（§5）：需要回滚 + 重迁；真实用户 home 里已迁移的会话**本轮未触碰、未统计数量**。
2. **空 system head 的语义**：迁移历史的首个 system 节点为空 prompt；下一轮 DSH 会替换 node 0 或追加新节点。
   若某条路由依赖「历史首节点就是完整 system prompt」，语义上与产品会话不同（本轮未发现此类依赖）。
3. **附件仍然丢失**（既有行为，本轮未改）：`toContentBlock` 只处理 `text` / `reasoning`，`file` part 被丢弃；
   用例 ② 的 file part 即被丢弃。这与本缺陷无关，但属于迁移保真度的遗留风险。
4. **真实脱敏会话未复核**（§8）；真实 provider 未参与（stub provider）。
5. **并行负载**：本轮机器上有其他 agent 并行跑测试，未做性能口径结论（仅功能断言）。
6. **未提交**：按纪律未 `git commit` / `push` / 切分支；工作区其它 agent 的改动未回滚、未覆盖。

---

## 7. 决策点（需 lead 拍板）

1. **是否把 `migrate-restart.integration.test.ts` 纳入 M10-0-7 / AT-16 的必跑清单**（建议：是；它是唯一覆盖
   「重启后发轮」的装置）。
2. **已迁移会话的处置**：是否需要提供「回滚 + 重迁」的批量入口（当前只能逐个 `--rollback` 再 `--all`）。
   注意 `migrateSessions` 会跳过 `migrated` 会话；若要批量重迁，需要先批量回滚。
3. **是否在 M10-J-2 / RISK_REGISTER 中把该新风险定级并关闭**：本轮已给出根因、修复与回归证据，
   建议状态从「未定性」改为「已定位、已修复（待合入）」，编号由 lead 分配。
4. **是否需要 DSH 升级（0.3）**：**不需要**——规则在 0.2.2 已稳定，迁移器按规则写入即可。

---

## 8. 未执行 / BLOCKED

| 项 | 状态 | 原因 / 最小可行步骤 |
| --- | --- | --- |
| **真实（脱敏）会话复核** | **BLOCKED（纪律禁止读取真实用户数据）** | 最小步骤：用户授权并提供脱敏导出后，用 `migrateSessionToDsh` 迁移 → 连续 3 次「重启 + 发一轮」→ 与本报告 §1 对照 |
| **含 `role: "system"` 消息行的真实会话** | **未执行** | in-tree 导出中不存在 system 角色消息行，迁移器也不处理该角色；如需覆盖，需先确认产品是否真的会落库 system 消息 |
| **真实 provider 下的重启后发轮** | **未执行（无凭据）** | 最小步骤：授权后用真实 baseURL 复跑本测试的 stub 段 |
| **50k turn 长历史重启复核** | **未执行** | 只复跑了 10k（§1）；50k 同路径同端点，预期一致，未实测 |
| **真实用户 home 中已迁移会话的清点 / 修复** | **未执行（越界 + 纪律）** | 需要用户授权；最小步骤：只读列出会话清单 → 逐个 `--rollback` + 重迁 |
| **DSH 0.3 升级评估** | **未执行（判定不需要）** | 规则与修复均基于 0.2.2-rc.5；如后续升级，需重跑本测试确认规则未变 |
