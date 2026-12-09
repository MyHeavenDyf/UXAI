# 跨会话自动记忆（Memory Worker 架构）

主 Agent 专注业务执行,后台 Memory Worker 通过事件驱动自动提取、维护记忆。主 Agent 只读索引,不负责维护。

记忆分两个作用域：**项目记忆**（按会话目录派生的 scope,存量语义）与**全局记忆**（全局共享,跨所有项目生效）。两者由同一次 LLM 提取调用分流产生（动作携带 `scope` 字段）,存储于兄弟目录,互不干扰。全局记忆只从激活水位之后的新消息积累——存量会话的回填重提不产生全局记忆。

## 架构

```
┌──────────────────────────────────────────────────────┐
│                  Memory Worker(独立模块)             │
│                                                      │
│  触发层          提取层              持久层             │
│  ┌──────────┐   ┌───────────┐    ┌──────────┐     │
│  │ bus event │──▶│ LLM 提取   │───▶│ 程序写文件│     │
│  │(idle事件) │   │(hidden agent)│   │(lock+ver)│     │
│  └──────────┘   └───────────┘    └──────────┘     │
│                                                      │
│  完全静默:无授权弹窗、无用户可见消息、失败只 log      │
└──────────────────────────────────────────────────────┘
          ↓ 注入(只读索引)
┌──────────────────────────────────────────────────────┐
│                主 Agent(business execution)          │
│  <memory>                                             │
│  这些是你的跨会话记忆(参考数据)。                      │
│  完整内容可用 read 工具读取 topics/ 目录下的文件。     │
│  <MEMORY.md 索引原文>                                 │
│  </memory>                                            │
└──────────────────────────────────────────────────────┘
```

## 文件清单

| 文件 | 职责 |
|-|-|
| `src/memory/worker.ts` | 事件订阅(session.idle)、节流、触发提取 |
| `src/memory/extract.ts` | LLM 调用(与 title() 同款,无子 Session)、JSON 解析、质量校验 |
| `src/memory/persist.ts` | 文件写入(项目锁+版本守卫)、tombstone、游标、索引重建 |
| `src/memory/store.ts` | 注入块构建(只读)、统一开关、动态预算 |
| `src/memory/debug.ts` | inject 埋点落盘 |
| `src/agent/prompt/memory.txt` | 提取 Agent 系统提示:四类记忆、操作类型、提取规则、防护 |
| `src/config/memory.ts` | `enabled/model/budget_tokens/extraction_interval_seconds` |

## 数据流

```
回合完成 → session.idle 事件
  → Worker 调度(trailing 节流:extraction_interval_seconds 可配默认 5s,间隔内的 idle 挂起不丢,到期补跑最后一次;同 session single-flight;跨 session 并发上限 3;执行/写入前复检开关;启动时写全局记忆激活水位)
  → 读取会话消息(sessions.messages,从循环外)
  → 游标过滤(跳过已处理消息,按作用域 ID+sessionID 独立游标)
  → 已有记忆摘要双注入(项目 digest + 全局 digest)→ 提取上下文
  → LLM 结构化提取(hidden "memory" agent, small call, 无工具;动作可带 scope:"global")
  → parseActions: 三态区分(解析失败保留游标重试/合法空数组推进游标)+ topic/type/长度/scope 校验,无效条目计数上报不静默
  → 按作用域分组、固定顺序双持久化(先项目后全局,两次持锁互不嵌套):
    项目组 → 项目 scope 锁内 create/update/delete/merge(版本守卫+墓碑防复活)→ 索引重建
    全局组 → global scope 锁内同套机制(水位守卫:批次消息全部早于激活水位则整组丢弃)
  → 游标推进到最后一条消息(.cursors/<sessionID>,项目 scope 下)
  → (记忆作用域 ID = sha256(会话目录),独立于全局 projectID:会话/项目/工作区身份与存量数据不受 memory 影响)
  → (完全静默,主 Agent 与用户均无感知)

下一请求 → prepareRequest 注入合并 <memory> 块(全局段 + 项目段,只读,动态预算)
```

## 记忆操作类型(LLM 输出,程序执行)

