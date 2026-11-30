# 跨会话自动记忆（Memory Worker 架构）

主 Agent 专注业务执行,后台 Memory Worker 通过事件驱动自动提取、维护记忆。主 Agent 只读索引,不负责维护。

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
  → Worker 调度(trailing 节流:extraction_interval_seconds 可配默认 5s,间隔内的 idle 挂起不丢,到期补跑最后一次;同 session single-flight;跨 session 并发上限 3;执行/写入前复检开关)
  → 读取会话消息(sessions.messages,从循环外)
  → 游标过滤(跳过已处理消息,按作用域 ID+sessionID 独立游标)
  → 已有记忆摘要(existingDigest)注入提取上下文
  → LLM 结构化提取(hidden "memory" agent, small call, 无工具)
  → parseActions: 三态区分(解析失败保留游标重试/合法空数组推进游标)+ topic/type/长度校验,无效条目计数上报不静默
  → persist.applyActions: 项目锁内 → create/update/delete/merge(统一版本守卫+墓碑防复活)→ 索引重建
  → 游标推进到最后一条消息(.cursors/<sessionID>)
  → (记忆作用域 ID = sha256(会话目录),独立于全局 projectID:会话/项目/工作区身份与存量数据不受 memory 影响)
  → (完全静默,主 Agent 与用户均无感知)

下一请求 → prepareRequest 注入 <memory> 索引(只读,动态预算)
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
    "enabled": true,  // 首次合入默认关闭:显式配置才开启,降低存量用户升级风险
    "model": "anthropic/claude-sonnet",
    "budget_tokens": 2000,
    "extraction_interval_seconds": 5
  }
}
```

或环境变量 `OCTO_DISABLE_MEMORY=1` 硬关(env 优先于 config;未配置 enabled 时默认关闭)。
