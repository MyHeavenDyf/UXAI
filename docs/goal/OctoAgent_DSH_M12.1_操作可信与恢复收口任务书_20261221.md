# OctoAgent DSH M12.1 任务书：操作可信、恢复正确与验证可复现

| 项目 | 内容 |
|---|---|
| 日期 | 2026-12-21 |
| 仓库 / 分支 | `MyHeavenDyf/UXAI` / `exp/harness-base-switch` |
| 起点 HEAD | `6c3bee91f`（M12 两提交 `3149687ef` + `6c3bee91f`） |
| 输入评审 | ① 增量评审 `~/Downloads/OctoAgent_DSH_M12_增量评审与下一步方向_6c3bee91f.md`（下称"增量评审"）；② 本轮主代理评审（2026-12-21，含实跑验证，下称"本轮评审"）；③ M12 任务书 `docs/goal/OctoAgent_DSH_M12_工作台操作正确性与安全收口任务书_20261221.md` |
| 范围 | 工作台选择与签收一致性、时间线增量、Board 确认/补偿/恢复、停止与续跑语义、导出与标题、验证可复现与账本 |
| 不做的事 | M11-D 全阶段（soak、DMG/签名/Windows、CI 实跑、脱敏副本、真实 provider、最终重签）；M11-A-7 正式集成（不合入 dev、不推送、不打 tag、不发布、不签名）；D-R165-1；四栏布局重排（R-168）；语音/插件市场；M13 产品化项（见 §10） |
| 证据标记 | ✅ 本轮主代理亲自核验（命令/行号可复现）｜◻ 读码给行号，未逐条复现｜▲ 待实机/真实 DSH 验证 |
| 纪律 | 先红后绿（先写复现测试再改）；不删测试、不降断言、不把 skip 当通过；未满足 DoD 不得宣称 DONE；账本四向核对随做随清 |
| 路径约定 | 行号相对仓库根，如 `packages/app/octoapp/components/agent-task-center/agent-instances-entry.tsx:551` |

---

## 0. 输入结论摘要

1. **增量评审的 5 条 P1 全部成立**，本轮逐条读码复核（§1）。P1-01（列表外计划可展示却无版本签收）与 P1-03（force 先释放后校验）是 M12 新引入的路径缺陷；P1-04 的三个故障窗口中，"本地完成后、登记补偿前退出"与"回包丢失后 revision 未同步"是 M12-2-3 补偿机制的固有缺口；P1-05 与本轮评审的独立发现重叠。
2. **本轮评审补充 8 条**（§2）：单 Agent 时间线"空闲即停滞"（增量评审未覆盖）、停止语义未达成、真实 DSH 工具面测试已红、CI turbo 任务缺失（增量评审已指出，本轮 dry-run 证实）、账本与版本基线漂移、ZIP 清单覆盖源文件、`TaskPlan.run` 死路径、桌面实机回归面。
3. **增量评审有 4 处表述需要修正**（§3）：合入闸门与用户既有裁决重复、"默认切换 DSH"定义不清、优先级与合入挂钩、CI 缺口可由 dry-run 直接结论。
4. 本轮实跑复核了 M12 台账的全部数字（typecheck、三组测试、app 全量），**全部一致**；唯一新增的失败是真实 DSH 0.3 工具面测试。
5. M12.1 的目标不是加功能，而是让三条用户可感知的承诺成立：**看到的就是要签的**、**确认过的不会被后台改写**、**停止的不会被自动拉起**。

## 1. 增量评审逐条核验