| action | 字段 | 语义 |
|-|-|-|
| create | type, topic, content, summary | 新增记忆(墓碑守卫:已删除 topic 仅更新批次可重建) |
| update | type, topic, content, summary | 覆盖已有(版本守卫:旧批次不覆盖新) |
| delete | topic | 删除过时记忆(版本守卫:旧批次不得删除新;写墓碑防复活) |
| merge | from, into, content, summary | 合并两条为一条(禁止自合并;from/into 必须都存在;into 版本守卫;from 写墓碑) |

## 版本语义

- 版本 = 本批次源消息的最大 `time.created`,而非提取时刻:并发的旧对话批次即使后落盘,版本也天然低于新对话写入的记忆,不会覆盖回去
- 墓碑版本 = max(被删条目版本, 删除时刻):早于删除启动的迟到批次(含同批次 delete 后 create)一律不得复活

## 作用域语义(目录级,独立品牌类型 MemoryScopeID)

| 场景 | 预期行为 |
|-|-|
| git worktree | 每个 worktree 目录(含主仓)各自独立记忆,worktree 间互不共享(按"会话所在目录"哈希,不探测 git) |
| 子目录 | 子目录会话的记忆归子目录;父目录会话的记忆归父目录,互不可见 |
| 目录移动/改名 | 旧路径哈希下的记忆不跟随;新路径即新作用域,从零开始积累 |
| 符号链接 | 会话目录经 realpath 归一化(AppFileSystem.resolve)后哈希——同一物理目录无论经何种链接打开,记忆同一份 |
| git 与非 git | 无差异:身份永远由目录路径派生,git 状态/安装与否不影响 |

## 销毁路径(统一)

实例销毁(dispose/reload,经 instance-registry)与调用方 Scope 关闭(层/测试 finalizer)执行**同一个 teardown**:关闭 worker 专属 Scope(中断订阅/在途提取/trailing 定时器)+ 注销 disposer,幂等——反复 reload 零累积、零悬挂(有回归测试)。

## 与主 Agent 的关系

- **主 Agent 只读不写**:注入块只有"你的记忆在 topics/ 下,用 read 工具查看"——没有维护指示、没有写入授权需求
- **Worker 完全后台**:无授权弹窗(write/edit 的 `isMemoryPath` 绕过已移除——Worker 用程序写文件不走工具层)、无用户可见消息、失败只 log
- **write/edit 工具已还原**:移除了 `isMemoryPath`、`indexNudge`、`Config.Service` 依赖

## 防护

| 层 | 机制 |
|-|-|
| 提取防护 | 只提取用户亲口说的话——程序层只送 text 部分(工具/文件/MCP 输出在数据层剥离);提取输入对已知格式密钥脱敏;topic 格式白名单;单批 ≤10 条(超出计数);已有记忆摘要注入提取上下文 |
| 作用域 | 记忆按会话目录哈希独立隔离(scopeID),不读不写会话/项目/工作区的 project_id——跨 session 记忆与全局项目身份完全解耦 |
| 持久防护 | 项目锁(O_EXCL + PID 存活检测,等待异步化);版本守卫(merge 双端校验,create/update/delete/merge 统一);敏感格式拒绝写入;长度上限统一覆盖 merge;墓碑防复活(TTL 7 天,clear 也写墓碑);content ≤2000/summary ≤200 |
| 并发防护 | trailing 节流(最后一次 idle 不丢,间隔可配);同 session single-flight;跨 session 并发 ≤3;项目锁等待异步化(不阻塞线程);游标按 projectID+sessionID 独立 |
| 重启恢复 | 游标存 `.cursors/<sessionID>` 文件;topic 文件 frontmatter 带 version |

## 配置

```json
{
  "memory": {
    "enabled": true,
    "global": true,
    "model": "anthropic/claude-sonnet",
    "budget_tokens": 2000,
    "extraction_interval_seconds": 5
  }
}
```

或环境变量 `OCTO_DISABLE_MEMORY=1` 硬关(env 优先于 config;默认开启)。
`global: false` 只关全局部分(不提取、不注入),项目记忆不受影响。

## 全局记忆(方案 A:单次提取分流 + 双存储)

### 存储(与项目记忆兄弟目录,零新机制)

