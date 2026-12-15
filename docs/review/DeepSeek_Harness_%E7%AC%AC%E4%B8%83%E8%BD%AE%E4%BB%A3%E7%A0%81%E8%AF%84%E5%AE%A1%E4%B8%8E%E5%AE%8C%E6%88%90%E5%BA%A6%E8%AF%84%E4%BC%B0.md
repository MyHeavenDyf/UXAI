# OctoAgent DeepSeek Harness 第七轮代码评审与完成度评估

-   日期：2026-12-15
-   仓库：MyHeavenDyf/UXAI
-   分支：`exp/harness-base-switch`
-   最新
    HEAD：[`7cf3b8285d414fcee89c6de6482441d4fbae9c87`](https://github.com/MyHeavenDyf/UXAI/commit/7cf3b8285d414fcee89c6de6482441d4fbae9c87)
-   上轮评审 HEAD：`b18a4b0aaae8f6b5c4cc9a282e2d4d1b09d8b26e`
-   本轮增量：42 commits，84 个文件，新增 13,367 行，删除 360 行
-   **综合完成度：约 94%**
-   **结论：macOS x64 范围内有条件通过；仍有中风险和发布前事项。**

## 一、完成度结论

第六轮的 81% 已过时。本轮分支从 `b18a4b0a` 推进到 `7cf3b828`，共 42
个提交。新增内容不只是文档，已补齐资源打包、Agent Persona、Schedule
权限、Question Dock、Task Verification、Submit
Receipt、消息分页、Session CRUD 和最终验收。

  ------------------------------------------------------------------------------------------
  维度                          第六轮                 本轮 结论
  --------------- -------------------- -------------------- --------------------------------
  DSH / Node                       70%                  98% manifest、构建链、随包验证闭环
  资源交付                                                  

  Agent Persona /                  80%                  93% sessionId、headless
  Schedule                                                  policy、Question 已接入；顶层
                                                            preset 限制已签收

  长程任务 /                       84%                  95% 默认验证、证据字段、Fence 和
  Verification                                              Fail 状态机完善

  Session / 分页                   83%                  96% 100k+
  / CRUD                                                    分页、overlay、能力矩阵和双
                                                            Workspace 测试

  Submit Receipt                   80%                  97% pending 占位、跨进程互斥、稳定
  / Auto Continue                                           key、busy 保护

  Electron / 产品                  70%                  98% 随包 DSH、真实 provider UI
  E2E                                                       E2E、回滚模式验证

  测试 / 发布验收                  50%                  90% 构建、类型检查、runtime、UI
                                                            E2E、8h soak 完成
  ------------------------------------------------------------------------------------------

**综合完成度约 94%。**
这是按原任务阶段、缺陷关闭情况和验收证据综合评估，不是按代码行数计算。剩余约
6% 主要是长会话恢复内存、pending receipt
对账、真实用户数据迁移演练、部分明确不支持的 API 和发布文档收口。

## 二、上一轮 P0 / P1 复核

### P0

  ---------------------------------------------------------------------------------
  上轮问题                当前状态                依据
  ----------------------- ----------------------- ---------------------------------
  DSH manifest 与 Runtime 已修复                  `runtime-env.ts` 优先读取
  查找路径不一致                                  manifest 中的 `dsh.bin` /
                                                  `node.bin`

  stage / verify 未接入   已修复                  prebuild、release、package
  package / release                               接入；新增 packaged runtime
                                                  verifier

  Model Bridge 未传       已修复                  `octo-model-bridge/index.js` 传递
  sessionId                                       `options.sessionId`；报告有真实
                                                  provider Persona 验证

  Verification            基本修复                默认 verify、sideEffect 禁止
  可省略或自报                                    verify:false、证据字段和 Fail
                                                  状态机

  Schedule headless       已修复                  Schedule 传递
  Permission 未映射                               permission；Approval
                                                  使用冻结规则，未明确允许则拒绝
  ---------------------------------------------------------------------------------

### P1

  -------------------------------------------------------------------------------
  上轮问题                当前状态                依据
  ----------------------- ----------------------- -------------------------------
  TaskPlan.fail           已修复                  要求 running、Fence 存在且匹配
  缺少状态检查                                    

  消息分页 100k 截断      已修复                  5,000 条分页；100,050 事件测试

  Auto Continue 无稳定    已修复                  `auto-continue:<planId>`
  key                                             

  Auto Continue 未标记    已修复                  提交期间 busy 保护
  Runtime Busy                                    

  Submit Receipt enqueue  基本修复                pending
  后落盘窗口                                      占位先写入，未知状态不重试

  Session CRUD 能力矩阵   基本完成                native / overlay / unsupported
                                                  矩阵

  User Question 固定      已修复                  新增 runtime Question
  cancelled                                       服务和产品 Question Dock 集成

  Agent 顶层 preset       显式签收                D-093，上游 SDK 尚无会话创建
  不等价                                          preset 参数

  Node symlink / 重复打包 已修复并验证            realpath 复制；app.asar
                                                  未重复包含 DSH

  最新 HEAD 回归证据不足  基本补齐                FINAL_ACCEPTANCE、TEST_REPORT
                                                  提供构建、E2E、Soak 数据

  8h RSS 增长             未关闭，降级为中风险    Host 稳定；DSH
                                                  重启峰值随历史增长
  -------------------------------------------------------------------------------

## 三、重点代码评审

### 3.1 DSH / Node 随包资源：通过

涉及： - `packages/desktop/src/main/runtime-env.ts` -
`packages/desktop/scripts/stage-runtime-resources.ts` -
`packages/desktop/scripts/verify-runtime-resources.ts` -
`packages/desktop/scripts/verify-packaged-runtime.mjs` -
`packages/desktop/scripts/prebuild.ts` -
`packages/desktop/scripts/release.ts` -
`packages/desktop/electron-builder.config.ts`

本轮修复 manifest 路径不一致，Runtime Env 优先按 manifest
定位资源；stage 脚本先 realpath Node，校验 DSH / Node
版本、架构和插件，并把许可文件一起暂存。构建链已接入 stage /
verify，新增打包后验证脚本。

验收记录： - `.app` 约 1.6 GB；zip 约 573 MB；DMG 约 733 MB。 - 随包
Node 24.19.0 启动随包 DSH 0.2.2-rc.5。 - `verify-packaged-runtime.mjs`
输出 `ok:true`。 - Health 通过；缺少 token 返回 401。 - 8
个插件和许可证资产存在。 - app.asar 约 246 MB，未重复包含 DSH。 - 从 DMG
复制出的 `.app` 可直接启动。 - `OPENCODE_RUNTIME=in-tree`
回滚模式可启动，DSH Sidecar 不启动。

**结论：上轮 P0-01 / P0-02 关闭。** Runtime
体积较大，但属于已确认接受的范围。

### 3.2 Agent Persona / Schedule Permission / Question：基本通过

涉及： - `packages/octo-model-bridge/index.js` -
`packages/opencode/src/runtime/model-bridge.ts` -
`packages/opencode/src/runtime/context.ts` -
`packages/opencode/src/runtime/entry.ts` -
`packages/opencode/src/runtime/approval.ts` -
`packages/opencode/src/runtime/question.ts` -
`packages/opencode/src/schedule/worker.ts`

Model Bridge 已传递 `options.sessionId`，服务端通过 Session Mapping 解析
Agent，注入 Agent
Prompt、Environment、Instructions、Memory、Skills。Schedule 已传递
`row.permission`，后台运行注册 headless policy；规则明确 allow
才允许，其余拒绝，不等待 UI。Question 请求转发到产品 Question Service。

报告记录真实 provider 验证：`octo_design` 和 `octo_insight` 各自注入
Persona，且没有串用。

**保留 R-53：** DSH SDK 的 client→server 协议没有会话创建时选择 preset
的能力。顶层交互会话仍使用 Profile 默认 preset；OctoAgent Persona
已注入，但 DSH 原生 preset 工具集不完全等价。委派 preset 的 Persona
和工具策略已对齐。该限制已由 D-093 显式签收，不能再算作未关闭
P0，但必须保留产品说明。

### 3.3 Task Plan Verification / Fence：基本通过

涉及： - `packages/opencode/src/runtime/task-plan.ts` -
`packages/octo-task-bridge/index.js` -
`packages/opencode/test/runtime/task-plan.test.ts`

本轮已实现： - Step 默认 `verify: true`。 - `sideEffect: true` 禁止显式
`verify: false`。 - Complete 需要 verdict。 - command/test 类型要求
command 和 exitCode 0；manual/external 至少需要 detail 或 evidence。 -
Fail 需要 running 状态和当前 Fence。 - 迟到 Fail 不得覆盖 succeeded。

**残余改进：** `verificationHasEvidence()` 对 manual / external
仍接受任意非空 detail；command 和 exitCode
也是调用方提供，没有与受信任执行日志强绑定。因此对普通开发任务已形成阶段性保护，但发布、删除、外部提交、生产变更等高风险操作，建议改为由受信任验证工具生成
evidenceId / runId / artifactRef，并将其绑定 Step 和 Fence。

### 3.4 Submit Receipt / Auto Continue：基本通过

涉及： - `packages/opencode/src/runtime/submit-receipt.ts` -
`packages/opencode/src/runtime/adapter.ts` -
`packages/opencode/src/runtime/service.ts`

本轮先用 SQLite IMMEDIATE 事务插入 pending 占位；相同 session + key
只有一个进程能首次占位；相同 key 不同 payload hash 返回
conflict；pending 不自动 TTL 清理；Auto Continue 使用稳定
key，执行期间标记 Runtime Busy。

**重要语义：这是 at-most-once，不是 exactly-once。** 如果 DSH
已接受请求而 Host 在写入 committed Receipt 前崩溃，数据库保留
pending。系统选择不自动重试以避免重复执行，但 pending 可能长期不确定。

建议后续增加 pending reconciliation：查询 DSH Session
Events；确认已入队则补写
committed；能证明未入队才允许重试；无法证明则继续保留 pending
并提供可见恢复路径。不得盲目清除 pending。

### 3.5 Session / Message Pagination / CRUD：基本通过

涉及： - `packages/opencode/src/runtime/session-view.ts` -
`packages/opencode/src/runtime/read-model.ts` -
`packages/opencode/src/runtime/capability.ts` -
`packages/opencode/src/runtime/session-meta.ts` -
`packages/opencode/test/runtime/two-workspaces.integration.test.ts`

全量事件改为每页 5,000 条，100,050 事件测试通过。消息分页使用投影
`lastSeq` 的尾窗口读取。元数据 overlay 支持 pin / archive / reorder
等产品状态。

双 Workspace 测试覆盖： - 两个 Workspace 使用不同 DSH Runtime PID。 -
Session List / Info 隔离。 - Rename 不影响另一 Workspace。 - Export /
Import 内容不串。 - Share 上传包只包含对应 Workspace 的会话内容。

能力矩阵中仍明确
unsupported：unshare、sharePreview、init、summarize、shell、update.permission；diff
当前是 overlay-empty，因为 DSH 没有文件快照。

**结论：** 上轮分页和 Session CRUD 的主要 P1 基本关闭。剩余 501
属于已披露边界，但 UI 必须明确提示，不能把 unsupported 或空 diff
误显示成成功。

## 四、最新验收证据

### 4.1 构建与类型检查

  项目                        结果
  --------------------------- ----------------------------------------------
  根构建                      `bun turbo build --continue`，9/9 successful
  opencode typecheck          通过
  app typecheck               通过
  desktop typecheck           通过
  packaged runtime verifier   `ok:true`
  packaged in-tree rollback   通过

### 4.2 Runtime 测试

  项目                                                      结果
  ---------------- ---------------------------------------------
  `test/runtime`                      165 pass / 8 skip / 0 fail
  断言                                                       647
  真实 DSH                                                已启用
  Tool Bridge        4 个用例需 `OCTO_TOOL_BRIDGE_TEST=1` 才执行

8 个 skip 仍需保留具体原因，不能当作 pass。

### 4.3 分块回归

报告记录 43 块 / 3,549 用例 / 132 失败；基线为 3,441 用例 / 138
失败。报告未发现可归因于本分支的确定性新增失败。`server` 257 用例 / 12
fail，与基线相同；`runtime` 181/0、`schedule` 30/0、`question` 20/0。

`snapshot` 块基线和本轮都被 Bun/JUnit SIGILL 中断，无有效数据；`agent`
块并行运行有偶发 SIGILL，单独复跑与基线一致。

**不能写成全仓 3,549 用例全部通过。**
正确说法是：与基线对比未发现确定性新增失败，但现存失败和环境异常仍需如实披露。

### 4.4 Electron UI E2E

真实 Electron + 随包资源 + 真实 provider，12/12 PASS： - 应用启动、隔离
Workspace、renderer/server 连接。 - 创建 Session、列表展示、打开会话。 -
Composer 正常。 - Prompt 被接受，真实 Assistant 回答提交并显示。 -
回答不重复，刷新后历史保留。

模型：`volcengine/deepseek-v4.1-flash`。测试在隔离环境执行，不读写真实用户
DB / 会话。

这是本轮最重要的产品级验收证据。

### 4.5 8 小时 Soak

``` json
{
  "minutes": 480,
  "turns": 77790,
  "failures": 0,
  "restarts": 518,
  "peakRssKb": 1448168
}
```

物理内存 footprint： - Host 最后完整小时 / 第一完整小时中位数：412.1 /
363.3 = 1.134，通过（阈值 1.2）。 - DSH 重启峰值 / 中位数：753.2 / 577.0
= 1.305，未通过（阈值 1.25）。 - 前 10 次 / 后 10 次 DSH
重启峰值均值：365.9 MB → 674.6 MB，增长 84%。

报告判断 Host 无持续泄漏；DSH 重启峰值增长来自恢复时装载累计会话历史。

**R-56 应保持"中风险、未关闭"，不能写成 soak 全面通过。** 后续需验证
compaction/checkpoint、会话轮转/归档，并在真实工作负载下复测。

------------------------------------------------------------------------

## 五、剩余风险与发布前事项

  ---------------------------------------------------------------------------------------------------------
  风险                 级别              当前状态          后续动作
  -------------------- ----------------- ----------------- ------------------------------------------------
  R-56                 中                未关闭            compaction/checkpoint、轮转/归档、真实负载复测
  长会话恢复内存增长                                       

  R-58                 中                hdiutil           固定构建环境或修复 dmg-builder
  electron-builder DMG                   workaround        

  R-59 第三方许可      低                已缓解            对外分发前法务复核

  R-60                 低                开放              增加产品级密钥脱敏
  会话日志敏感信息                                         

  Pending Receipt 对账 中低              at-most-once      增加 pending reconciliation

  Verification         中低              基本可用          高风险步骤使用受信任 evidenceId
  证据可信度                                               

  真实用户数据迁移     发布前            未执行            真实数据副本只读演练

  Session unsupported  已披露限制        部分 501          UI 提示清楚，禁止假成功
  API                                                      
  ---------------------------------------------------------------------------------------------------------

### 5.1 真实数据迁移演练

本轮只使用隔离数据库和夹具，没有读写真实用户数据库。正式灰度前仍需在真实数据副本执行只读演练，覆盖历史会话、长会话、图片和非图片附件、迁移失败恢复、in-tree
/ DSH 回滚数据一致性。

### 5.2 发布清单文档不一致

`FINAL_ACCEPTANCE.md` 声明阶段 0--9 在 macOS x64 范围内满足验收条件，但
`RELEASE_CHECKLIST.md` 开头仍有大量未勾选项，包括 ARM64 /
Windows、签名公证、回滚和数据迁移。

应把清单状态统一为： - 已通过； - 用户豁免 / 不在本阶段范围； - 未完成 /
正式发布前必须完成。

让 FINAL_ACCEPTANCE、TEST_REPORT、RELEASE_CHECKLIST、RISK_REGISTER
状态一致，避免"最终验收通过"和"发布检查未完成"产生歧义。

------------------------------------------------------------------------

## 六、建议下一步

不建议再扩展大规模新功能，进入稳定性收尾：

### 工作包 A：R-56 长会话恢复性能（P1）

1.  建立 1k / 10k / 25k / 50k turns 恢复基准。
2.  记录 DSH 启动、事件 replay、Session resume 耗时和内存。
3.  验证 compaction / checkpoint 是否降低恢复峰值。
4.  设计长会话轮转 / 归档。
5.  真实 provider 下复测。

验收：恢复峰值不再随历史长度明显增长；达到 1.25
倍判据，或由产品明确接受并设定监控阈值。

### 工作包 B：Pending Receipt 对账（P1）

1.  查询 DSH Session Events。
2.  已入队则补写 committed Receipt。
3.  能证明未入队才允许重试。
4.  不确定时保留 pending。
5.  增加进程崩溃故障注入。

### 工作包 C：Verification 可信证据（P1）

1.  高风险步骤由受信任工具生成 evidenceId / runId。
2.  将命令、退出码、报告与 Step / Fence 关联。
3.  防止模型只填 detail 就声明发布验收通过。
4.  手工验证需要明确人工签收。

### 工作包 D：发布文档和真实数据演练（P1）

1.  统一四份验收文档。
2.  真实数据副本只读迁移演练。
3.  验证图片、附件和长会话。
4.  演练 in-tree 回滚。
5.  对外分发前复核许可证。

------------------------------------------------------------------------

## 七、最终评审意见

**当前是否可以认为迁移完成？**

在用户确认的 macOS x64 范围内，核心 DeepSeek Harness
底座切换已基本完成，建议**有条件通过**。

依据： - DSH 成为默认 Runtime，in-tree 有显式回滚开关。 - 随包 DSH /
Node 资源闭环完成，packaged Runtime 实际可启动。 - 真实 provider
Electron UI E2E 12/12 通过。 - Runtime 专项 165 pass / 8 skip / 0
fail。 - 双 Workspace 隔离、Schedule Permission、Question Dock、Session
Mapping、消息分页、Submit Receipt、Task Plan 已有主要路径覆盖。 - 8 小时
Soak 77,790 turn、0 失败。

**为什么不是 100%？** 1. R-56 长会话恢复内存峰值超预设阈值。 2. Submit
Receipt pending 是 at-most-once，不是 exactly-once，pending 对账可增强。
3. 高风险 Verification 证据还可与受信任执行记录强绑定。 4.
真实用户数据迁移演练未执行。 5. 部分 Session API 明确 unsupported。 6.
分块测试仍有 132 个基线同源或环境性失败，不能声称全量全通过。 7. DMG
使用 hdiutil 生成，electron-builder 标准 DMG 步骤仍有环境问题。

**最终建议：** - 完成度：**约 94%**。 -
当前结论：**有条件通过，不应表述为所有风险均已关闭**。 - 当前分支可作为
macOS x64 候选交付版本。 - 不需要推倒重做 Harness
架构，也不建议增加无关新功能。 - 后续集中处理 R-56、pending receipt
对账、真实数据迁移演练和文档状态统一。 - 按既定决策继续
`exp/harness-base-switch` 独立演进；不合并 `dev`、不打
tag、不正式发布，除非用户另行授权。

------------------------------------------------------------------------

## 八、参考代码与文档

### 分支和提交

-   [最新 HEAD
    7cf3b828](https://github.com/MyHeavenDyf/UXAI/commit/7cf3b8285d414fcee89c6de6482441d4fbae9c87)
-   [上轮 HEAD
    b18a4b0a](https://github.com/MyHeavenDyf/UXAI/commit/b18a4b0aaae8f6b5c4cc9a282e2d4d1b09d8b26e)
-   [本轮 42
    个提交比较](https://github.com/MyHeavenDyf/UXAI/compare/b18a4b0aaae8f6b5c4cc9a282e2d4d1b09d8b26e...7cf3b8285d414fcee89c6de6482441d4fbae9c87)

### 重点代码

-   [Runtime
    Env](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/src/main/runtime-env.ts)
-   [Stage Runtime
    Resources](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/scripts/stage-runtime-resources.ts)
-   [Packaged Runtime
    Verifier](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/desktop/scripts/verify-packaged-runtime.mjs)
-   [Model Bridge
    Plugin](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/octo-model-bridge/index.js)
-   [Runtime Model
    Bridge](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/model-bridge.ts)
-   [Task
    Plan](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/task-plan.ts)
-   [Submit
    Receipt](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/submit-receipt.ts)
-   [Runtime
    Question](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/question.ts)
-   [Capability
    Matrix](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/capability.ts)
-   [Session
    View](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/packages/opencode/src/runtime/session-view.ts)

### 验收文档

-   [FINAL_ACCEPTANCE.md](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/FINAL_ACCEPTANCE.md)
-   [TEST_REPORT.md](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/TEST_REPORT.md)
-   [PHASE9_REPORT.md](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/PHASE9_REPORT.md)
-   [RISK_REGISTER.md](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/RISK_REGISTER.md)
-   [RELEASE_CHECKLIST.md](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/RELEASE_CHECKLIST.md)
-   [DECISIONS.md](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/DECISIONS.md)
-   [ROLLBACK.md](https://github.com/MyHeavenDyf/UXAI/blob/exp/harness-base-switch/docs/goal/deepseek-harness-migration/ROLLBACK.md)