| 编号 | 结论 | 核验依据 | 补充 / 修正 |
|---|---|---|---|
| P1-01 列表外计划能展示却可能无版本签收 | 成立 ◻ | `approve` 只查 `plans()?.items`（agent-instances-entry.tsx:551-553），展示用 `planItems()`（:231-236）；`versionsOf([])` 返回 undefined（:534-536）；请求省略 `files`（runtime-composition.ts:434）；服务端对 undefined 返回空（approve-version.ts:18）；`approveStep` 不校验文件清单（task-plan.ts:1453-1476）；成功后只 `plansResource.refetch()`（:568），按 ID 的详情不刷新 | 增量评审的"最小验证"为提取函数级，本轮未复现；读码链路完整成立。补充：`explicitPlanKey` 不区分计划是否已在列表内（:222-226），每次选中计划都会按 ID 额外请求一次 |
| P1-02 切换 Agent 后预览与计划仍属上一个对象 | 成立 ◻ | 步骤入口写 planId/stepId 且只在未选中时选实例（:126-141）；拓扑切换只 `setSelected`（:884-887）；Inspector `matchPlan` 取首个匹配步骤、不看 planId/stepId（agent-inspector.tsx:51-65）；Usage 汇总传入的全部计划（agent-usage.tsx:240）；预览/UI 检查/版本/下载在 await 后直接写状态，无代次校验（:577-689） | 补充：清理函数不含 `timelineNext/extraEvents`（:173-186），要等新 trace 落地才复位（:479-486），其间轮询可能用旧游标请求新会话 |
| P1-03 强制续跑先释放 Board 再判断 | 成立 ◻ | `forceBoardStep` 先 `release` 再 `withBoardWrite(forceStep)`（plan-board.ts:608-631）；`forceStep` 才校验 `resumeBlocked`/授权过期/`needsDisposition`（task-plan.ts:1415-1432）；远端返回 undefined 仍继续（plan-board.ts:625-630）；无效转换未回读（:626-629） | 两套路由都走该适配器（agent-tasks.ts:383-392、httpapi/handlers/agent-tasks.ts:212-222） |
| P1-04 补偿仍可能失效 | 成立 ◻ | 先提交本地再写 pending（plan-board.ts:316-345 等 6 处）；恢复扫描只取最新 200 条并按 pending/running 过滤（:642-646）；重放对"已满足"直接清记录、不同步 revision（:146-159）；claim 用本地 revision（:263-278），控制面在 CAS 失配时只回读并抛错（control.ts:400-410）；读合并不回写（:729-785） | 补充：读合并不回写意味着 revision 不会被 UI 轮询修正，claim 会持续因 stale revision 失败 |
| P1-05 合并时间线追平后不再刷新 | 成立 ◻ | 增量读取跳过 `hasMore=false` 的源（:332-389）；轮询与 SSE 回调都要求"有更多历史或有错误"（:448-462） | 与本轮评审独立发现一致 |

## 2. 本轮评审补充发现

| 编号 | 问题 | 位置 | 严重度 | 证据 |
|---|---|---|---|---|
| N-01 | 单 Agent 时间线把"没有新事件"判为"游标停滞"，2 秒后停止轮询与 SSE 刷新 | agent-instances-entry.tsx:704-732；session-view.ts:1436-1453 | P0 | ◻ 读码；服务端无事件时 `nextFromSeq = fromSeq` |
| N-02 | 停止的工作区会被 sweep 复活：board 恢复扫描 `readTasks → getRuntime → startRuntime` 拉起子进程并清掉停止标记；任何隐式读同样清标记 | service.ts:150-185、307-310、801-839、1396-1408；plan-board.ts:638-672 | P1 | ◻ 读码；▲ 未做长时实机验证 |
| N-03 | 真实 DSH 工具面测试因 M12-2-1 变红 | service.integration.test.ts:291-312；profile.ts:192-199 | P1 | ✅ 实跑 0 pass / 1 fail（DSH 0.3.0-rc.2） |
| N-04 | CI unit job 缺 turbo 任务声明 | .github/workflows/test.yml:86；turbo.json | P1 | ✅ `turbo run test:octoapp:ci --dry` 报 `Could not find task` |
| N-05 | 账本与版本基线漂移 | m11/README.md:357-367 与 :395-417；m12/README.md（"未提交"）；README.md:5-7（0.2.2-rc.5，而代码/CI 为 0.3.0-rc.2） | P1 | ✅ 读文件；stage-runtime-resources.ts:88、test.yml:243/256 |
| N-06 | ZIP 导出固定写 `manifest.json`，与同名源文件冲突（后者被覆盖） | agent-instances-entry.tsx:623-653；deliverable-zip.ts | P2 | ◻ 读码（增量评审同） |
| N-07 | `TaskPlan.run` 仅测试调用（死路径） | task-plan.ts:1599-1633 | P2 | ✅ 全仓 grep 仅 task-plan.test.ts 7 处 |
| N-08 | 桌面收紧后的实机回归面：TLS 全局关闭已删、`open-path` 限根、`mcp-config-write`/`html-to-pdf` 未限制 | ipc.ts:46-48、679-681、1741、1772 | P2 | ◻ 读码；▲ 待实机 |