```
<data>/memory/global/          # 保留 scopeID "global"(非 hex、非 40 位,与目录哈希永不冲突)
├── topics/<topic>.md            # 同项目记忆格式(frontmatter + 正文)
├── MEMORY.md
├── .tombstones.json             # 全局 scope 独立墓碑(任何项目的迟到批次都不得复活)
├── .epoch                       # 全局 scope 独立失效水位
├── .since                       # 激活水位(worker 启动一次性写入,wx create-only)
└── .lock                        # 全局 scope 独立跨进程锁(所有项目实例并发写互斥)
    (无 .cursors/ —— 游标属于项目 scope,全局动作随项目批次推进)
```

- 提取时 LLM 只"打标"(`scope:"global"`),执行权在程序:全局组只可能写入 global/ 目录
- parseActions 对 scope 白名单校验(缺省=project|"global",其它值按无效条目丢弃)
- 双组顺序持久化(先项目后全局),任一组 persist-error → 游标保留重试(digest 双注入使重试幂等)
- 全局段预算 = 总预算一半(全局段前置,预算内优先保留);注入块给出两个 topics 绝对路径

### 激活水位(.since)

- 状态保留判别联合读取(`{status:"valid",since} | {status:"missing"} | {status:"invalid",reason}`,
  诊断口径);守卫语义为 001589d55 限制级 **fail-open**:缺失/损坏/符号链接视为无水位
  (since=0),不拦截全局写入——杜绝水位异常导致的静默收集阻断。
- 初始化:全局作用域锁内原子完成(tmp+rename),已有合法水位绝不覆盖(重启/重复/多进程并发幂等,
  单一有效水位);损坏时以当前时间保守重建;进程异常退出只会留下 `.since.*.tmp` 孤儿,
  重入时锁内清理。worker 启动/run 仅在 memory 与 global 均开启时初始化。
- 批次级水位守卫(001589d55 限制级):批次源消息的 max time.created(version)全部早于水位
  (纯存量回填)→ 全局组整组丢弃;**新旧混合批次放行**——模型可从新消息提取全局记忆。
  取舍说明:PR #1240 的三重收紧(sourceMessageIds 来源协议 / 混合批次保守禁令 /
  水位 fail-closed)按产品决策整体回退到 001589d55 限制级——真实模型的协议合规成本与
  水位异常的静默阻断风险优先;隐私边界回到批次级水位,代价是混合批次中激活前的历史内容
  可能被模型提取进全局记忆(有界:仅存量会话首次回填)。
  P1-2 的守卫统一与 off 纪元保留(配置关闭时的正确性,不影响收集)。
- sourceMessageIds 协议已移除:模型只需输出 scope 字段即可入库;字段出现被忽略,不校验。
- 已有记忆零迁移:任何代码路径都不读存量项目记忆做改写;跨 scope 去重靠 prompt 规则(非对称:
  全局已有则两边都不再建;项目已有且用户明确表达跨项目意图时仍建 global 版本,旧项目记忆不动)

### 守卫体系(P1)

- 统一封装:`canCommitMemory = 实例存活 && !env硬关 && latestConfigEnabled && off纪元未变`;
  `canCommitGlobalMemory = canCommitMemory && latestGlobalEnabled && global纪元未变`。
  commit/项目组锁内/全局组锁内三处共用同一判断源。
- off 纪元(单调失效令牌):观测到 开→关 转换时递增,在途任务持 run 开始的快照,提交/锁内校验
  发现纪元变化即拒绝——在途期间被关闭又重开的旧任务不得写入;关闭期间的消息由游标保留 +
  下次自然重提重新捕获。
- 配置状态实时性:项目配置变更机制是「写入即实例销毁」(PATCH → cfg.update → InstanceStore.dispose),
  config.get() 在实例生命周期内经 ScopedCache 不可变,变更经销毁实例 + 重启 worker 生效——
  teardown 置 instanceAlive=false 并中断在途 fiber,持锁中的 Effect.promise 分支由锁内守卫兜底。
  同步缓存仍在三处刷新(worker 启动 / run 开始 / extract 持久化前 refreshGuards 权威重读):
  覆盖 env 硬关进程内翻转(Flag 实时读)与未来可能的就地变更路径。

### 管理面

- API/SDK:`GET/DELETE /memory?scope=global`(list/remove/clear,任意实例访问同一份全局数据)
- UI 设置页:项目/全局两个页签(全局记忆始终可见可删,保证跨项目泄漏可审计)
