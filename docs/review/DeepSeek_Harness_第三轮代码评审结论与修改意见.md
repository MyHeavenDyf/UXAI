# DeepSeek Harness 底座切换：第三轮代码评审结论与修改意见

> **评审日期：** 2026-12-14\
> **仓库：** [MyHeavenDyf/UXAI](https://github.com/MyHeavenDyf/UXAI)\
> **评审分支：** `exp/harness-base-switch`\
> **评审提交：**
> [`9e450ec3afca178f0a03f220a567f6f727167482`](https://github.com/MyHeavenDyf/UXAI/commit/9e450ec3afca178f0a03f220a567f6f727167482)\
> **对比基线：** `1b687596c1b33326a7246b3f65e4fcd62712a47a`\
> **评审结论：** 暂缓合入 `dev`，继续完成 P0 问题和生产级验收。

------------------------------------------------------------------------

## 一、评审摘要

本轮分支相较上一轮有明显进展。开发工作开始从 DSH Runtime
基础接入，扩展到运行时故障恢复、会话读模型、Provider Benchmark、Electron
独立 Node Runtime 冒烟测试等方面。

本轮最重要的进展包括：

1.  增加真实 DSH Runtime 故障恢复和并发压力集成测试。
2.  增加 Electron 42 主进程启动独立 Node 24 子进程的冒烟测试。
3.  增加 Provider Benchmark 和 Runtime 测量脚本。
4.  会话读模型开始支持基于事件序号的增量投影。
5.  Runtime 重启后，已存在的 DSH Session 可以自动 `resume` 后重试提交。
6.  增加 Agent Catalog 定期同步和 Drift 检测。

但本轮仍未证明 OctoAgent 已经完成真正的底座切换。核心差距在于：DSH
尚未成为无条件默认执行底座，产品层仍存在旧执行链和功能迁移缺口；长程任务虽然具备持久化基础，但尚未充分证明主进程重启后的自主调度与自动恢复；Electron
冒烟测试也不能代替正式安装包验收。

**最终判断：当前代码有继续推进的价值，但不建议合入 `dev`。**

## 二、本轮新增改动及评审

相较上一轮基线 `1b687596c`，本轮包含约 7 个新增提交，主要涉及 21
个文件。重点改动如下。

### 2.1 Runtime 故障恢复测试

新增：

-   [`resilience.integration.test.ts`](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/test/runtime/resilience.integration.test.ts)

新增测试覆盖了：

-   Turn 执行期间通过 `SIGKILL` 终止 DSH 子进程。
-   使用相同 DSH Home 启动新进程。
-   验证已有 Session 仍然存在。
-   验证已提交历史消息仍可读取。
-   验证恢复后可以继续提交。
-   验证 `dispose()` 后控制面调用会失败。
-   验证单 Session 顺序执行及多 Session 并发执行。

同时发现并修复了一个真实问题：Runtime 重启后，对已有 Session 调用
`session/prompt` 会返回 `already exists`，SDK 要求先执行
`session/resume`。目前 `AgentRuntime.submit()` 增加了自动 Resume
并重试一次的逻辑。

**评审意见：**

这是本轮有价值的实质性改进。但当前主要验证的是 DSH 子进程重启后的
Session 恢复，不等于 OctoAgent
主进程重启后的完整业务恢复。还需要验证未完成 Goal、Task
Plan、Checkpoint、工具执行状态和产品 UI 状态能否形成完整恢复闭环。

### 2.2 Electron Runtime 启动冒烟测试

新增：

-   [`electron-runtime-smoke.cjs`](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/scripts/electron-runtime-smoke.cjs)

当前测试使用真实 Electron 42 主进程，启动独立 Node 24 子进程运行
DSH，并检查：

-   DSH 控制面是否完成启动。
-   `/health` 是否正常。
-   `/session/list` 是否可访问。
-   缺少 Token 时是否返回 401。
-   连续执行 3 次是否稳定。

**评审意见：**

测试证明了 Electron 主进程可以启动外部 Node 进程并承载 DSH
控制面，但测试仍不能证明正式安装包可以运行。

当前脚本存在使用 `/usr/local/bin/node` 等开发环境 Node
路径的情况，没有完整验证安装包中随包分发的 Node、DSH Runtime
资源路径和实际安装目录。因此，不能把 3/3 冒烟通过等同于正式安装包通过。

后续必须基于正式打包产物验证随包 Node、随包
DSH、IPC、模型请求、工具调用、退出清理、升级和回滚。

### 2.3 Provider Benchmark 与 Runtime 测量工具

新增：

-   [`benchmark-provider.ts`](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/script/benchmark-provider.ts)
-   [`measure-runtime.ts`](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/script/measure-runtime.ts)

新增工具为 Runtime 启动耗时、Soak 和 Provider 性能测试提供了基础。

建议最终 Benchmark 至少覆盖：

  指标               说明
  ------------------ -------------------
  TTFT               首 Token 延迟
  Token Throughput   输出 Token 吞吐量
  Tool Latency       工具调用延迟
  P50 / P95          延迟分布
  Context Growth     上下文增长情况
  Compaction Cost    上下文压缩耗时
  Memory RSS         进程内存占用
  Error Rate         请求失败率
  Recovery Time      故障恢复耗时

应将 DSH 与原 OpenCode
执行链放在同一台机器、同一模型、同一组任务下进行对比。

**本轮发现的 Benchmark 问题：**

1.  **Session ID 不一致：** 创建 Benchmark Session
    时使用带运行序号和时间戳的完整 ID，但读取 Token 用量时使用固定前缀
    `ses_bench_0_`，无法可靠对应本次创建的 Session。
2.  **默认 Prompt 不触发工具调用：** 默认 Prompt 仅要求模型回复
    `ready`，不能得到有效的工具调用延迟数据。
3.  **异常退出码不正确：** 清理逻辑中无条件 `process.exit(0)`，可能导致
    Benchmark 中途失败但进程仍返回成功退出码。
4.  **临时凭据清理不足：** API Key
    写入临时工作区配置后，没有充分保证临时目录和凭据在执行结束后删除。

**修改意见：**

-   使用实际创建的 Session ID 读取 Token Usage。
-   将纯文本生成、工具调用、多轮对话与上下文压缩拆分为独立 Benchmark
    场景。
-   异常时返回非零退出码，并保留完整错误信息。
-   使用 `finally` 清理临时数据库、工作区、DSH Home 和凭据。
-   限制临时目录权限，避免 API Key 明文残留。
-   输出结构化 Benchmark
    报告，包含模型、Provider、硬件、参数、样本数和统计口径。

### 2.4 会话 Read Model 增量投影

本轮增加了基于 `lastSeq`
的增量事件投影，避免每次都重新读取全部历史事件。

改进方向正确，但仍有两个问题：

1.  单次读取最多处理 100,000
    条事件，尚未形成完整的游标分页消费机制。超长事件历史可能无法在一次刷新中追赶完成。
2.  过期会话刷新采用串行 `await`
    方式处理。会话数量较多时，列表加载仍可能受到大量串行事件读取和状态读取影响。

**修改意见：**

-   以持久化投影作为会话列表主要数据源。
-   会话列表优先返回，增量事件在后台刷新。
-   对过期投影采用有界并发刷新，避免无限并发和串行等待。
-   对超长事件历史实现游标分段读取，确保最终可以追赶到最新序号。
-   对投影更新增加并发控制，避免重复消费、乱序覆盖和多请求竞争。
-   增加数百个会话、长历史会话、并发刷新和异常中断场景的性能测试。

### 2.5 Runtime 重启后的 Session 恢复

`AgentRuntime.submit()` 增加了 Session Resume 逻辑：提交遇到已有 Session
的 `already exists` 错误时，先 Resume，再重试提交。

**修改意见：**

-   不建议长期依赖错误字符串判断恢复场景，应使用结构化错误类型或错误码。
-   增加并发提交与 Resume 竞争测试。
-   验证 Resume 失败、重复 Resume、网络断开和 DSH 再次崩溃等场景。
-   区分 Session 恢复与 Goal/Task 恢复，不能把 Session
    可继续提交等同于长程任务已恢复。

### 2.6 Agent Catalog 动态同步

本轮增加 Agent Catalog 定期同步和 Drift 检测接口，可以发现新增
Agent、已删除 Agent，以及当前 Allowlist 与实际 Agent Catalog 的差异。

**当前不足：**

新 Agent 虽然可以被发现并进入 Preset Registry，但模型侧 `agent_preset`
枚举可能仍然是 Profile 初始化时生成的静态快照。新 Agent 未必能够在不重启
Runtime 的情况下被模型选择和委派。

**修改意见：**

-   将 Agent Catalog 与模型可见的 Agent Schema 建立动态同步机制。
-   新增、删除、禁用 Agent 后，及时更新模型可选择范围。
-   Allowlist 变更应有明确的生效时机、审计记录和权限检查。
-   增加真实 Provider 的动态委派 E2E，而不只是 Stub 测试。

## 三、本轮发现的主要问题

### 3.1 P0：DSH 尚未真正成为默认 Agent Runtime

当前 Runtime 切换仍由 `OPENCODE_RUNTIME=dsh`
控制，默认情况下并不会自动启用 DSH。

此外，产品层部分会话创建和执行路径仍保留旧服务逻辑。仅仅完成 DSH Runtime
启动和部分 Prompt 路由，不等于完成底座切换。

**必须完成：**

1.  DSH 成为默认 Agent Runtime。
2.  新建会话时自动创建 DSH Session，并建立产品 Session 与 DSH Session
    的稳定映射。
3.  同步 Prompt、异步 Prompt、工具调用、Abort/Cancel 全部接入 DSH。
4.  模型选择、Agent 选择、Reasoning、工具执行参数完整传递。
5.  不允许新会话静默回落到旧 Agent Loop。
6.  保留明确、可控的兼容开关和安全回滚机制。
7.  对所有入口增加执行链路追踪，能够证明请求实际由 DSH 执行。

### 3.2 P0：产品能力尚未完整迁移

仍需重点验证和补齐：

-   Studio Agent。
-   Design Agent 与无限画布。
-   资产库。
-   图片及非图片附件。
-   历史会话和历史消息。
-   Memory。
-   Skill。
-   MCP。
-   多 Agent 协作。
-   工具权限和审批。
-   实时消息事件与 UI 状态同步。

不能通过删除原有产品功能、降低功能范围或静默降级到旧执行链来完成迁移。

特别是 Studio、Design 和附件场景，需要以真实用户工作流进行端到端验收。

### 3.3 P0：长程任务尚未证明能够自主恢复

当前 Task Registry、Task Plan、Checkpoint、Milestone
等能力为跨进程恢复提供了基础。

但需要明确区分：

-   数据持久化。
-   任务状态可重新读取。
-   任务能够自动重新调度。
-   任务能够恢复执行并最终完成验收。

当前证据不足以证明最后两项已经形成完整闭环。

另外，`verify-task-durability.ts`
通过关闭数据库连接后重新读取来模拟重启，并不是真正启动独立 OS
子进程的跨进程恢复测试。

**必须完成：**

1.  OctoAgent 主进程启动后自动发现未完成 Goal。
2.  自动恢复可安全重试的步骤。
3.  对副作用步骤进行状态核实，避免重复执行。
4.  恢复 Checkpoint、Milestone 和步骤依赖关系。
5.  自动重新调度可执行步骤。
6.  支持失败修复、重试和最终验收。
7.  主进程与 DSH 子进程分别崩溃时都能恢复。
8.  不需要用户再次输入"继续"才能推进任务。

### 3.4 P1：实时事件没有完成产品级闭环

目前 DSH 的实时事件与原产品 `/event` 总线之间尚未形成完整、经过 E2E
验证的映射。

必须验证：

-   用户消息发送后立即显示。
-   模型 Token 增量实时更新。
-   工具调用状态实时显示。
-   工具结果和最终消息正确落库。
-   用户中断后消息状态正确更新。
-   Runtime 断线重连后能够恢复状态。
-   实时消息与历史读取结果一致。
-   不产生重复消息、丢失消息或状态倒退。

不能仅凭 DSH SSE 接口可用，就认定 Renderer 聊天体验已经完成迁移。

### 3.5 P1：Electron 冒烟测试与正式安装包验收不等价

正式发布前必须基于真实安装包完成：

1.  从 Electron `resourcesPath` 定位随包 DSH Runtime。
2.  定位随包 Node 24，并验证版本。
3.  确认不会错误使用 Electron 自身 Node。
4.  启动 DSH 控制面并完成握手。
5.  完成真实模型请求和工具调用。
6.  验证主进程退出时子进程正确退出。
7.  验证异常退出后的清理和恢复。
8.  验证升级后 Runtime 资源路径和数据兼容。
9.  验证安装、卸载、回滚流程。

### 3.6 P1：发布范围和验收文档不一致

D-058 已将发布范围调整为 macOS x64，不再要求 macOS ARM64 和 Windows x64
构建。

但原始任务书、`RELEASE_CHECKLIST.md` 和 `PHASE9_REPORT.md`
仍存在旧范围或旧状态描述。

**修改意见：**

-   统一将正式发布范围明确为 macOS x64。
-   保留 macOS 签名、公证、安装、升级、卸载和回滚验收。
-   ARM64 / Windows
    项目明确标记为本阶段不发布，而不是模糊地标记为未执行。
-   同步更新原始长程任务书、发布清单和阶段报告。
-   对已经完成的构建和测试数据统一更新，保留可追溯的执行命令、日志和报告路径。

## 四、与最终任务目标的符合程度

  --------------------------------------------------------------------------------------
  任务书要求              当前判断                评审说明
  ----------------------- ----------------------- --------------------------------------
  DSH 成为默认 Runtime    未完成                  仍需环境变量开启，需完成默认切换

  新建会话全部使用 DSH    未完成                  创建、映射和执行链路需完整打通

  OpenCode Agent Loop     未完成                  旧执行链仍存在
  替换                                            

  多模型与模型切换        基本完成                需要完整产品回归

  工具和 MCP 接入         基本完成                需要真实产品场景验证

  Memory                  待完整验收              需验证读写、检索、跨会话和权限

  Compaction              有条件完成              使用 DSH
                                                  原生实现，摘要质量和压缩效果仍需对比

  多 Agent                部分完成                Stub 验证不能替代真实 Provider 委派

  Goal 长程任务           部分完成                持久化基础已具备，自主恢复闭环未证明

  历史数据迁移            待完整验收              需要无损迁移和回滚验证

  Studio / Design         未完成                  需要真实产品 E2E

  附件资产                未完成                  图片及非图片附件需完整兼容

  安全与权限              部分完成                需要生产级权限、密钥和故障验证

  Electron 独立 Runtime   部分完成                主进程冒烟通过，正式安装包待验收

  发布构建                待最终确认              代码和报告中的构建状态需统一
  --------------------------------------------------------------------------------------

## 五、测试证据与发布状态

当前能够从阶段报告中核对到的主要数据如下：

  ------------------------------------------------------------------------------------
  测试项                   文档记录                 评审判断
  ------------------------ ------------------------ ----------------------------------
  全量构建                 旧记录为                 需要以最新提交重新执行并保存日志
                           8/9；最新提交说明有 9/9  
                           进展                     

  OpenCode 分块回归        3,441 用例 / 138         有进展，但仍需确认最新提交结果
                           失败；相较基线新增失败 0 

  真实 DSH 集成            阶段报告记录 89 pass / 8 需在最新提交重跑
                           skip / 0 fail            

  其他包回归               文档记录与基线一致       需确认最新提交结果

  Runtime 启动耗时         中位数约 1.37s / 1.49s   Stub 环境数据，不代表真实 Provider
                                                    延迟

  20 分钟 Soak             7,200 turn / 0 失败 / 48 积极信号，但不能替代 8 小时测试
                           次重启                   

  Runtime RSS              峰值约 491 MB            需补充真实负载与长时间趋势

  Electron 主进程冒烟      3/3 成功                 不代表正式安装包通过

  Provider Benchmark       脚本已增加               尚需真实 Provider 结果

  Renderer/UI E2E          未完成                   发布前必须完成

  8 小时稳定性             未完成                   发布前必须完成

  真实负载压力与故障注入   不完整                   需要补齐测试矩阵

  macOS x64 正式安装包     待最终验收               需签名、公证、安装、升级、回滚
  ------------------------------------------------------------------------------------

**数据一致性提醒：** 阶段报告中可核对的 Runtime 集成测试记录为
`89 pass / 8 skip / 0 fail`。此前评审摘要曾出现 `91 Pass`
的表述，但没有找到与之对应的独立测试证据。本文件以可核对的阶段报告数字为准，要求在最新提交上重新执行测试并更新报告。

当前阶段不能宣称达到可发布版本。应完成所有 P0/P1 问题、必要的
E2E、稳定性和正式安装包验收后，再决定是否合入。

## 六、下一轮开发工作包及验收标准

### 工作包一：完成默认底座切换（P0）

**开发内容：**

-   DSH 成为默认 Runtime。
-   新建会话自动创建 DSH Session。
-   统一 Session ID 映射与生命周期管理。
-   同步、异步 Prompt 全部接入 DSH。
-   Abort / Cancel 接入 DSH。
-   模型、Agent、Reasoning 和工具参数完整传递。
-   旧执行链仅作为明确的兼容或回滚路径。
-   增加执行链路观测和诊断信息。

**验收标准：**

-   新建会话、连续对话、多轮工具调用全部由 DSH 执行。
-   正常路径不依赖手动设置环境变量才能启用 DSH。
-   任何不支持的能力都必须显式报错或按产品决策降级，不允许静默回落。
-   Runtime 重启后会话可恢复。
-   兼容开关可控，回滚不会破坏历史数据。

### 工作包二：完整迁移产品能力（P0）

**开发内容：**

-   Studio、Design、无限画布。
-   资产库、图片和非图片附件。
-   历史消息、历史会话。
-   Memory、Skill、MCP。
-   多 Agent 协作。
-   工具权限、审批和用户交互。
-   实时消息与产品事件总线。

**验收标准：**

-   原有核心产品功能全部有对应 E2E 用例。
-   图片和文件附件不再依赖在数据库中重复存储大体积 Base64。
-   历史数据迁移后内容、关联关系和文件引用完整。
-   Studio / Design 的真实任务可完成，不允许只验证接口注册。
-   实时消息、工具状态和历史记录一致。

### 工作包三：完成长程任务自主恢复（P0）

**开发内容：**

-   主进程启动后扫描未完成 Goal。
-   自动恢复安全步骤。
-   副作用步骤执行前核实外部状态。
-   恢复 Checkpoint、Milestone 和依赖关系。
-   自动调度、失败修复和最终验收。
-   处理主进程、Runtime 子进程分别崩溃的情况。

**验收标准：**

-   使用独立 OS 子进程执行真正的跨进程恢复测试。
-   分别在无副作用步骤、有副作用步骤、Checkpoint
    中断、工具调用中断时终止进程。
-   已完成步骤不会重复执行。
-   未完成安全步骤可以自动恢复。
-   有副作用步骤必须先核实外部状态，不能盲目重放。
-   重启后 Goal 自动继续推进，不需要用户输入"继续"。
-   最终任务验收结果和执行证据可追溯。

### 工作包四：修复本轮代码评审问题（P1）

必须完成：

1.  Read Model 分页游标和有界并发。
2.  Benchmark Session ID 和 Token Usage 统计修复。
3.  Benchmark 工具调用场景和异常退出码修复。
4.  临时凭据和临时目录安全清理。
5.  Agent 动态 Allowlist 与模型可见 Schema 同步。
6.  产品事件实时同步及断线恢复。
7.  Electron 正式安装包 Runtime 路径验证。
8.  任务书、发布清单、阶段报告的发布范围和测试数据统一。

### 工作包五：生产级验收（P1）

必须完成：

1.  60 项 Benchmark，覆盖文本、工具、多轮、上下文、Memory、MCP、多
    Agent、Studio / Design 等场景。
2.  真实 Provider 性能对比。
3.  上下文压缩质量对比。
4.  8 小时稳定性测试。
5.  真实负载压力测试。
6.  故障注入与恢复测试。
7.  Renderer/UI 级 Electron E2E。
8.  macOS x64 正式安装包构建。
9.  签名、公证、安装、升级、卸载和回滚。
10. 完整回归和最终发布报告。

## 七、建议交给 Codex Goal 的长程开发任务

以下任务说明可直接用于当前分支的 Codex Goal：

``` text
# 第三轮：DeepSeek Harness 底座切换收尾与生产级验收

基于 exp/harness-base-switch 最新提交 9e450ec3 继续开发。
不要重建项目，不推翻已有架构，不随意删除原有产品能力。

最终目标：
让 OctoAgent 真正完成 DeepSeek Harness 底座切换，而不是停留在 DSH Runtime 接入阶段。

第一优先级：完成默认底座切换
1. DSH 成为默认 Agent Runtime。
2. 新建会话自动创建 DSH Session 和身份映射。
3. 同步、异步 Prompt 全部接入 DSH。
4. Abort / Cancel 接入 DSH Control Plane。
5. 模型、Agent、Reasoning、工具执行参数完整传递。
6. 实时事件与产品消息模型保持一致。
7. 不允许新会话静默回落到旧 Agent Loop。
8. 保留可控的兼容开关及安全回滚机制。

第二优先级：补齐产品能力
覆盖 Studio、Design、无限画布、资产库、附件、Memory、
MCP、Skill 和多 Agent。
不允许通过删除原有产品功能降低迁移工作量。
图片、PDF、Office、代码文件等附件必须完整支持。
Studio Agent 必须真实运行于 DSH。
历史消息、工具调用、图片和文件必须正确恢复。

第三优先级：修复本轮评审问题
- Read Model 分页游标和有界并发。
- Benchmark Session ID、Token 统计、异常退出码和临时密钥清理。
- Electron 正式安装包 Runtime 路径验证。
- Agent 动态 Allowlist。
- 产品事件实时同步。
- 发布清单与任务书的 macOS x64 范围统一。

第四优先级：长程任务自主恢复
- 主进程重启后自动发现未完成任务。
- 自动恢复安全步骤。
- 副作用步骤执行前进行状态核实。
- Checkpoint、Milestone 持久化。
- 自动失败修复和重新验收。
- 不重复执行已经成功的副作用。
- 不需要用户手动输入继续。

第五优先级：生产级验收
- 60 项 Benchmark。
- 真实 Provider 性能对比。
- 上下文压缩质量对比。
- 8 小时稳定性测试。
- 故障注入和恢复测试。
- macOS x64 正式安装包。
- 签名、公证、安装、升级、卸载和回滚。
- 完整产品 E2E。

最终验收原则：
- 不能用功能已挂载代替功能已验证。
- 不能用 Stub Provider 测试代替真实模型验收。
- 不能用单元测试代替产品 E2E。
- 不能用数据持久化代替任务自动恢复。
- 不能通过调整任务书降低原有验收标准，除非经过明确产品决策。

自主安排开发顺序，持续编码、测试、修复和回归，不等待人工逐步确认。
只有全部 P0/P1 问题关闭、最终验收通过，才允许合入 dev 和发布。
不得 force push 或改写已有提交历史。
```

## 八、最终评审结论

**当前建议：暂缓合入 `dev`，继续在 `exp/harness-base-switch` 上推进。**

本轮已经从基础 Runtime
集成走向稳定性和运行时验证，方向正确。但项目最终目标是完成 OctoAgent 的
Agent 执行底座迁移，而不是仅仅让 DSH 在 Electron 中启动。

下一轮应停止优先堆叠架构说明和孤立单元测试，转而优先完成：

1.  DSH 默认执行链切换。
2.  原有产品能力完整迁移。
3.  长程任务跨进程自主恢复。
4.  真实 Provider 和产品 E2E。
5.  正式安装包及发布验收。

只有上述工作完成，并且所有 P0/P1 问题关闭、测试证据可追溯，才建议合入
`dev`。

------------------------------------------------------------------------

## 参考代码与文档

-   [最新提交
    9e450ec3](https://github.com/MyHeavenDyf/UXAI/commit/9e450ec3afca178f0a03f220a567f6f727167482)
-   [Runtime
    故障恢复测试](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/test/runtime/resilience.integration.test.ts)
-   [Electron Runtime
    冒烟测试](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/scripts/electron-runtime-smoke.cjs)
-   [Provider
    Benchmark](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/script/benchmark-provider.ts)
-   [Runtime
    测量脚本](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/script/measure-runtime.ts)
-   [阶段 9
    验收报告](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/PHASE9_REPORT.md)
-   [发布验收清单](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md)
-   [原始长程开发任务书](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/OctoAgent%20%E5%9F%BA%E4%BA%8E%20DeepSeek%20Harness%20%E7%9A%84%E5%BA%95%E5%BA%A7%E5%88%87%E6%8D%A2%E9%95%BF%E7%A8%8B%E5%BC%80%E5%8F%91%E4%BB%BB%E5%8A%A1%E4%B9%A6.md)