## 3. 增量评审中需要修正的表述

| 表述 | 问题 | 修正口径 |
|---|---|---|
| "暂缓合入 dev" | 用户 2026-12-20 已裁决 M11-A-7 不执行；M12 任务书 §1.2 已把同类表述判为"重复设闸会误导" | 改为"维持本轮不合入（既有裁决）"；本任务书不设合入闸门 |
| "暂缓…默认切换 DSH" | 代码默认已是 DSH（`runtimeEnabled()` 仅在 `OPENCODE_RUNTIME=in-tree` 时回退）；"默认切换"指向不明 | 明确为三选一：代码默认（已是 DSH）/ 打包默认（EXPECTED_DSH=0.3.0-rc.2）/ 用户可见默认（本轮不做）；本轮只要求补齐真实 DSH 证据 |
| "P1 表示建议合入前解决" | 优先级与合入挂钩，而合入不在范围 | 改为"P0 = 闸门 G1/G2 前必须解决；P1 = 本轮必修；P2 = 本轮应处理" |
| "未实跑，不能断言 CI 已失败或通过" | 结论边界写得对，但 dry-run 已足以定论 | 本轮已证实任务缺失（✅）；CI 实跑仍不做 |

## 4. 阶段与条目

优先级：**P0** = 操作错对象 / 越权 / 重复执行 / 静默错误；**P1** = 本轮必修；**P2** = 本轮应处理。

### M12.1-0 选择与签收一致性（P0，闸门 G1）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| 0-1 单一计划来源 | 展示、签收、刷新统一用同一份计划（`planItems()` 语义）；签收成功后同时刷新列表与按 ID 的详情；`explicitPlan` 仅在列表内不存在该 planId 时才请求 | 从真实入口打开列表外计划 B 并签收，请求体携带 B 的文件版本；签收后 B 的详情立即更新 |
| 0-2 服务端推导应签文件集 | 服务端从该步骤当前 `result.files` 推导应签集合：`passed=true` 且步骤有文件时，`files` 必须完整覆盖且摘要一致，缺一即 409；步骤无文件时保留"人工意见"签收；读取失败不得静默通过 | 缺一个文件、空映射、`files` 省略均 409；两套路由行为一致 |
| 0-3 签收绑定执行轮次 | 请求携带操作者预览时的轮次（`attempts`/最近 `fence`）；服务端比对当前轮次，不一致 409；冲突时返回变化项，前端保留意见并提示重新预览 | 同名同内容但已换轮次不得写入通过记录 |
| 0-4 切换语义 | 区分"从某计划查看执行者"与"主动切换实例"：前者保留 planId/stepId，后者清除或重新解析关联；Inspector 优先匹配指定 planId/stepId；Usage 若保留全家族汇总，标注范围 | 同实例双计划下进入 B 的步骤，详情/用量不把 A 的步骤显示为当前对象 |
| 0-5 异步写回代次 | 预览、UI 检查、版本查询、下载、签收在成功、失败、finally 三处都校验上下文代次与同类请求序号；签收与导出开始时固定工作区目录 | A→B→A、文件 1→2 逆序返回、旧请求失败四组用例下不出现"当前 B、预览 A" |

