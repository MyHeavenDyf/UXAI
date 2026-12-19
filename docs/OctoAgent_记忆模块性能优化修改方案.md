# OctoAgent 记忆模块性能优化修改方案

- 日期：2026-12-19
- 目标分支：`dev`（建议新建 `perf/memory-runtime` 开发分支）
- 优先级：P1
- 适用范围：OctoAgent Desktop，Design / Make 等主 Agent 会话，个人与项目记忆。
- 依据：上一轮 dev 分支静态代码评审。本文为待实施、待实测的开发方案，不代表已经完成优化或证明记忆是所有卡顿的根因。
- 修订：2026-12-19 按当前 dev 代码逐条核实后修订，主要变更：
  - 5.2 索引结论落定（复用现有 `message_session_time_created_id_idx`，不新增迁移）；
  - 4.1 补空快照缓存、外部编辑检测机制与最坏陈旧上限、冷 miss 只影响首个 step 的语义、`dryRun` 路径收益；
  - 8.2 将 `budgetTrim` 字符硬切升级为正确性缺陷；
  - 10.1 修正事件命名，新增 10.1.1 现有默认埋点治理；
  - M03/M04/M07 补 `store.update`/`save`/`listScoped` 全量扫描与取消路径 `ModelStatus.track` 成对性；
  - 8.1 修正"提取无用户可见副作用"的表述；
  - 11.2 统一冷缓存阈值并写死测量点；12.1 新增 S0 出口的 M01 范围裁定。

## 1. 背景与目标

现有记忆模块默认开启个人记忆和项目记忆。Memory Worker 已在 PR #1264 中移出实例冷启动关键路径，PR #1272 已避免仅切换记忆配置时销毁全部实例，但运行期仍存在三个 P1 热点：

1. 主对话每个模型推理步骤同步扫描个人与当前项目全部记忆文件，预算截断发生在读取之后。
2. 后台记忆提取先加载整个会话及所有 Parts，再按游标过滤增量；40 条批次和 100 条首次回填上限未限制数据库读取量。
3. 每个目录各自限制 3 个提取任务，跨目录无全局限流；与正常请求争用本地事件循环、磁盘、SQLite 和模型容量。

历史用户反馈包括首条 hi 卡顿、本地 POST /session 19.1s、SSE 建连 9s、POST /log 7.5s，以及切换会话时 Renderer 主线程占用过高。记忆可能放大前述服务端卡顿，但 Renderer 事件风暴与 GC 仍须独立治理，不应混淆根因。

### 1.1 目标

- 前台记忆注入不扫描磁盘、不等待后台提取或文件锁。
- 提取按数据库游标有界读取，工作量取决于新增消息而非历史总长度。
- 后台提取全局限流、可取消、可恢复，并优先保障主对话。
- 降低文件读写放大，减少长会话内存峰值和 GC。
- 保持个人/项目记忆、手动记忆、删除、编辑、清空、切换开关、跨作用域迁移等既有功能。
- 无需用户重新创建或迁移现有 Markdown 记忆。

### 1.2 非目标

本阶段不强制引入向量数据库，不重做记忆管理 UI，不修改会话身份、项目 ID 或目录路由；不通过默认关闭记忆来掩盖性能问题，不以修改 Renderer 分页替代服务端治理。

## 2. 代码定位与问题清单

仓库：https://github.com/MyHeavenDyf/UXAI/tree/dev

| ID | 优先级 | 现有代码 | 问题 | 修改结果 |
|---|---|---|---|---|
| M01 | P1 | packages/opencode/src/session/prompt.ts:1123-1144；memory/store.ts:73-75；memory/persist.ts:1458-1498 | 每次 prepareRequest（含 dryRun/压缩估算路径）同步全量扫描记忆文件 | 只读版本化内存快照 |
| M02 | P1 | memory/extract.ts:225-245；session/session.ts:966-974；session/message-v2.ts:1149-1161 | 完整历史物化后增量截取 | 数据库端按游标及预算读取 |
| M03 | P1 | memory/worker.ts:21-46、112-114、149-282 | `new Limit(3)` 在 `start()` 闭包内（worker.ts:113），bootstrap 每实例调用一次 → **每目录各 3 个并发**，多目录线性叠加；`Limit#waiters` 与 `runs` Map 无界 | 全局调度、合并、优先级和生命周期 |
| M04 | P1 | memory/persist.ts:404-507、735-927；memory/store.ts:83-186 | 同步文件 IO；写入前后全量扫描、索引重建；手动编辑与列表路径同样全量扫描 | 异步持久化与增量索引 |
| M05 | P2 | memory/extract.ts:247-265、375-453 | idle 后请求提取模型，5s 最小间隔，120s 空闲/600s 总超时 | 自适应节流、轻量门控与模型资源预算 |
| M06 | P2 | memory/persist.ts:1422-1498、1504-1522 | 全量文本拼接后截断；估算 token 不等于实际输入；`budgetTrim` 字符硬切可产生半条记忆并破坏声明结构（正确性缺陷） | 按预算构建（按条目选择），相关性优化可后续开启 |
| M07 | P2 | packages/app/octoapp/components/dialog-memory.tsx:992-1026；memory/store.ts:83-90 | 全量列表及缺失来源标题逐条串行补齐；后端 `listScoped("all")` 两次全量扫描且无分页 | 分页、合并查询、去重、请求失效 |
| M08 | P1 | memory/debug.ts；util/perf.ts；session/prompt.ts:105-129 | 缺少记忆子阶段统一性能指标；`prepare.memory` 每 step 默认产出两条日志，是既有 `/log` 压力来源 | 结构化、采样、无正文的性能日志，并治理现有默认埋点 |

行号与事件名已按当前 dev 逐条核实（2026-12-19），实施前仍以最新代码和实际函数名复核。

## 3. 目标架构

```mermaid
flowchart TD
    UI[OctoAgent UI] --> API[Local Server]
    API --> P[prepareRequest]
    P --> C[MemorySnapshotCache]
    C --> S[作用域快照与预算视图]
    IDLE[Session idle] --> Q[进程级 MemoryScheduler]
    Q --> D[有界增量消息读取]
    D --> F[资格 / 文本 / 预算过滤]
    F --> L[低优先级记忆提取模型]
    L --> W[异步持久化队列]
    W --> FS[现有 Markdown / 墓碑 / 游标]
    W -->|提交完成后发布版本| C
    API --> MAN[手动编辑 / 删除 / 清空]
    MAN --> W
    Q -. 主对话优先 / 限流 .-> P
```

关键原则：后台 Fiber 不等于独立线程；异步 IO 或独立执行上下文才可降低同步阻塞。避免在主线程用同步文件扫描作为缓存 miss 的兜底。

## 4. M01：记忆快照缓存（P1）

### 4.1 模块与接口

建议新增 `packages/opencode/src/memory/snapshot-cache.ts`，实际命名遵循仓库规范。

