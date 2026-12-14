# OctoAgent DeepSeek Harness 底座切换：第六轮代码评审

-   日期：2026-12-14
-   仓库：MyHeavenDyf/UXAI
-   分支：`exp/harness-base-switch`
-   最新
    HEAD：[`b18a4b0aaae8f6b5c4cc9a282e2d4d1b09d8b26e`](https://github.com/MyHeavenDyf/UXAI/commit/b18a4b0aaae8f6b5c4cc9a282e2d4d1b09d8b26e)
-   上轮基线：`5a95d6f2e15f3f675a6b367853510edf6a0148bd`
-   结论：继续整改，暂不最终交付
-   综合完成度：**约 81%**

## 一、评审摘要

较第五轮新增 **5 个提交、41 个变更文件**，新增约 **6,106 行**、删除
**176 行**。当前分支相较 `dev` 为 ahead 102 / behind 10。

本轮主要进展： 1. 新增 DSH / Node Runtime 资源暂存、校验脚本及 Electron
`extraResources`。 2. Task Plan 增加 Verification Schema、Complete /
Fail Fence 必填。 3. Auto Continue 增加 pending / submitted 状态机。 4.
Submit Receipt 从内存缓存扩展为 SQLite 持久化。 5. Workspace Session
List / Info、审批隔离、LRU 活跃任务保护继续完善。 6. 新增按产品 Session
Mapping 注入 OctoAgent Agent Persona 的 Model Bridge 逻辑。

但本轮静态评审发现：资源路径仍不一致；stage / verify
未接入实际打包链；Model Bridge 插件未传 sessionId；Verification
仍可绕过或自我声明；TaskPlan.fail 缺少状态检查；Submit Receipt 存在
enqueue 后落盘前的崩溃窗口。

## 二、完成度

  阶段                       权重       第五轮       第六轮     加权得分
  -------------------- ---------- ------------ ------------ ------------
  代码审计                     4%         100%         100%         4.00
  DSH 技术验证                 6%          95%          95%         5.70
  Runtime Adapter             10%          92%          94%         9.40
  模型、工具与上下文          12%          82%          84%        10.08
  Session、持久化             12%          80%          83%         9.96
  Compaction、Memory           9%          85%          85%         7.65
  Skill、MCP、安全            10%          78%          80%         8.00
  多 Agent、长程任务          13%          80%          84%        10.92
  Electron、产品接入          14%          65%          70%         9.80
  测试与发布                  10%          45%          50%         5.00
  **合计**               **100%**   **约 78%**   **约 81%**   **80.51%**

这是按任务书权重估算的工程完成度，不是测试通过率。用户已确认的 macOS x64
范围、Studio
不迁移、无需正式签名公证和无需更大规模真实负载压力测试等决策继续沿用。

## 三、P0 问题

### P0-01：DSH 资源暂存路径与 Runtime 查找路径不一致

涉及： - `packages/desktop/scripts/stage-runtime-resources.ts` -
`packages/desktop/scripts/verify-runtime-resources.ts` -
`packages/desktop/src/main/runtime-env.ts` -
`packages/desktop/electron-builder.config.ts`

暂存脚本将 DSH 放在：

``` text
resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js
```

manifest 中也记录这个嵌套路径，verify 脚本按 manifest 检查。

但 `runtime-env.ts` 的 `BUNDLED_DSH_BIN` 是：

``` typescript
["dsh", "lib", "bin.js"]
```

实际查找
`resources/dsh/lib/bin.js`，与暂存路径不一致。即使暂存成功，Runtime
仍可能认为 DSH 缺失，随后 Sidecar 回退到 in-tree。

**修改要求：** - 统一 manifest、verify、runtime-env 三处路径。 - 让
verify 使用与 Runtime Env 相同的解析逻辑。 - 增加暂存后真实启动 DSH
的测试，不能只检查文件存在。 - 验收必须证明 Sidecar 最终
`OPENCODE_RUNTIME=dsh`。

### P0-02：资源暂存 / 校验没有接入 package / release 构建链

`packages/desktop/scripts/prebuild.ts` 目前只运行
copy-icons、build-node、prepare-plugin-sdk，没有运行 stage / verify。

`packages/desktop/package.json` 的 `package` / `package:dev` /
`package:beta` / `package:prod` 直接调用 electron-builder。`release.ts`
也没有显式调用 stage / verify。

而 `.gitignore` 忽略
`resources/dsh`、`resources/node`、`runtime-manifest.json`，干净
Checkout 不会自然包含这些资源。

**修改要求：** - 把 stage / verify 接入 prebuild、package、release。 -
干净构建环境不能依赖 `~/dsh-spikes` 目录或手工执行脚本。 - 固定 DSH 和
Node 版本及架构。 - 检查最终安装包中 DSH / Node 只出现一份，避免同时进入
app.asar 和 extraResources。

### P0-03：Model Bridge 没有传递 Session ID，Persona 注入无法闭环

涉及： - `packages/opencode/src/runtime/model-bridge.ts` -
`packages/octo-model-bridge/index.js` -
`packages/opencode/src/runtime/context.ts` -
`packages/opencode/test/runtime/prompt-async.test.ts`

`model-bridge.ts` 通过 `body.sessionId` 查询：

``` typescript
runtimeAgentForDSH(String(body.sessionId ?? ""))
```

但 `packages/octo-model-bridge/index.js` 发起 `/runtime/model/stream`
请求时，Body 只有
provider、model、messages、tools、system、temperature、maxTokens、reasoningEffort、attribution，没有
`sessionId`。

所以真实请求中 `body.sessionId` 可能始终是 undefined，新增 Persona
映射无法查到产品 Session。

现有 `prompt-async.test.ts` 只测试 Mapping 查询函数，没有验证真实 DSH →
Model Bridge 的请求链。

**修改要求：** - 从 DSH Adapter 实际调用上下文获取 Session ID，并传入
Model Bridge。 - 增加真实 DSH 集成测试，断言 Model Bridge 收到正确
Session ID 和 Agent。 - 验证 `octo_make`、`octo_insight`、`octo_design`
的模型请求上下文确实不同。 - 验证两个 Workspace 的 Agent Context
不串用。

### P0-04：Verification 仍然可以绕过或自我声明

涉及： - `packages/opencode/src/runtime/task-plan.ts` -
`packages/octo-task-bridge/index.js` -
`packages/opencode/test/runtime/task-plan.test.ts`

当前 `validate()` 仅在 `sideEffect === true && verify === undefined`
时设置 `verify = true`。

仍存在两条绕过路径： 1. 普通开发步骤省略 `sideEffect` 和
`verify`，可以无验证 accepted。 2. 模型显式传
`sideEffect: true, verify: false`，可以关闭验证。

此外 Verification 只有
`{ passed: boolean, detail?: string }`。`TaskPlan.status()` 只检查
`passed === true`，没有要求测试命令、退出码、测试报告、证据路径或外部状态。因此模型仍可仅凭自报
`passed: true` 通过验收。

**修改要求：** - 关键开发步骤默认必须验证。 - `sideEffect: true` 不允许
`verify: false`，除非有显式豁免和审计记录。 - Verification
必须包含可追溯证据：验证类型、命令、退出码、结果摘要、证据引用。 - Plan
accepted 不能仅依赖模型传入的 boolean。 - 增加普通步骤省略
verify、sideEffect 显式关闭 verify、伪报通过等反例测试。

### P0-05：Schedule headless Permission 仍未映射

`packages/opencode/src/schedule/worker.ts` 的 DSH 分支向
`runBackgroundEntry()` 传递 Agent、Model、Timeout，但没有传递
`row.permission`。

旧 in-tree 分支仍会将 `row.permission` 作为 headless deny 快照传入
Session。

**修改要求：** - 将 Schedule Permission 转换为 DSH 安全策略。 -
无法等价映射时 fail closed。 - 无人值守任务不能无限等待 UI 审批。 - 验证
deny 规则不会被 DSH 默认 Profile 覆盖。 - `user-question/ask` 目前仍返回
cancelled，需接入 Question Dock 或明确产品不支持范围。

## 四、P1 问题

### P1-01：TaskPlan.fail() 缺少状态检查（新增）

`TaskPlan.fail()` 检查 Fence，但没有检查 Step 是否处于 `running`。

风险： - Step 已 succeeded 后，同一 Fence 的迟到 Fail 仍可能将其改成
failed。 - Step 尚未 Claim、`payload.fence` 不存在时，Fail
路径不会拒绝任意 Fence。 - 重复 Fail 可能重复增加
attempts，提前耗尽修复次数。

**修改：** Fail 必须要求状态为 running、当前 Fence
存在且完全匹配；已完成 Step 不得被迟到 Fail 覆盖。增加未 Claim
Fail、成功后迟到 Fail、重复 Fail 测试。

### P1-02：消息分页仍全量读取

`session-view.ts` 仍使用：

``` typescript
runtime.control.events(mapping.dshSessionID, 0, 100_000)
```

分页在全量读取后排序和切片，超过 100,000 事件仍会截断。

**修改：** 使用 DSH `fromSeq / limit` 或事件游标，Projection 持久化
last_seq，增加 100k+ 事件测试。

### P1-03：Auto Continue 崩溃后仍可能重复提交

虽然 pending / submitted 状态机已增加，但恢复路径直接
`started.submit()`，没有稳定 Idempotency Key。

若 DSH 已入队、OctoAgent 在 commit 前崩溃，pending 过期后可能再次提交。

同时 Auto Continue 没有 `markRuntimeBusy()`，可能被 LRU 当作空闲 Runtime
回收。

**修改：** 使用 `auto-continue:<planId>` 稳定 Key；接入持久化
Receipt；提交期间标记 Runtime Busy。

### P1-04：Submit Receipt 仍存在 enqueue 后落盘前的崩溃窗口

当前顺序是先 DSH enqueue，随后 `SubmitReceiptStore.set()`。

若 DSH 已接受请求、OctoAgent 尚未写入 Receipt 就崩溃，重试仍会重复入队。

**修改：** 入队前持久化 pending 占位；重启后通过 DSH 状态查询 /
对账；增加"DSH 已接受、Receipt 落盘前 SIGKILL"故障注入测试。若无法做到
exactly-once，必须明确真实语义。

### P1-05：消息列表路由虽已修复，仍需真实多 Workspace E2E

`getRuntimeSessionInfo()` 已按 Mapping Directory
读取，代码方向正确。需要用真实 DSH 验证两个 Workspace 的 List / Info /
Rename / Export / Share 不串用。

### P1-06：Session CRUD 能力仍不完整

Delete、Archive、Pin、Reorder、Share
Preview、Shell、Init、Summarize、Todo、Children、Diff 等仍有不支持路径。

**修改：** 建立 Capability Matrix，区分 native / overlay /
unsupported，并保持 Hono / Effect 双后端一致。

### P1-07：Agent Persona 不等于完整 DSH Agent Preset

当前 Model Bridge 目标是注入 OctoAgent Prompt / Memory / Skills，但 DSH
内部 Preset 仍为 Profile
默认值，工具策略和内置模板不一定一致。`buildRuntimeContext()` 也没有应用
`Agent.model` 偏好。

**修改：** 明确 Persona 注入和原生 Preset 的语义边界；验证 Agent
工具、模型和权限偏好是否真正生效。

### P1-08：Node / DSH 资源软链接及重复打包风险

`stage-runtime-resources.ts` 使用 `cpSync(nodeSource, ...)`，没有先
resolve Node symlink。若 `/usr/local/bin/node` 是 Homebrew
链接，复制后可能指向构建机 Cellar 路径。

`electron-builder.config.ts` 的 `files` 包含
`resources/**/*`，`extraResources` 又复制 dsh / node /
manifest，需确认是否重复进入 app.asar 和外部 Resources。

**修改：** `realpathSync()` 后复制 Node；验证 DSH node_modules
软链接；排除 app.asar 重复资源；在干净 macOS x64 环境中执行真实 Runtime
Smoke。

### P1-09：当前 HEAD 缺少完整回归证据

-   最新提交说明称 `test/runtime 151 用例 0 fail / 555 assertions`。
-   `PHASE9_REPORT.md` 记录的 `150 pass / 8 skip` 对应旧 HEAD
    `d8a359b12`。
-   最新 HEAD 未取得 GitHub Actions Push Runs。
-   最新 HEAD 未取得 Commit Status Checks。
-   Electron UI E2E 仍未完成"选择模型 → 输入 → 真实回答"自动化。

**修改：** 当前 HEAD 完整构建、分块回归、Typecheck、Runtime / Server /
Desktop 测试全部绑定 SHA、命令、退出码、JUnit 和日志路径。

### P1-10：8 小时 Soak 的 RSS 明显增长

阶段报告记录 480 分钟、74,049 turn、0 失败、493 次 Runtime 重启，峰值
RSS 约 1.25 GB；20 分钟 Soak 峰值约 491 MB。

测试同时生成约 76 GB fetch-debug 临时日志，可能影响宿主侧内存和 I/O。

**修改：** 关闭不必要的 fetch-debug，分开测量
DSH、Sidecar、Bridge、Projection Cache，复测 8 小时 RSS 曲线。

## 五、其他 P1 复核结果

  -----------------------------------------------------------------------
  问题                                状态
  ----------------------------------- -----------------------------------
  Workspace Session List / Info 路由  已整改，建议补真实多 Workspace E2E

  审批跨 Workspace 取消               已整改，dispose 按自身 Session 过滤

  LRU 回收活跃 Runtime                基本整改，Auto Continue 仍需标记
                                      Busy

  Attempt Fence 必填                  基本整改，但 Fail 状态机仍有缺陷

  Auto Continue 普通失败重试          基本整改，仍有崩溃重复提交窗口

  Submit Receipt 跨重启读取           已实现，崩溃窗口未解决

  User Question                       未完成，仍固定 cancelled

  Session CRUD                        未完成
  -----------------------------------------------------------------------

## 六、测试证据

  -----------------------------------------------------------------------------------------
  项目                    证据                                   判断
  ----------------------- -------------------------------------- --------------------------
  最新提交测试声明        151 pass / 0 fail / 555 assertions     提交说明声明，缺完整日志

  阶段报告历史结果        150 pass / 8 skip / 0 fail，旧 HEAD    不能当作当前 HEAD

  根构建                  历史报告 9/9                           需当前 HEAD 复跑

  8 小时 Soak             74,049 turn / 0 fail / 493 重启        有价值

  8 小时 RSS              约 1.25 GB                             开放风险

  Electron UI E2E         启动、创建、列表、打开通过；Composer   未完整通过
                          需手工选模型                           

  GitHub Actions / Status 当前 HEAD 无返回记录                   无 CI 证据
  -----------------------------------------------------------------------------------------

用户已确认的范围继续沿用：macOS x64；不要求 ARM64 /
Windows；不要求正式签名、公证、安装升级回滚；Studio
不迁移；不要求更大规模真实负载压力测试。以上豁免不代表可以忽略 DSH /
Node 的资源路径和构建闭环。

## 七、下一轮开发顺序

### 工作包 1：桌面 Runtime 资源闭环（P0）

1.  统一 manifest / runtime-env / verify 路径。
2.  stage / verify 接入 prebuild、package、release。
3.  固定 DSH / Node 版本与架构。
4.  resolve Node symlink。
5.  排除 app.asar 重复打包。
6.  干净 macOS x64 环境下启动 DSH、真实模型和工具调用。

### 工作包 2：Agent Persona 与 Schedule Permission（P0）

1.  Model Bridge 传递真实 Session ID。
2.  真实 DSH E2E 断言 Session ID / Agent。
3.  验证不同 Agent Prompt / Skills / Memory。
4.  映射 Schedule headless Permission，无法等价时 fail closed。
5.  User Question 接入或明确不支持。

### 工作包 3：长程任务验收（P0）

1.  关键步骤默认强制 Verification。
2.  副作用步骤禁止 `verify:false`。
3.  Verification 需要真实证据。
4.  Plan accepted 不允许模型自报。
5.  修复 TaskPlan.fail 状态机与 Fence。

### 工作包 4：幂等和 Runtime 生命周期（P1）

1.  Submit Receipt 先占位后入队。
2.  Auto Continue 使用稳定 Idempotency Key。
3.  增加 crash-gap 故障注入。
4.  Auto Continue 标记 Runtime Busy。
5.  增加 Session 级活动计数。

### 工作包 5：消息分页与产品兼容（P1）

1.  事件游标分页，移除 100k 上限。
2.  建立 Session Capability Matrix。
3.  验证 Hono / Effect 双后端一致性。

### 工作包 6：最新 HEAD 完整回归

1.  根构建和 Typecheck。
2.  Runtime / Server / Desktop 分块回归。
3.  Agent Persona 真实 E2E。
4.  Electron 随包资源 Smoke。
5.  Task Plan 和 Submit Receipt 故障注入。
6.  8 小时 RSS 复测。
7.  更新 PHASE9_REPORT、RELEASE_CHECKLIST、RISK_REGISTER、DECISIONS
    和任务书。

## 八、最终评审结论

**第六轮综合完成度约 81%，较第五轮提升约 3 个百分点。**

本轮已推进 Runtime 资源暂存、Fence、Auto Continue、Submit
Receipt、Workspace 路由、审批隔离和 Agent Persona 等重要能力。

但仍有三个核心阻塞： 1. 桌面 DSH 资源路径和构建链未闭环。 2. 长程任务
Verification 仍可绕过或自我声明。 3. Agent Persona 请求没有传递 Session
ID，Schedule headless Permission 仍未映射。

建议当前分支继续独立演进，不合并 `dev`。优先关闭 P0，再关闭 P1，并在最新
HEAD 完成可复核的完整回归后再做最终验收。

## 九、参考代码与文档

### 最新提交

-   [HEAD
    b18a4b0a](https://github.com/MyHeavenDyf/UXAI/commit/b18a4b0aaae8f6b5c4cc9a282e2d4d1b09d8b26e)
-   [第五轮基线到第六轮 HEAD
    比较](https://github.com/MyHeavenDyf/UXAI/compare/5a95d6f2e15f3f675a6b367853510edf6a0148bd...b18a4b0aaae8f6b5c4cc9a282e2d4d1b09d8b26e)

### 重点代码

-   [Stage Runtime
    Resources](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/scripts/stage-runtime-resources.ts)
-   [Verify Runtime
    Resources](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/scripts/verify-runtime-resources.ts)
-   [Electron Builder
    Config](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/electron-builder.config.ts)
-   [Desktop Runtime
    Env](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/src/main/runtime-env.ts)
-   [Desktop
    Prebuild](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/scripts/prebuild.ts)
-   [Desktop Package
    Scripts](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/package.json)
-   [Runtime Model
    Bridge](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/model-bridge.ts)
-   [DSH Model Bridge
    Plugin](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/octo-model-bridge/index.js)
-   [Runtime
    Context](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/context.ts)
-   [Task
    Plan](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/task-plan.ts)
-   [Task Bridge
    Plugin](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/octo-task-bridge/index.js)
-   [Submit
    Receipt](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/submit-receipt.ts)
-   [Schedule
    Worker](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/schedule/worker.ts)
-   [Runtime Session
    View](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/session-view.ts)

### 测试和文档

-   [Task Plan
    Tests](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/test/runtime/task-plan.test.ts)
-   [Submit Receipt
    Tests](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/test/runtime/submit-receipt.test.ts)
-   [Prompt Async
    Tests](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/test/runtime/prompt-async.test.ts)
-   [Phase 9
    Report](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/PHASE9_REPORT.md)
-   [Risk
    Register](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/RISK_REGISTER.md)
-   [Decision
    Log](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/DECISIONS.md)
-   [Release
    Checklist](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md)