### M12.1-1 时间线增量（P0，闸门 G1）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| 1-1 单 Agent：空闲不是停滞 | "游标不推进"只在 `hasMore === true` 且读取后游标未变（续页死循环）时判定；空闲（无新事件且 `nextFromSeq` 不变）保持轮询与 SSE 刷新 | 空闲 60 秒后新事件仍自动出现；续页死循环仍会停并给重试 |
| 1-2 合并：追平后仍增量 | 分别表达"还有历史页"与"收到新事件"：SSE 按来源置脏并从该源游标取增量；在途通知合并，结束后补读一次；仅对可见且活跃的来源做低频断流兜底 | A、B 都追平后只追加 A 的事件，只读 A 且只显示一次；B 有积压时 A 也更新 |
| 1-3 切换对象复位游标 | 切换实例时立即复位 `timelineNext/hasMore/extraEvents`，不再依赖新 trace 落地 | 切换后首个请求使用新会话自己的游标 |

### M12.1-2 Board 确认与恢复（P0/P1，闸门 G2）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| 2-1 force 先校验后释放 | 抽取无副作用的确认资格检查（`resumeBlocked`/授权过期/`needsDisposition`/步骤状态），通过后才执行带 revision 的远端 release；远端无响应保留待确认；无效转换必须回读确认 | 运行中、已完成、需处置的步骤被拒时远端写调用为零；重复点击至多发放一次有效授权 |
| 2-2 预写 outbox | 本地状态变更与 `boardPending`（含 `expectedRevision`）同事务落库，远端调用放事务外；`createBoardPlan` 失败回收已建任务（已有）保留 | 提交后进程退出、远端已写但回包丢失两种注入下最终状态一致 |
| 2-3 重放同步权威 revision | "已满足"分支先回写远端 revision 再清记录；CAS 冲突先核对任务与轮次，避免把旧操作应用到新执行 | 回包丢失后下一次 claim 成功且只执行一次副作用 |
| 2-4 恢复扫描分页与预算 | 按"待恢复"条件查询或分页（不再取最新 200 条后过滤），设单次预算与公平轮转 | 超过 200 条计划时较早的待恢复计划也能被处理 |
| 2-5 deferred 上限 | 重放/恢复失败设次数上限，超限升级 needs-operator 并在 UI 可见 | 永久失败的 pending op 不再每 60 秒无限重试 |

### M12.1-3 停止与续跑语义（P1，闸门 G2）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| 3-1 sweep 跳过已停止工作区 | `recoverInterruptedPlans` / `recoverInterruptedBoardPlans` / `Dispatch.due` / `waitingPlans` 在触碰 runtime 之前先判停止标记 | 停止后 10 分钟内不再 spawn DSH 子进程（真实 DSH 长时验证） |
| 3-2 显式与隐式 start 区分 | 只有显式 start 清除停止标记；隐式读（历史/trace/usage/agent-instances）不得清标记，也不得为已停止工作区拉起子进程（或明确记为"读触发拉起"并单独计数） | 停止后打开会话只读不拉起；显式启动后恢复续跑 |
| 3-3 accepted 记录 reconcile（核验后决定） | 核验 `recoverInterruptedPlans` 是否在 `bumpRecoveryEpoch` 前 reconcile 未终态 `accepted`；若未做，补齐 | 同一计划不重复提交"继续"turn |

### M12.1-4 导出与标题（P2，闸门 G3）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| 4-1 ZIP 清单不覆盖源文件 | 入口规划时预留 `manifest.json` 名称；记录原路径→包内路径映射；解压后两份内容都可核对 | 源文件含 `manifest.json` 时两者并存且内容各自正确 |
| 4-2 标题生成真实 DSH 验证 | 同目录两次不同诉求、模型超时、无标题响应、重启恢复各测一次；回退标题先过滤 `[Workspace]:`/`[Artifact Folder]:` 前缀；记录首条回复耗时与标题额外请求数 | 真实 DSH 0.3 上标题来自模型；失败时回退标题不是路径前缀 |