```ts
interface MemorySnapshot {
  scopeID: string
  revision: string
  epoch: number
  rows: readonly MemoryRow[]
  builtAt: number
}
interface MemorySnapshotCache {
  get(scopeID: string): MemorySnapshot | undefined
  warm(scopeID: string): Promise<void>
  invalidate(scopeID: string, reason: string): void
  publish(snapshot: MemorySnapshot): void
  drop(scopeID: string): void
  system(input: {
    projectScopeID: string
    includePersonal: boolean
    budgetTokens: number
    contextLimit?: number
  }): string
}
```

- 个人记忆全局唯一快照；项目快照按现有目录派生 scopeID 隔离，绝不以 projectID 替代。
- 采用不可变快照、版本和 epoch；相同 scope 的预热及刷新 single-flight。
- 注入视图按个人/项目 revision、epoch、预算、开关生成；缓存量有界（初始建议最多 32 个非活跃作用域，16MiB 预算，最终按压测调整），LRU 回收；个人快照单独管理并单独设上限。
- **空快照也必须缓存**：新用户或无记忆的作用域要缓存"空快照"，避免每次仍执行 `readdirSync`（T01 场景）。
- 保留现有 user/feedback 优先、项目与个人配额、反注入声明和脱敏规则。
- 避免每个 step 重新读文件、排序、拼完整大字符串；预算化视图也可缓存。
- 现有 `dryRun` 路径同样触发全量扫盘：`prepareRequest` 仅在 `prompt.ts:1182` 用 `!input.dryRun` 跳过 dump，**不跳过记忆注入**，`estimateCompactedContext`（定义 1203，内部 `prepareRequest` 调用 1217）与 `dumpCompactionContext`（定义 1237，调用 1263）都会完整读盘。快照化后这两条路径自动受益，应作为 M01 的独立收益项与回归项（T19）。
- 预热在后台初始化；冷 miss 采用短时有界异步等待（建议 30–50ms，与 11.2 门禁保持一致），超时返回空记忆/安全降级，不进行同步补读。**语义必须明确**：`prepareRequest` 每个推理 step 都会调用，因此冷 miss 只影响**首个 step**，快照就绪后后续 step 自动补齐；不得让"用户刚要求记住的内容在下一轮不生效"成为常态，此边界需在实现与验收中写清并打点（`inject.complete` 的 `cacheHit=false` 比例）。
- 如果失效原因是删除、清空、关闭开关，禁止返回旧快照中已失效内容；普通新增可在不违反版本约束的情况下短暂使用已验证快照。
- **外部手动编辑/删除是既有能力**（`persist.ts:1433` 明确"文件即真相"），快照不得让它失效。必须给出具体检测机制与**最坏陈旧时间上限**（如 mtime+size 低频核验 / 目录级 watch / 每次注入前的轻量 revision 校验），不得只写"异步监测"；`fs.watch` 在跨进程、桌面端打包、网络盘与同步盘上不可靠，须有兜底轮询。陈旧期间是否允许注入已被外部删除的内容必须明确（默认不允许，删除优先）。
- 调试及压缩估算调用 prepareRequest 时也共用快照；dryRun 不产生额外持久化。
- `system()` 的预算入参须保留现有 `effectiveBudget` 语义（`store.ts:66-69`：`max(300, min(base, floor(context/8)))`，默认 2000），不得因接口重构丢失 clamp。

### 4.2 一致性要求

写操作先使旧视图不可用于后续请求，成功提交后按新修订发布快照；失败则异步重读可信存储恢复，不能乐观发布未提交内容。清空、删除、跨 scope 迁移必须更新所有受影响作用域，旧在途刷新不得覆盖新 revision/epoch。关闭个人记忆后立即停止个人内容注入，关闭全局记忆后不再注入任何记忆。已经发送给模型的请求无法撤回历史上下文，此边界需明确。

## 5. M02：数据库游标增量读取（P1）

### 5.1 当前问题

`sessions.messages({sessionID})` 未传 limit，内部 Array.from(MessageV2.stream(...)) 将整个历史物化，再做游标过滤。应替换记忆专用读取路径，不改变其他 Session.messages 调用语义。

### 5.2 建议接口

```ts
type ExtractionCursor = { id: string; timeCreated: number }
type ExtractionPage = {
  messages: readonly MemoryExtractionMessage[]
  nextCursor?: ExtractionCursor
  hasMore: boolean
  cursorStatus: "valid" | "initial" | "missing"
  latestUserModel?: { providerID: string; modelID: string }
}
interface MemoryMessageReader {
  read(input: {
    sessionID: string
    after?: ExtractionCursor
    limit: number
    firstBackfillLimit: number
    batchTokenBudget: number
  }): Promise<ExtractionPage>
}
```

- 按 (time_created, id) 稳定排序，基于 session_id 和游标做 keyset 查询，避免 OFFSET 和全量扫描。
- 旧游标仅保存 messageID 时，先按 sessionID + messageID 查找排序键；新格式需兼容旧格式读取，写入升级前明确回滚兼容策略。游标删除/找不到时按有界回填策略恢复并打点，不回退全量历史扫描。
- 首次回填限定最近 100 条候选消息，先确定边界再按升序分批；常规读取最多 40 条/批并用 limit+1 判断余量。
- SQL 或查询层只取需要的字段及 text Parts；若当前 SQLite 数据结构无法直接过滤 type，至少先限量消息，再有界读取 Parts；不得物化全量历史或工具输出。
- 获取最后用户模型使用独立有界查询，不依赖全量消息数组。
- 对单条超长文本做明确定义的裁剪策略（记录截断标志，不允许单条突破硬预算）；使用真实 tokenizer 或保守估算并限制总字节数。
- 纯工具/附件批按现有游标语义安全跳过；此前非文本隔离和个人记忆激活水位规则继续生效。
- 仅在批次成功提交、合法空提取或确认安全跳过之后推进游标。模型失败、锁冲突、提交未完成时保留游标。
- 项目和个人作用域分次提交时，必须保证重试幂等；部分成功不能造成重复记忆或非法复活。
- 多余批次由调度器合并后续跑，但每轮限制批数/时间，避免后台连续占满资源。

索引（已核实，无需新增）：`MessageTable` 现有唯一二级索引 `message_session_time_created_id_idx (session_id, time_created, id)`（`session/session.sql.ts`），`MessageV2.page` 已基于 `limit + 1` 与 `cursor.encode({id, time_created})` 做 keyset 分页（`session/message-v2.ts:1097-1147`）。因此**瓶颈不在缺索引，而在 `Array.from(MessageV2.stream(...))` 的全量消费与每页全量 hydrate Parts**。记忆专用 reader 只需复用现有索引与 keyset 语义，补充"升序 / after 游标"方向（现有 `page` 是 desc + before）。实施时仍须用 EXPLAIN QUERY PLAN 确认走该复合索引；**不新增索引、不做会话数据库迁移**。