### M12.1-5 工程、验证与账本（P1，闸门 G3）

| 条目 | 内容 | 退出标准 |
|---|---|---|
| 5-1 turbo 任务声明 | 在 turbo.json 增加 `@opencode-ai/app#test:octoapp:ci`（参考 `test:voice:ci`），并用 `turbo run … --dry` 校验任务图 | dry-run 通过；CI 实跑仍按用户范围不做 |
| 5-2 真实 DSH 矩阵 | 工具面测试改为断言 `team_task_*` 不可见（并保留 R-53 工具数记录）；M12 之后重跑真实 DSH 0.3 与 0.2.2 的 runtime、server 矩阵 | 真实 DSH 必测用例无新增失败、无意外 skip |
| 5-3 app 失败归因 | 27 条失败按文件归因并处理（settings-memory-list、studio、update dialog 等），给出归因表 | 全量 fail 降到个位数，或逐条豁免有证据 |
| 5-4 账本整改 | 对齐 m11 两张状态表；m12 台账按提交更新（去掉"未提交"、补登 `6c3bee91f`）；顶层 README 版本改为 0.3.0-rc.2 并注明 0.2.2 为回归基线 | 四向审计能发现故意制造的状态矛盾 |
| 5-5 死路径结论 | `TaskPlan.run`、历史会话迁移、MCP OAuth、`setWorkingDirectory`：接入口或删除 | 无"只有测试调用"的生产路径 |
| 5-6 桌面实机回归 | TLS 恢复校验、`open-path` 限根后的打开路径、`mcp-config-write`/`html-to-pdf` 的处置（D7） | 打包态冒烟按用户范围不做，登记为开放项 |

### M12.1-6 M12-3 遗留（按 D8 决定纳入范围）

| 条目 | 内容 | 建议 |
|---|---|---|
| 6-1 i18n | 15 个非中英 locale 的 `task.*`（至少 dock/card/回执/任务中心高频 key，其余显式回退 en）；`parity.test.ts` 扩展为全 key 校验 | P1，纳入本轮 |
| 6-2 定时任务可见性 | 列表不过滤或提供"全部"开关；侧栏索引改服务端按 session 反查或标注"仅最近 200 次执行" | P1，纳入本轮 |
| 6-3 DAG 定位与长列表 | 按目标索引滚动并高亮、大计划隐藏无效"显示更多"、统一边/节点可见性 | P2，转 M13 |
| 6-4 时间线有界渲染 | 产品事件段分页/虚拟化并保留阅读锚点；Inspector 的 checkpoints/toolCalls/messages 分页 | P2，转 M13 |
| 6-5 任务中心可操作入口 | 行标题进入原会话并定位计划；失败数/待处置数/待验收数直达步骤列表 | P2，转 M13（增量评审 M13-1） |
| 6-6 用量口径 | Cost 按请求/按模型分段或显式标注"按当前模型价估算"；区分零值/未知/部分数据 | P2，转 M13（增量评审 M13-3） |

## 5. 闸门

| 闸门 | 定义 |
|---|---|
| G1 操作可信 | M12.1-0、M12.1-1 全部完成；AT-01、AT-02、AT-05 通过 |
| G2 底座不变量 | M12.1-2、M12.1-3 全部完成；AT-03、AT-04、AT-06 通过 |
| G3 可复现与可维护 | M12.1-4、M12.1-5 全部完成，M12.1-6 的 P1 子项完成或明确豁免；AT-07…AT-10 通过 |
| 不设合入/发布闸门 | 用户已裁决本轮不合入、不发布 |

## 6. 验收用例

| 用例 | 操作与数据 | 通过条件 |
|---|---|---|
| AT-01 | 从真实入口打开列表外计划 B；预览 V1 后后台写 V2；分别构造缺一个文件、空映射、省略 files、换轮次 | 全部 409 或前端阻止；重新预览后签收成功；两套路由一致 |
| AT-02 | 同实例双计划；A→B→A；文件 1→2 逆序返回；旧请求失败 | 标题、执行者、文件、错误、加载态均属于当前对象 |
| AT-03 | 对运行中、已完成、需处置的步骤点"确认"；冷 Board；重复点击 | 远端写调用为零；至多一次有效授权 |
| AT-04 | 注入"提交后进程退出""远端已写但回包丢失""超过 200 条计划" | 最终状态、revision、下一次 claim 与副作用次数均正确 |
| AT-05 | 单 Agent 空闲 60 秒后追加事件；合并模式 A、B 追平后只追加 A；B 有积压时追加 A | 事件自动出现且只出现一次；只读被追加的源 |
| AT-06 | 真实 DSH：启动计划 → 显式停止 → 等待 10 分钟，其间打开会话只读 | 不 spawn 子进程；计划不被续跑；显式启动后恢复 |
| AT-07 | `turbo run test:octoapp:ci --dry`；真实 DSH 0.3/0.2.2 runtime + server | 任务图可解析；无新增失败 |
| AT-08 | 交付文件含 `manifest.json` 时导出 ZIP | 两份内容并存且各自正确 |
| AT-09 | 真实 DSH 0.3：两次不同诉求、超时、无响应、重启 | 标题来自模型；回退标题不含路径前缀 |
| AT-10 | 在账本制造一处状态矛盾 | 四向审计脚本变红 |

建议补一条贯穿 AT-01…AT-05 的桌面验收流程（增量评审 §4）：同一工作区建两个计划、复用同一 Agent，打开列表外计划 B，时间线追平后追加事件；预览 V1 时切到 A 再回 B，后台把文件改为 V2，第一次签收应被阻止；重新预览后签收，在 Board 回包前中断并重启；最终核对用户看到的计划、签收摘要、执行轮次、Board 状态与导出内容一致。

## 7. 决策点

| 编号 | 决策 | 建议 | 阻塞 |
|---|---|---|---|
| D1 | 切换实例时是否清除显式计划 | 建议清除（主动切换即退出"从计划查看"上下文），并在 UI 标明当前计划来源 | M12.1-0-4 |
| D2 | 轮次校验是否强制 | 建议对有文件的通过操作强制；无文件步骤只校验状态 | M12.1-0-3 |
| D3 | 停止标记的生命周期 | 建议进程内 + 仅显式启动清除；隐式读不拉起已停止工作区 | M12.1-3 |
| D4 | 恢复扫描预算 | 建议按待恢复条件查询 + 单次预算（如 50 条）+ 轮转 | M12.1-2-4 |
| D5 | 合并时间线兜底轮询频率 | 先做按来源增量 + SSE，兜底频率以请求计数实测确定，不预设魔法数字 | M12.1-1-2 |
| D6 | app 27 条失败是否本轮清零 | 建议本轮按文件归因并处理到个位数；剩余逐条豁免 | M12.1-5-3 |
| D7 | `mcp-config-write` / `html-to-pdf` | 建议主进程确认或白名单；若延后须登记为开放安全项 | M12.1-5-6 |
| D8 | M12-3 遗留纳入范围 | 建议 6-1/6-2 纳入本轮，6-3…6-6 转 M13 | M12.1-6 |

## 8. 建议执行顺序

1. 第一梯队（并行）：M12.1-1（时间线两处回归 + 游标复位）、M12.1-0-1/0-2（单一计划来源 + 服务端文件集），先写复现测试。
2. 第二梯队：M12.1-0-3…0-5（轮次、切换语义、代次）、M12.1-2-1（force 顺序）。
3. 第三梯队：M12.1-2-2…2-5（outbox/重放/扫描/上限）、M12.1-3（停止语义）。
4. 第四梯队：M12.1-5（turbo、真实 DSH 矩阵、账本）、M12.1-4（导出、标题）、M12.1-6（按 D8）。
5. 全程：账本随做随清；每批结束重跑 typecheck 与受影响套件。