## 6. M03：进程级后台调度器（P1）

建议新增 memory/scheduler.ts，由服务端进程统一持有，目录 Worker 仅负责提交事件和生命周期注销。

```ts
interface MemoryTask {
  directory: string
  scopeID: string
  sessionID: string
  generation: number
  reason: "idle" | "trailing" | "backfill"
  enqueuedAt: number
}
interface MemoryScheduler {
  enqueue(task: MemoryTask): void
  cancelSession(sessionID: string): void
  cancelDirectory(directory: string): void
  setPaused(paused: boolean): void
  stats(): { active: number; pending: number }
}
```

| 项 | 初始建议参数 |
|---|---|
| 进程级提取并发 | 2 |
| 单作用域同时提取 | 1（可按实际吞吐调整） |
| 待执行队列上限 | 128 个不同 session key |
| 同会话最小提取间隔 | 30s，支持旧配置覆盖 |
| 模型高负载时 | 延迟新后台提取，不阻塞主对话 |
| 空闲调度 | 采用公平轮转，避免饥饿 |
| 重试 | 指数退避 + jitter，限制次数，游标保留 |
| 状态清理 | 会话删除、目录销毁立即清理；闲置状态 TTL 建议 10min |

参数为初始设计建议，需通过真实负载验证，并允许有界配置。

### 6.1 调度状态机

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Queued: idle / qualifying messages
    Queued --> Running: 有并发槽且前台压力允许
    Queued --> Paused: 模型繁忙或主请求优先
    Paused --> Queued: 资源恢复
    Running --> Commit: 提取成功
    Commit --> Idle: 成功且无 pending
    Commit --> Queued: 有新增消息或剩余批次
    Running --> Backoff: 请求失败
    Commit --> Backoff: 持久化失败
    Backoff --> Queued: 下次允许重试
    Queued --> Cancelled: 目录销毁或关闭
    Running --> Cancelled: 取消或关闭
    Paused --> Cancelled: 取消
    Backoff --> Cancelled: 取消
    Cancelled --> [*]