## 9. 附录：核验记录

### 9.1 本轮实跑（✅）

| 检查 | 命令 | 结果 |
|---|---|---|
| typecheck | `packages/{opencode,app,desktop}` `bun typecheck` | 均 exit 0 |
| opencode M12 定向 | `bun test test/runtime/{m12-approve-version,task-plan,profile,m11-b3-plan-board}.test.ts test/server/agent-tasks-stop.test.ts` | 82 pass / 0 fail |
| runtime in-tree 全量 | `bun test test/runtime --timeout 600000` | 589 pass / 242 skip / 0 fail |
| app task-center | `bun test --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts ./octoapp/components/agent-task-center ./octoapp/context/submit-receipt-dispose.m10.test.ts` | 202 pass / 0 fail |
| app 全量 | 同上，路径 `./octoapp` | 2440 pass / 27 fail / 1 error |
| 真实 DSH 0.3 工具面 | `OCTO_DSH_BIN=.tmp/dsh03/…/dsh/lib/bin.js OCTO_NODE_BIN=.tmp/node24 OPENCODE_RUNTIME=dsh bun test test/runtime/service.integration.test.ts -t "exposes the essential DSH tool surface"` | **0 pass / 1 fail**（`team_task_*` 断言） |
| turbo 任务图 | `turbo run test:octoapp:ci --dry=json` | `Could not find task test:octoapp:ci in project` |
| DSH 0.3 包核验 | 读 `.tmp/dsh03`（0.3.0-rc.2）`dsh-base` / `dsh-sdk-app` / `dsh-tool-agent-team` | `session-title-llm` 由 base 插入、sdk-app 置 `disabled: true`；`tool-agent-team` 仅注册 4 个工具，任务板服务来自 `agent-team` |

说明：账本中的 `bunx --bun bun@1.3.13` 在本机已无法解析（`could not determine executable to run for package bun`），本轮改用缓存的 1.3.13 二进制直跑；真实 DSH 的 runtime/server 全量矩阵未跑。

### 9.2 行号索引（◻）

- 签收链路：`agent-instances-entry.tsx:222-236、534-545、546-576`；`runtime-composition.ts:415-439`；`approve-version.ts:14-40`；`agent-tasks.ts:404-420`；`httpapi/handlers/agent-tasks.ts:223-238`；`task-plan.ts:1453-1476`
- 选择与迟到响应：`agent-instances-entry.tsx:126-141、171-195、479-486、577-689、884-887`；`agent-inspector.tsx:51-65`；`agent-usage.tsx:240`
- 时间线：`agent-instances-entry.tsx:332-389、443-469、690-746`；`session-view.ts:1436-1453`
- Board：`plan-board.ts:105-200、263-345、608-631、638-672、729-785`；`task-plan.ts:1415-1450`；`control.ts:400-410`
- 停止语义：`service.ts:150-185、307-310、801-839、1151-1175、1396-1408`
- 桌面：`ipc.ts:46-48、679-681、1741、1772`
- 账本：`m11/README.md:357-367、395-417`；`m12/README.md`；`README.md:5-7`

## 10. 与 M13 的边界

增量评审提出的 M13（任务中心定位问题步骤、区分继续/重试/人工处置、长任务性能与用量口径、小范围验证后扩大默认使用）方向合理，本轮不做。其中"任务中心可操作入口""用量口径""时间线有界渲染"与 M12 任务书 M12-3-5/3-7/3-4 重叠，已在 M12.1-6 登记；M12.1 完成后先结清 6-1/6-2，再开 M13。

M13 的"小范围验证后再扩大默认使用"应覆盖 Windows、macOS 的真实 DSH 启停、崩溃恢复、标题回退、共享预览与导出，并保留 `OPENCODE_RUNTIME=in-tree` 切回路径；这一步依赖 M12.1-5-2 的真实 DSH 矩阵先补齐。