```

- 队列按 (directory,sessionID) 合并，运行期间新增 idle 只置 pending，不创建多个等待 Fiber。
- 队列满时合并已有项、延迟/淘汰低优任务；保留可恢复的游标和待处理标记，不能静默丢弃最终提取机会。下次自然 idle 或有界恢复扫描继续。
- 全局信号量获取/释放必须支持取消且通过 finally/Effect.acquireRelease 保证槽位回收；避免 waiter 泄漏。
- 按模型 provider 的压力和正常会话运行状态判断是否允许启动；不调用探测请求来判断每次提取。
- 对已运行任务根据资源优先策略选择继续或可取消地中止；中止不得推进游标。**取消路径必须验证 `ModelStatus.track` 的 begin/end 成对性**（`session/llm.ts:498-511`）：提取是 `llm.stream` 的 Effect，被中断时若 track 未闭合，会污染模型健康统计并泄漏状态。取消后不得产生新的失败上报。
- memory.enabled/personal 开关运行期即时生效，保留关闭纪元、实例存活、个人激活水位、锁内提交守卫。
- 目录销毁时注销订阅、取消 queued/running/timer，释放所有状态。现状 worker 依赖 `Scope.make()` + `registerDisposer` + `addFinalizer`（`worker.ts:120-129`）做**目录级**清理；改为进程级调度器后，必须保证**目录销毁只注销本目录的订阅/任务/timer，不影响其他目录的队列、订阅与在途任务**，并在验收中单列（见 T15）。
- 配置变更保持 PR #1272 语义，不销毁所有实例或中断无关对话。注意 `worker.ts:73-76` 的注释仍描述"配置写入即销毁实例"的旧机制，与 `config-reload.ts:11` 现状（只改 memory 字段时不销毁实例）不符，以代码为准。

## 7. M04：持久化与索引优化（P1）

- 将读目录、读文件、属性检查、原子写入等改为异步 IO。**默认方案为 `fs/promises` + 每作用域异步串行写队列**；专用 Worker 线程仅作为实测后的备选（桌面端打包 `packages/desktop`、跨平台路径与序列化开销成本较高，须先验证可行性）。
- 迁移时逐步替换同步函数调用，禁止只用 Promise.resolve(syncFunction()) 伪装异步。注意同步调用点不止读写正文：`assertLockHeld`（`persist.ts:312-322`）在**每次落盘前** `readFileSync` 校验锁 token，异步化时须一并处理，否则临界区仍会阻塞事件循环。
- 每个作用域采用异步串行写队列，跨 scope 按固定顺序获取锁，兼顾原有跨进程文件锁。
- 批次进入事务前，读取一次一致视图构建 rowMap；操作后以实际提交的数据增量更新索引，避免再次全量读文件。
- **手动编辑/列表路径的全量扫描一并治理**：`store.update`（`store.ts:111、134`）与 `store.save`（`store.ts:183`）各自调用 `persist.list`；`listScoped("all")`（`store.ts:87`）= 个人 + 项目两次全量 `readRows`，且每行额外 `statSync`（`persist.ts:1551`）。这些是用户可感知路径（每次编辑、每次刷新列表），M04 需覆盖而非只优化后台提取。
- MEMORY.md 仍为派生索引而非权威存储，崩溃恢复后按源文件及墓碑重建；禁止直接信任未经验证的索引。
- 仅存在有效变更时重建索引；合法空结果只推进游标。
- 保留原子 rename、墓碑 revision、clear epoch、迁移 journal、锁归属验证及锁超时。
- 将当前同步临界区改异步时，不能继续假设全进程单线程同步区天然互斥；锁归属需绑定本次事务，不能让不同异步事务共享可变 activeLocks 全局上下文。
- 对个人作用域的 ensureSince 做有界幂等优化：已验证水位可走安全快路径，损坏/首次创建仍须获取锁，不能绕过跨进程安全规则。
- 外部手动修改文件、权限异常、磁盘满、进程崩溃、符号链接逃逸均需覆盖回归。

分阶段实现：先消除前台同步读，再消除后台全量读写；不要一次替换整套持久化格式。

## 8. M05/M06：提取模型及 Prompt 预算（P2）

### 8.1 提取资格及资源控制

- 对无新增消息、无文本、纯问候且无记忆意图的场景做轻量过滤；不得误过滤用户明确的“记住/忘记”、偏好更改、长期约束或纠正。
- 继续共用一次模型调用处理个人和项目记忆，不拆成双请求。
- 选择低延迟提取模型；保持 memory.model 显式配置优先，保留旧模型选择降级行为。
- 建议总超时先调整至 90–120s、空闲 30–45s，作为可配置实验值；对慢模型保留合理兼容配置。
- 模型状态繁忙时延后提取，避免记忆请求污染用户可见的模型闲忙统计；通过 background 分类记录。
- 现状核实：提取调用 `small: true`（`extract.ts:431`）→ `inferRequestKind` 归为 `auxiliary`（`session/llm.ts:582-587`），**不在** `COUNTED_KINDS = ["primary","subagent"]`（`model-status/reason.ts:44`），成功路径不会把模型标记为"使用中"；**但失败路径**会走 `ModelStatus.track.attemptFailed` → `recordFailure` → `applyHealth` → `recompute` → `Bus.publish`（`model-status/manager.ts:429/455/264-278`），可能改变用户可见的模型健康状态。改造必须让**失败路径与取消路径同样隔离**，不得因记忆提取影响主对话可见的模型状态。
- 后台提取不写入会话消息、不发布 `MessageV2.Event.*` 流事件（`session/llm.ts` 的 `stream`/`run` 无 `sessions.updateMessage`/`updatePart`/`MessageV2.Event.*` 调用，传入的 user 对象为临时构造）。**但插件钩子 `experimental.chat.system.transform` / `chat.params` / `chat.headers` 会携带真实 sessionID 触发**（`session/llm.ts:146/189/209`），第三方插件可观察到记忆提取请求——若需完全静默，须显式评估并决定是否跳过这些钩子。

### 8.2 注入预算

保留默认 2000 估算 Token 配置；使用真实模型 tokenizer 时强制总预算覆盖包装文本、个人/项目记忆、标题与路径。没有 tokenizer 则采用保守字节/字符边界。按预算构建文本，不先构建无限大字符串。

**现存正确性缺陷（须按 bug 修复，而非仅作性能优化）**：`budgetTrim`（`persist.ts:1422-1427`）在全量读取后执行 `safe.slice(0, budget * 3)` 字符硬切，可能截断在条目中间、产生半条记忆，或破坏 user/feedback 优先块与反注入声明的结构。改造必须改为**按条目/按行选择**的预算化构建，保证注入文本始终结构完整；个人段 `floor(budget/2)`、项目段 `budget - used`（`persist.ts:1472/1481`）的配额语义保持不变。

核心用户偏好保留优先；相关性检索作为后续独立能力，默认先保持现有注入排序语义，避免性能优化混入行为变化。禁止仅为降低 TTFT 而静默丢弃关键用户偏好。

## 9. M07：记忆管理前端和接口（P2）

- 仅在设置记忆页或记忆弹窗打开时加载；不在普通 Design/Make 切换会话中新增记忆列表请求。
- 后端提供可选分页参数 scope、limit、cursor；保留旧 SDK 无参数接口语义，前端新路径显式分页（建议 50 条/页）。现状核实：两套实现（Hono 路由 `server/routes/instance/memory.ts:17` 与 Effect HttpApi `httpapi/groups/instance.ts:34-36`）**都只有 `scope`**，返回全量数组；改造需同时覆盖两条路径，且 `listScoped("all")` 的双 scope 全量扫描应随分页一并消除。
- 返回稳定排序键 (time_updated, scope, topic)，防止分页重复或漏项；变更时重新定位/刷新。
- 来源会话标题优先使用持久化的快照，缺失项按唯一 sessionID 去重后由批量接口查询；限制 50 个 ID/批次，按作用域与访问权限验证。
- 切换目录/关闭弹窗时取消在途查询；已有 request sequence 守卫继续保留，旧响应不得写入新目录。
- 请求归并、搜索防抖（建议 250ms）；大量记录使用分页或虚拟列表。
- 保持 PR #1302 等当前 UI 行为，不重新引入已屏蔽的来源会话跳转入口。

## 10. M08：性能观测与 A/B 验证（P1，先于改造）

### 10.1 已有日志（已核实命名）

```text
[OCTO-PERF][PROMPT] event=prepare.memory.start      # prompt.ts:1132 traceSync("prepare.memory")
[OCTO-PERF][PROMPT] event=prepare.memory.complete   # 同上；失败为 prepare.memory.error
[OCTO-PERF][PROMPT] event=prepare.memoryDump.start / .complete   # prompt.ts:1183-1184 traceStage
[OCTO-PERF][COLD-START] event=background.complete   # bootstrap.ts:114，记忆 worker 的 phase 为 "memoryWorker"
```

`memory.worker`（`worker.ts:19`）与 `memory.extract`（`extract.ts:15`）**不是 perf 事件**，而是 `Log.create({ service })` 的 service 名，产出的是 `log.info/warn` 文本行；不得当作已有性能埋点复用。

默认保持 OCTO_MEMORY_DEBUG 关闭，避免完整上下文序列化和磁盘 Dump 开销。

### 10.1.1 前置治理：现有埋点本身即为热点

`PROMPT_TRACE_ENABLED = process.env.OPENCODE_PROMPT_TRACE !== "0"`（`prompt.ts:105`）**默认开启**，`prepare.memory` 因此在**每个推理 step 固定产出 `.start` + `.complete` 两条日志**。历史反馈中已有 `POST /log 7.5s`，日志风暴本身即是需要治理的热点，不能只约束新增埋点。

S0 必须先处理：

- 统计现有 `prepare.memory.*` 日志条数与上报耗时，确认其对 `/log` 的贡献占比；
- 对成功路径做抽样或周期聚合（慢操作与异常单独保留），或将其默认改为可关闭；
- 新增埋点（10.2）遵循同一抽样策略，禁止由埋点产生新的 Renderer /log 风暴。

### 10.2 新增统一埋点

在 util/perf.ts 新增 memory: "[OCTO-PERF][MEMORY]"，接入现有 trace 体系，而不是新建独立高频日志服务。

| event | 关键字段 |
|---|---|
| inject.complete | durationMs, cacheHit, personalCount, projectCount, estimatedTokens |
| snapshot.refresh | durationMs, scope, fileCount, bytes, revision, outcome |
| extract.enqueue | queueDepth, activeCount, reason, coalesced |
| extract.start | queueWaitMs, activeCount, modelClass |
| extract.loadMessages | durationMs, fetchedMessages, fetchedParts, bytes, cursorStatus, hasMore |
| extract.llm.complete | durationMs, inputTokensEstimate, outcome, cancelled |
| persist.complete | lockWaitMs, durationMs, changedTopics, readFiles, writtenFiles |
| index.update | durationMs, changedTopics, fullRebuild |
| scheduler.drop/defer | reason, queueDepth, recoverable |
| scheduler.metrics | active, pending, oldestAgeMs, coalesced, cancelled |

通用字段：pid、traceId、sessionID、step、directory（按日志隐私规范脱敏）、scope、durationMs、outcome。不得记录正文、模型完整请求、凭证、附件内容；高频成功日志抽样/周期聚合，慢操作和异常单独保留。禁止由这些埋点产生新的 Renderer /log 风暴。

### 10.3 对照测试

同一设备、版本、模型、目录、历史数据和网络条件分别运行：
- A：个人 + 项目记忆均开启。
- B：个人关闭，项目开启。
- C：全部关闭（亦可设置 Server 进程环境变量 OCTO_DISABLE_MEMORY=1）。
- D：优化后个人 + 项目均开启。

分别记录冷启动和热缓存，至少每组 30 次并保留原始样本、P50/P95/P99、峰值内存、CPU、事件循环延迟；主链路本地准备耗时与模型 TTFT 分开统计。前后对比 HAR/Trace、后台任务时间线。不能仅以模型性能波动或单次测试判断根因。

## 11. 测试矩阵及验收

### 11.1 功能和性能回归

| 编号 | 场景 | 验证要求 |
|---|---|---|
| T01 | 新用户、无记忆、首条 hi | 无同步扫描降级；正常响应，不产生无价值提取 |
| T02 | 个人200条、项目100条、单轮20步 | 热缓存无重复文件读取；注入结果符合预算 |
| T03 | 1000 条历史、仅新增2条 | 仅有界查询新增批次，不读取全部 Parts |
| T04 | 5000 条历史，含图片/大工具输出 | 不随历史体积线性物化；无异常内存峰值 |
| T05 | 无游标历史回填、游标删除或损坏 | 最近100条有界恢复，顺序正确 |
| T06 | 大量相同时间戳消息 | keyset 游标不丢、不重复 |
| T07 | 30目录×50会话，批量 idle | 全局并发不超过配置；队列有界且可恢复 |
| T08 | 主对话与后台提取同时执行 | 前台优先，后台延迟/取消不干扰正常对话 |
| T09 | 模型超时、429、网络中断 | 有界退避、释放槽位、游标不提前推进 |
| T10 | 提取中关闭/重开记忆 | 旧任务不得跨关闭纪元提交 |
| T11 | 提取在途清空/删除记忆 | 不复活、缓存快速失效 |
| T12 | 手动记忆修改及跨 scope 迁移 | 用户保护、双作用域一致性与失败回滚 |
| T13 | 多进程文件竞争/锁超时 | 无死锁，锁内校验有效，不阻塞服务端事件循环 |
| T14 | 符号链接、IO错误、敏感信息 | 不越权、不泄露、不将读取失败当作空记忆覆盖 |
| T15 | 目录移除、会话删除、进程退出 | 无悬挂任务、订阅/计时器/队列泄漏；目录销毁只注销本目录，不影响其他目录的队列、订阅与在途任务 |
| T16 | 旧记忆文件、旧游标、升级/回滚 | 现有文件和手动记忆可读，不丢数据 |
| T17 | 弹窗快速切换目录/关闭 | 请求取消、无跨目录数据污染和重复标题请求 |
| T18 | Design/Make 普通会话切换 | 不新增 memory.list 请求；HAR 和 Trace 无回归 |
| T19 | 长程任务100步、上下文压缩 | 注入快照复用、dryRun 无额外文件操作 |
| T20 | 缓存刷新与跨进程编辑并发 | 旧 revision 不覆盖新 revision，删除不会短暂复活 |
| T21 | 项目提交成功、个人提交失败 | 游标和幂等重试正确，不重复写入 |
| T22 | 停用调度新功能的回滚实验 | 不丢存量文件，旧行为可恢复，开关即时生效 |
| T23 | 运行中提取被取消 / 超时 | `ModelStatus.track` begin/end 成对，无状态泄漏、无新增失败上报、不推进游标 |
| T24 | 注入预算截断边界（刚好超预算、超长单条、关闭个人记忆） | 按条目/按行选择，注入文本结构完整，无半条记忆与残缺声明 |
| T25 | 用户在外部手动编辑 / 删除记忆文件 | 缓存按 4.1 既定机制与最坏陈旧上限失效；外部删除优先，陈旧期间不注入已删除内容 |

### 11.2 建议性能门禁

以基线实验确认设备及数据规模后固定阈值；以下为建议目标而非已达成结果。

**测量点必须写死**（否则门禁不可判定）：

- "注入耗时" = `prepareRequest` 内 `prepare.memory` 段的同步耗时（`prompt.ts:1132` 已有 trace），不含模型 TTFT；
- "本地请求准备耗时" = 本地 `/session` 请求从收到到发出首个模型请求的耗时，与 TTFT 分别统计；
- "事件循环阻塞" = 主进程事件循环长任务，按可归因到记忆模块的片段统计。

| 指标 | 门禁 |
|---|---|
| 热缓存注入耗时 | P95 ≤ 10ms |
| 冷缓存前台等待 | P95 ≤ 50ms（与 4.1 的 30–50ms 有界等待一致），超时安全降级 |
| 稳定任务期间快照命中率 | ≥ 95% |
| 开启记忆对本地请求准备耗时增量 | P95 ≤ 50ms（对比关闭组） |
| 后台消息读取 | 与新增批次相关，不随历史总量线性增加 |
| 后台提取全局并发 | 默认 ≤ 2 |
| 后台任务造成的事件循环持续阻塞 | 无超过50ms的可归因长阻塞 |
| 稳态内存 | 持续重复任务后无单调增长，峰值优于基线 |
| 正常切换会话 | 无额外 memory.list 请求，无明显接口/Renderer 回归 |
| 数据一致性 | 所有墓碑、隐私、用户保护及迁移用例通过 |

性能测试建议覆盖 Windows/macOS、SSD 正常与慢磁盘模拟；单元测试使用可控时钟、故障注入及 mock 模型，不依赖真实服务。真实模型用例另行记录。

## 12. 分阶段开发计划与合入门禁

| 阶段 | 执行内容 | 必须交付 |
|---|---|---|
| S0 基线 | 补统一埋点（含 10.1.1 现有埋点治理）、构造不同规模记忆和会话、采 A/B 数据 | 可复现脚本、原始测量、瓶颈结论、S1 范围裁定 |
| S1 前台 | 预算化按条目构建（8.2）、dryRun/手动编辑路径去重、按 12.1 裁定实现版本化快照或降级方案、失效与退化 | 缓存性能/一致性测试，热缓存门禁 |
| S2 增量读取 | 游标 reader、文本投影、有界数据查询、索引验证 | 查询计划、长会话测试、旧游标兼容 |
| S3 调度 | 进程级限流、合并、取消、重试、生命周期 | 多目录压力测试、模型优先级验证 |
| S4 持久化 | 异步文件 IO、事务隔离、增量索引 | 多进程竞争、崩溃恢复、数据安全回归 |
| S5 次要优化 | 提取门控/预算、前端分页及批量标题 | 资源开销数据、UI回归 |
| S6 发布验收 | 全矩阵运行、灰度、回滚演练 | 优化前后报告、测试证据、PR说明 |

### 12.1 S0 出口决策：M01 是否需要完整版本化快照

M01 的版本化快照（revision / epoch / LRU / 跨进程一致性）是本专项中一致性复杂度最高的部分，**不得在未测量前默认实施**。S0 结束时按 `prepare.memory` 基线裁定：

- 若基线 P95 已 ≤ 10ms 且 `dryRun`/压缩路径开销可忽略：**M01 降级**为"预算化按条目构建 + 消除 dryRun 与手动编辑路径的重复全量读 + 空作用域缓存"，不引入版本化快照与外部编辑检测，把复杂度让给 M02/M03。
- 若基线明显超标（如 P95 > 10ms 或随记忆条数线性增长）：按第 4 节完整实施，并同步交付外部编辑检测机制与最坏陈旧上限。
- 无论哪种裁定，都必须先修 `budgetTrim` 字符硬切的正确性缺陷（8.2）与现有埋点风暴（10.1.1）。

裁定结论与依据数据写入 PR 描述，不得跳过。

建议分别提交可审查 PR；S0–S4 为本专项核心，S5 可独立交付，不允许影响 S1–S4 的及时合入。各阶段独立可回滚，并在切换新实现前通过一致性测试。避免以关闭功能作为默认优化路径。使用独立特性开关逐步启用缓存/调度；旧实现可作为短期灰度回退，不可回退到全量扫描作为常态。

## 13. 开发 Agent 执行指令

> 以 OctoAgent 最新 dev 为基准，先阅读本文及仓库规则，记录实际 HEAD SHA、模块结构和现有测试。按 S0→S6 顺序实施。优先修复主 Prompt 同步记忆扫描、后台全量历史加载和跨目录无全局调度三个 P1，同时把 `budgetTrim` 字符硬切（8.2）与 `prepare.memory` 默认埋点风暴（10.1.1）作为正确性/稳定性缺陷一并修复。**S0 结束必须按 12.1 给出 M01 范围裁定并附基线数据**，不得跳过测量直接实施版本化快照。保持现有记忆行为和数据格式兼容，尤其是个人作用域、删除墓碑、清空 epoch、用户保护、跨进程安全、旧游标和配置热更新。每完成一阶段运行测试并记录真实性能数据；不虚构结果、不跳过失败、不以扩大超时或默认禁用功能代替修复。若当前代码与本文有差异，先基于实际代码调整实现并记录差异（本文行号与事件名已按当前 dev 核实，仍可能漂移）。持续推进直至满足门禁，交付变更清单、测试记录、前后性能对照、剩余风险和回滚说明。

## 14. 参考代码与历史优化

- [主对话 Prompt 注入](https://github.com/MyHeavenDyf/UXAI/blob/dev/packages/opencode/src/session/prompt.ts#L1123-L1144)
- [记忆存储接口](https://github.com/MyHeavenDyf/UXAI/blob/dev/packages/opencode/src/memory/store.ts)
- [记忆文件读写及注入](https://github.com/MyHeavenDyf/UXAI/blob/dev/packages/opencode/src/memory/persist.ts)
- [后台提取](https://github.com/MyHeavenDyf/UXAI/blob/dev/packages/opencode/src/memory/extract.ts)
- [Worker 调度](https://github.com/MyHeavenDyf/UXAI/blob/dev/packages/opencode/src/memory/worker.ts)
- [Session.messages](https://github.com/MyHeavenDyf/UXAI/blob/dev/packages/opencode/src/session/session.ts#L966-L974)
- [MessageV2.stream](https://github.com/MyHeavenDyf/UXAI/blob/dev/packages/opencode/src/session/message-v2.ts#L1149-L1161)
- [PR #1264 冷启动优化](https://github.com/MyHeavenDyf/UXAI/pull/1264)
- [PR #1272 记忆开关热更新](https://github.com/MyHeavenDyf/UXAI/pull/1272)

**最终合入原则：** 开启记忆功能不应显著降低正常对话、本地接口及会话切换体验；任何性能收益必须以数据正确性、隐私保护和用户记忆可靠性不退化为前提。

## 15. 实施记录(分支 `perf/memory-runtime`)

### 15.1 S0 基线与 M01 范围裁定(12.1)

复现脚本:`packages/opencode/script/memory-bench.ts`(`bun run script/memory-bench.ts`)。
测量对象:`MemoryStore.system()`(即 `prepare.memory` 段的同步耗时),60 次采样。

| 记忆条数 | 改前 P50 | 改前 P95 | 改后 P50 | 改后 P95 |
|---|---|---|---|---|
| 0 | 0.02ms | 0.04ms | 0.02ms | 0.03ms |
| 10 | 0.79ms | 0.98ms | 0.13ms | 0.15ms |
| 50 | 3.25ms | 3.60ms | 0.35ms | 0.41ms |
| 200 | 12.09ms | 13.45ms | 1.17ms | 1.44ms |
| 500 | 29.72ms | 30.88ms | 2.86ms | 3.27ms |

裁定:基线 P95 在 200 条即达 13.45ms(>10ms 门禁)且随条数线性增长 → **M01 需要实施**;
但采用「目录指纹校验快照」而非完整版本化快照 + 外部 watch,理由:
- 保留 `persist.ts` 的「文件即真相」语义:每次读取仍用 topics 目录指纹(文件名 + mtime + size)与墓碑文件指纹校验,外部手编/删除**立即生效**(单测覆盖),不存在陈旧窗口;
- 校验只需 stat(500 文件 ≈ 2.6ms),不需要 `fs.watch`(跨进程/打包/网络盘不可靠);
- 渲染结果按 (scope, budget) 一并缓存,命中路径零日志。
代价:每 step 仍有 O(文件数) 次 stat;若未来单作用域记忆文件达数千条,再升级为 watch + 版本化快照。

### 15.2 已实施

| 项 | 内容 |
|---|---|
| M01 | `persist.ts`:指纹校验只读快照(`snapshotRows` / `invalidateSnapshot` / `snapshotStats`),注入、提取摘要、列表共用;写入路径(applyActions / move / clear)显式失效;空作用域同样缓存 |
| M02 | 新增 `memory/reader.ts` + `MessageV2.readWindow/locateMessage/latestUserMessage/countUpTo`:数据库端 keyset 升序读取、SQL 层只投影 text Part、旧游标(裸 messageID)解析、游标丢失有界回填、会话消息数有界探测;`extract.ts` 不再调用 `sessions.messages()` |
| M03 | 新增 `memory/scheduler.ts`:进程级可取消信号量(默认并发 2、等待队列 128,满则推迟);`worker.ts` 移除每实例 `Limit(3)`,槽位经 `Effect.ensuring` 归还(修复排队/执行中断导致的槽位泄漏) |
| M06 | `budgetTrim` 字符硬切 → 按条目预算构建(`buildSection` / `truncateLine`):不产生半条记忆,提示含未展示条数;提取摘要同样改为按行截断 |
| M08 | `util/perf.ts` 新增 `memory` 前缀;`persist` 快照重建、`extract` 读取与 LLM 完成打点;`prompt.ts` 对 `prepare.memory` 成功路径按 1/20 抽样,慢操作(≥20ms)与异常全量保留 |

### 15.3 与方案的偏差

- **单作用域并发 1 未实施**:现有验收「一个提取卡住不阻塞其它会话」要求同目录内跨会话并发,故只保留进程级上限(默认 2),不再额外限制单作用域。
- **M04(异步持久化)、M05(提取门控/节流)、M07(前端分页)本分支未实施**,按方案分阶段另行交付。
- 进程级并发默认 2(原每目录 3):多目录叠加场景下总并发显著下降,单目录行为不变。

### 15.4 自测记录

- `bun test test/memory/`(4 个文件):185 pass / 2 fail,2 个失败为 dev 基线已存在的锁接管超时用例(10s 锁超时 vs 5s 用例超时),与本次改动无关(已在未改动的 dev 上复现)。
- 新增 `test/memory/runtime.test.ts`(11 例):快照外部改写/删除生效、空作用域命中、按条目截断结构完整、keyset 读取(回填窗口/游标/游标丢失/同时间戳/消息不足)、调度器(并发上限、中断不泄漏、队列满推迟)。
- `test/server/session-messages.test.ts`:7 pass(message-v2 改动回归)。
- `bun typecheck`:通过。

### 15.5 第二轮修订(PR #1305 评审意见)

#### P1(已解决)

| 评审项 | 处理 |
|---|---|
| 1. 调度器槽位泄漏 | `scheduler.ts` 新增 `withPermit`(基于 `Effect.acquireUseRelease`,获取/释放注册在 `uninterruptibleMask` 内);worker 改用 `withPermit`;覆盖排队取消、授予瞬间取消、执行中取消、目录销毁。新增 100 轮取消压测与 1500 并发任务(30 目录×50 会话)测试 |
| 2. 数据库增量查询 | `message-v2.ts` 游标条件改为复合列范围比较 `(time_created, id) > (?, ?)`;新增 `explainReadWindow` 测试断言命中 `message_session_time_created_id_idx` 且为区间 SEARCH(旧 OR 写法只能命中 `session_id` 前缀,扫描该会话全部索引项)。EXPLAIN 证据:新写法 `SEARCH message USING COVERING INDEX message_session_time_created_id_idx (session_id=? AND (time_created,id)>(?,?))`,旧写法仅 `(session_id=?)`。旧游标(裸 messageID)兼容与同时间戳不丢不重用例保留 |
| 3. 后台任务恢复 | worker 队列满时不再只依赖下一次 idle:按指数退避+抖动(1s 起、封顶 30s)自动重试;提取成功但游标后仍有剩余消息(`ExtractResult.hasMore`)时通过 trailing 定时器自动续提;同会话新 idle 仍合并为 pending/scheduled;每会话延迟重试不新增 fiber 泄漏。模型/持久化失败仍保留「游标不动、等待下次 idle」语义(不自动重试,避免与 mock/真实模型队列互相消费),已在测试与注释中说明 |
| 4. 缓存一致性 | 指纹纳入 mtime/ctime/size/ino/mode(文件类型位)与目录自身指纹,覆盖同毫秒覆盖、inode 替换、权限/类型变更;`withScopeLocks` 在 `finally` 统一失效所有参与作用域(覆盖写入失败、部分提交、迁移恢复);权限失败指纹抛出→注入安全降级为空;删除/清空/关闭开关路径保持即时失效;墓碑/用户保护/隐私隔离/符号链接检查保持不变 |

#### P2(本轮完成的部分)

- Token 硬预算:包装文本(声明/路径/标签)计入总预算;段落构建以「实际估算 ≤ 段预算」收缩,超预算附未展示条数;提取单条超长消息按 `Token.estimate` 裁剪,避免单条突破批次预算。
- 缓存容量:全局 32 作用域 / 总行数 20000 / 渲染文本 16MiB,单作用域渲染缓存 8 条 / 2MiB,均按 LRU 淘汰。
- 埋点:`extract.enqueue`(coalesced)、`extract.start`(queueWaitMs)、`scheduler.defer`(attempts/retryInMs)、`snapshot.refresh`、`extract.loadMessages`、`extract.llm.complete`、慢写 `persist.complete`(≥20ms;快路径不打日志,避免日志风暴与污染子进程 stderr)。
- 与专项无关的修改说明:commit `da83e7442`(移除 `packages/app/octoapp/components/schedule-content.test.tsx` 重复的 `connected` 属性)是 dev 合并回退导致的既有 typecheck 失败,pre-push 全仓 typecheck 门禁阻塞;与记忆模块无关,已单独成 commit,可独立 cherry-pick/丢弃。

#### P2(明确留待后续阶段,含理由)

- 版本化内存快照 + 异步刷新:当前指纹校验只做 stat,实测热缓存 P95 1.38ms(200 条)/3.81ms(500 条),已满足 ≤10ms 门禁;异步刷新会引入陈旧窗口与一致性复杂度,待单作用域达数千文件或事件循环基线实测需要时再启用。
- 异步持久化与增量索引(M04):改动面覆盖锁/事务/迁移/崩溃恢复,风险高,按原方案独立阶段交付。
- 模型闲忙状态接入与自适应节流(M05):需评估 `ModelStatus` 实例上下文与现有 mock 测试的交互,独立阶段实现。
- 前端分页与来源标题批量查询(M07):前端改动,独立交付。

#### 验收结果

- 热缓存注入 P95(改后二轮,`script/memory-bench.ts`):0 条 0.05ms、10 条 0.21ms、50 条 0.44ms、200 条 1.38ms、500 条 3.81ms(均 ≤10ms)。
- 全局并发:1500 并发任务(等价 30 目录×50 会话)峰值并发 ≤2(默认配置),结束后 active/pending 均为 0。
- 长会话增量查询:EXPLAIN QUERY PLAN 断言区间 SEARCH 命中复合索引,无 SCAN/临时排序;游标窗口 limit+1 条,工作量与新增消息相关。
- 取消压测:100 轮(排队中/授予瞬间/执行中取消)结束后槽位与 waiter 均为 0。
- 存量兼容:`test/memory/e2e.test.ts` 34 pass(含旧游标、500 轮分批、超时重试、清空/守卫/迁移等),`memory.test.ts` 138 pass / 2 基线超时失败(未改动 dev 复现),`runtime.test.ts` 18 pass。
- 基线 flaky 修复:`memory.test.ts` 「锁超时后不执行任何无锁写入」因 `freshLock()` 与 scope 各自取 `Date.now()` 跨毫秒偶发失败(dev 上 5 次复现 2 次失败),改为单时间戳派生,现稳定通过。
- `test/server/session-messages.test.ts`:默认 5s 超时下用例偶发超时(dev 基线同样复现);`--timeout 30000` 下 7 pass,与本次改动无关。
- `bun typecheck`:通过。

### 15.6 第三轮修订(PR #1305 最新评审,基于 `05a9f85c5`)

#### P1(已修复)

| 评审项 | 处理 |
|---|---|
| 1. `withPermit` 排队阶段不可中断 | `Effect.acquireUseRelease` 会把整个 acquire 包进 `uninterruptibleMask`,慢模型占槽时排队者无法取消。改为 `Effect.uninterruptibleMask(restore => restore(acquire()).pipe(flatMap(...)))`:等待槽位在可中断区域(取消立即出队);授予后的 finalizer 注册在屏蔽区(授予瞬间取消不漏槽);业务逻辑经 `restore(effect)` 保持可中断并由 `Effect.ensuring` 归还槽位。新增「慢任务占槽时排队者 <300ms 取消」「目录销毁(Scope 关闭)立即取消并回收 waiter」测试 |
| 2. `writeCursor` 吞异常导致自动续提重复执行 | `writeCursor` 返回 `{ok:true} \| {ok:false,error}`;extract 仅在游标写入成功后返回 `hasMore` 自动续提;写入失败返回新终态 `cursor-error`(`hasMore:false`、游标保留),worker 按指数退避有界重试(最多 3 次,超过后等下次自然 idle)。新增单测(成功/失败结果)与 e2e(阻塞 `.cursors` 路径 → `cursor-error` 且不续提,恢复后幂等重试) |
| 3. 自动续提前复检会话状态 | worker 订阅 `session.status` 维护 busy 集合;提取/自动续提执行前复检,忙会话(用户重新发送、正在流式生成)不读取消息、不推进游标,等下一个 idle 触发;Idle 事件清理忙标记避免事件顺序误判。新增 e2e:60 条消息首批后会话置忙并追加流式消息,3s 内游标不变且不消费模型回复,恢复 idle 后继续推进 |

#### P2(本轮完成)

- 默认 `maxWaiters=128` 下 1500 任务排队/推迟恢复/回收测试(全部完成,deferred>0,结束后 active/pending=0);`pruneRunStates` 限制 worker 会话调度状态总量(默认 256,淘汰空闲态,保留运行/待处理/定时态),并补单测。
- 缓存容量改为按实际字节统计:行数据(content/summary/title/session 等 UTF-16 估算)+ 渲染文本字节,总上限 16MiB,单作用域渲染缓存 2MiB;提供 `setSnapshotLimitsForTest` 以便单测低成本验证 LRU 淘汰。
- 批次 Token 硬预算改为整个批次共享:新增 `boundTextMessages(messages, budget)`,多个 Text Part 共享剩余预算(不再各自耗尽完整预算),提取改用该函数并补单测。
- `ensureSince` 快路径:合法水位且无遗留 `.since.*.tmp` 时只读返回,不取锁、不写盘;`withScopeLocks` 由「无条件失效所有参与作用域」改为操作前后指纹比对,仅失效实际变化的 scope(覆盖写入失败/部分提交/迁移恢复)。新增单测确认 `ensureSince` 不使个人快照失效。

#### 本轮自测与性能

- `test/memory/runtime.test.ts`:26 pass(新增 7 例:排队取消/目录销毁、1500 任务默认队列、状态上限淘汰、游标结果、批次多 Part 预算、字节容量 LRU、ensureSince 不失效)
- `test/memory/` 四文件合计:202 pass / 2 fail(2 例为 dev 基线既有锁接管 10s 超时 vs 5s 用例超时,dev 复现)
- 热缓存注入 P95(`script/memory-bench.ts`):0 条 0.07ms、10 条 0.18ms、50 条 0.47ms、200 条 1.37ms、500 条 4.71ms
- `bun typecheck`:通过
- 仍保留:SQL 复合列游标查询、存量数据/旧游标兼容、墓碑/用户保护/隐私隔离/符号链接检查;未扩大至 M04 异步持久化、M07 前端分页、M05 模型闲忙节流(后续独立阶段)

### 15.7 第四轮收口(PR #1305 最新评审,基于 `23d7ed887`)

#### P1(已修复)

| 评审项 | 处理 |
|---|---|
| 1. 已提交批次游标失败禁止重调 LLM | `persist` 新增待写游标 sidecar(`writePendingCursor`/`readPendingCursor`/`clearPendingCursor`,内存兜底 + `.pending-cursors/` 磁盘记录);extract 在记忆提交成功但 `writeCursor` 失败时返回 `cursor-error` 并记录目标游标;下次提取先尝试只重试游标写入,成功则清除标记并直接从新游标继续,不再调用 LLM 执行已完成的 create/update/delete/merge。新增 e2e:阻塞 `.cursors` 后一次提交四类操作,恢复后验证哨兵模型回复未被消费、游标推进、文件/墓碑/`.revision` 完全不变(未重复执行) |
| 2. busy 检查与读取的竞态 | worker 改为优先读取权威 `SessionStatus` 服务(显式传入或运行时上下文获取,缺失时回退事件集合);extract 新增 `checkBusy` 回调,在数据库读取之后再次复检,忙则返回 `session-busy`(不消费消息、不调模型、不推进游标);`memory/reader` 增加已完成消息稳定水位:排除尾部无 `finish`/`time.completed` 的 assistant 消息及其 parent 用户消息。新增「读取后复检忙」e2e 与未完成消息水位单测 |

#### P2(本轮完成)

- `queueWaitMs`:worker 在拿到全局并发槽位后按 `Date.now() - slotWaitStart` 计算实际槽位等待时间并写入 `extract.start`
- 缓存字节边界:单作用域行数据超全局字节/行数上限时不缓存;渲染结果超单作用域上限或加入后超全局上限时不缓存(仍返回本次结果),保证任何入口不突破配置上限;新增 `resetSnapshotCacheForTest` 与超大作用域/超大渲染边界单测
- 新增确定性「槽位授予瞬间取消」测试(同一同步步骤内释放槽位后立即中断等待者,20 轮后 active/pending 均为 0)
- 保留 SQL 复合列游标、旧游标兼容、墓碑/用户保护/隐私隔离/符号链接检查

#### 本轮自测与性能

- `test/memory/runtime.test.ts`:30 pass(新增稳定水位、待写游标、缓存边界、授予瞬间取消等)
- `test/memory/e2e.test.ts`:新增 2 例通过(已提交批次幂等恢复、读取后复检忙),原有 `cursor-error` 用例更新为验证「只重试游标、不消费模型回复」
- `test/memory/` 四文件合计:208 pass / 2 fail(2 例为 dev 基线既有锁接管 10s 超时 vs 5s 用例超时,dev 复现)
- 热缓存注入 P95(`script/memory-bench.ts`):0 条 0.05ms、10 条 0.21ms、50 条 0.43ms、200 条 1.44ms、500 条 3.38ms
- `bun typecheck`:通过
- 未扩大至异步持久化、完整模型资源调度、前端分页等独立阶段
