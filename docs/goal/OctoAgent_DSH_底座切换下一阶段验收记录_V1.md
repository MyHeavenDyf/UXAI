# OctoAgent DSH 底座切换下一阶段验收记录 V1

-   日期：2026-12-31
-   分支：`exp/harness-base-switch`
-   验收 SHA：`2f8cdec8d161a59e2c9d9f5e1d7c417d40cbeb26`（远端基线 `a9352939cc` + 本轮 6 个提交 + 期间远端合入的 4 个提交）
-   阶段结论：**不通过（最新 SHA 的核心单测存在既有失败；本轮交付的测试调度、H18、M3 与 CI 门禁配置均完成并通过）**
-   记录提交后的补充提交：`2b3312708`（`octo-gate` 默认运行器）、`1a5f6b2d6` 与 `b4cd38882`（类型检查前生成模型快照），只改 CI 配置，不改产品代码；PR 门禁运行绑定 `b4cd38882`。

## 1. 基线与执行环境

| 项 | 值 |
|---|---|
| 远端最新 | `a9352939cc`（含 DSH `0.4.0-rc.2` 升级），本地原为 `1c95167d4`，已快进；旧证据中的 `61b20108` 不再使用 |
| 本轮提交 | 6 个：测试调度与核对、H18 与 M3 用例、CI 门禁、Tab Store 用例与性能脚本、文档、M3 日志步骤修正 |
| 期间远端新增 | 4 个 `fix(server/desktop)` 提交（`6bd0497ba`、`6b07599af`、`acb4d4b42`、`6cdd602d2`），由一次不是我发起的 `git pull` 合入为 `f6b7864f9` |
| 产品代码差异 | 本轮提交未改产品代码（仅一个 Tab Store 测试文件）；远端 4 个提交改了 `packages/desktop/src/main/server.ts` 与 `packages/opencode/src/server/routes/instance/{httpapi/server,index}.ts` |
| 环境 | macOS 26.6.2 x64（Intel i7-10700K）、Chrome 159.0.8154.113、Playwright 1.59.1、Bun 1.3.13、Node 24.23.0、DSH 0.4.0-rc.2 |
| DSH 清单 | 本机暂存运行时重新暂存为 `0.4.0-rc.2`，与已签 `dsh-manifest.json` 一致（boundary 四件套 12 项通过） |
| 工作区 | 正式运行使用 `--require-clean`；桌面构建会重排 `packages/sdk/js/src/v2/gen/types.gen.ts`（仅类型声明），每次构建后已还原 |

## 2. 任务一：测试 Manifest 与执行结果核对

实现位于 `packages/app/e2e/octo`：

-   `variants.ts`：稳定变体标识 `scenarioId/variant/layer/platform[/worker]`；41 个执行器变体全部绑定到冻结的 279 行 Manifest。
-   `run.ts`：按选择器执行执行器，记录分支、HEAD、起止 HEAD、工作区、环境版本、每个执行器的命令与退出码。
-   `report.ts`：每个变体的结果由用例在自身断言完成后写出（状态、原因、断言、证据、绑定 SHA），不由退出码推导。
-   `summary.ts`：生成 `summary.json` / `summary.md`；完整性规则见测试说明第 4 节。

| 验收标准 | 结果 | 证据 |
|---|---|---|
| 一条命令生成本次执行摘要 | 满足 | `bun ./e2e/octo/run.ts …`；`summary.ts --dir` 可重算 |
| 每个适用变体在摘要中有唯一结果 | 满足 | 正式运行：计划 41 个变体，41 个有唯一结果，0 重复、0 未声明 |
| 人为制造缺失、重复、失败结果时能报错或标记 | 满足 | `summary.ts --self-check` 15/15；`summary.test.ts` 6 项 118 断言 |
| 摘要回答"测了什么、没测什么、为什么、哪些失败" | 满足 | `summary.md` 的四个小节 + 279 行逐行处置 |

正式摘要：[`m03-summary-2f8cdec8d.json`](deepseek-harness-migration/m03-summary-2f8cdec8d.json)（运行 ID `eaead516-fe6d-4cd1-8e81-6d94d7de7e01`）。

## 3. 任务二：最新 SHA 复验与性能回归

### 3.1 单测

| 套件 | 结果 |
|---|---|
| Runtime（`packages/opencode/test/runtime`，真实 DSH 0.4） | 924 个用例：887 通过、6 跳过、31 失败 |
| App（CI 同款 `bun turbo test:ci test:voice:ci test:studio:ci test:octoapp:ci`） | 9 个任务 6 个成功；`test:studio:ci` **361 通过 / 291 失败**（画布编组器渲染的 `VoiceInputButton` 缺少语言上下文提供器，报 `Language context must be used within a context provider`）；`test:octoapp:ci` 中同一批画布用例同样报错；单独运行 `studio-board-submission.test.tsx` 9 分钟未结束（CPU 92%） |

App 侧失败与本轮改动无关（本轮只改了一个 Tab Store 测试文件），在最新 SHA 上既已存在，详见第 7 节 L-01。

Runtime 明细：

924 个用例：887 通过、6 跳过、**31 失败**（144 个文件，约 17 分钟）。

-   18 个失败是 `octo-runtime` 插件的 `ctx.inject(['systemPrompt'], …)` 在测试桩上下文上不存在（`TypeError: ctx.inject is not a function`）：`m9-control-plane`（7）、`m10-c6-capabilities`（7）、`m10-a7-control-plane`（3）、`repro-authz`（1）。
-   13 个失败在原生 Goal/Team、模型切换与插件命令路径：`m9-stop-and-route`（3）、`service.integration`（3）、`m10-a1-route-intent`（3）、`routes`（1）、`m15-t22-plugin-command.integration`（1）、`plugin-manager.integration`（1）、`m13-native-teams.integration`（1）。
-   6 个跳过：M15 T3 workflow 整组（5，版本门控）与 M9-37（1，宿主能力）。CI 的 `dsh-runtime` 作业只把 M9-37 列入白名单，5 个 workflow 跳过会让该作业失败。
-   远端 4 个提交改动的 `test/server/httpapi-cors.test.ts`：6 项通过。

这些失败与本轮改动无关（本轮在 `packages/opencode` 只改了 e2e 夹具的 DSH 版本钉），详见 L-14。

### 3.2 M2 场景复验（正式运行，真实 DSH + 页面）

| 场景 | 变体 | 结果 |
|---|---|---|
| H01 | edit-and-test × A/B | 通过 |
| H02 | switch-stream、late-reply × A/B | 通过 |
| H03 | allow；deny、stop-pending、late-approval | 通过 |
| H04 | make-first、reversed-children；insight-first、reversed-children | 通过 |
| H06 | before-first、missing-finish；after-prefix | 通过 |
| H07 | A；B-unknown、C、D、E | 通过 |
| H08 | truncated；missing-required、wrong-type、valid-empty | 通过 |
| H09 | embedded-429、unauthorized、cancel；forbidden、overload | 通过 |

### 3.3 52 个曾跳过的集成测试

任务书与性能提交说明中的"52 个"与两个文件的实际用例数不一致：`service.integration.test.ts` 47 个、`two-workspaces.integration.test.ts` 1 个，合计 48 个，两文件自性能提交以来没有改动。本轮在真实 DSH 0.4 上逐项执行这 48 个用例：**不再有因缺少 DSH 而跳过的用例**，44 个通过、3 个失败（M13 原生 Goal 暂停、清除、普通提示不多发请求），0 个跳过。

全部 `*.integration.test.ts`（43 个文件、145 个用例）：134 通过、6 失败、5 跳过。仍然跳过的 5 个是 `m15-t3-workflow.integration.test.ts` 整组，按 DSH 0.4 版本门控跳过（0.4 移除了 workflow 家族），跳过原因仍成立，属于能力缺口而不是环境阻塞；`m9-tool-bridge-abort.test.ts` 的 M9-37 仍因 Bun 1.3.13 检测不到客户端断开而跳过（CI 已列入白名单）。

### 3.4 性能前后对比

对比口径（任务书第四节第 5 条）："优化前"取最新 HEAD 上去掉性能提交 `d752f95ec` 改动的 7 个产品文件的独立 worktree（`5a7a1590`），"优化后"取验收 SHA `2f8cdec8d`；两版使用同一份 DSH 0.4.0-rc.2、Node 24.23.0、Bun 1.3.13、Plugin SDK 与同一套输入规模。指标为服务层口径，不含 HTTP 序列化与浏览器渲染。

输入规模：并存会话 100；长会话 20,003 事件 / 392 轮 / 7,840 次工具调用 / 1,176 行；中等会话 2,000 事件 / 117 行；稀疏会话 1,566 事件 / 15 行；每项重复 30 次取中位数（P95 与全部样本在 JSON 中）。

| 指标 | 优化前（中位数） | 优化后（中位数） | 比值 |
|---|---|---|---|
| 单会话打开（热） | 143.6 ms | 78.0 ms | 0.54 |
| 单会话打开（冷） | 2,139.0 ms | 84.8 ms | 0.04 |
| 单会话打开（陈旧投影） | 331.3 ms | 85.1 ms | 0.26 |
| 单会话打开（无活 runtime） | 2,081.5 ms | 64.2 ms | 0.03 |
| 长会话首页（limit 20） | 42.8 ms | 12.7 ms | 0.30 |
| 末尾消息（limit 1） | 43.0 ms | 5.8 ms | 0.14 |
| 会话切换单段 | 285.6 ms | 90.0 ms | 0.32 |
| 会话切换整轮（A→B→A） | 1,005.5 ms | 356.6 ms | 0.36 |
| 长会话全量读 | 195.0 ms | 163.1 ms | 0.84 |
| 游标走到最早（中等会话） | 185.6 ms | 160.5 ms | 0.87 |
| 游标走查（长会话，15 页） | 667.5 ms | 664.8 ms | 1.00 |
| 100 会话并存时的一次真实 prompt | 143.0 ms | 143.1 ms | 1.00 |
| 大请求诊断日志（`OPENCODE_FETCH_DEBUG=1`，1.6 MB 请求体） | 1,049,889 B | 2,144 B | 0.002 |
| 大请求诊断日志（未设置该变量） | 1,049,889 B | 0 B | 0 |
| 空闲 60 秒 Agent 实例请求数 | 0 | 0 | — |

-   无活 runtime 时，优化前的单行读会同步拉起 DSH 子进程（`runtimeStartedByRead=true`），优化后不拉起。
-   首页读取读到的事件数：长会话 5,002 → 603，中等会话 2,002 → 603；稀疏会话因窗口从 200 起翻倍，读取 1,568 → 2,971 事件（5 次控制面调用），行数 ≤ limit 时翻倍到 seq 0。
-   空闲轮询：轮询组件没有生产挂载点，两版实测均为 0 个 `agent-instances` 请求；源码声明的间隔由 2000 ms 改为 15000 ms 兜底加边沿触发（L-09）。
-   未发现性能回退；"100 会话并存时的一次真实 prompt"与长会话游标走查持平。
-   原始结果：[`perf-compare-2f8cdec8d.json`](deepseek-harness-migration/perf-compare-2f8cdec8d.json)。

### 3.5 分页重点验证

12 项正确性核对在两版均通过：

-   稀疏消息（1,566 事件 / 15 行）：全部返回且不提供游标。
-   大量工具事件：长会话 7,840 次工具调用，投影与全量读一致，首页工具结果挂在对应助手行上。
-   历史窗口翻倍：稀疏会话翻倍到 seq 0；长会话首页只需 603 事件。
-   20,000 条以上事件：长会话 20,003 事件。
-   末尾消息：`limit=1` 返回最新一条。
-   跨页重复/遗漏：中等会话游标 6 页 117 行，0 重复、0 遗漏并到达最早；长会话游标 15 页覆盖 295 行，覆盖范围内 0 重复、0 遗漏。
-   单行读与列表逐字段一致（7 个会话），pin 元数据一致。

**最早历史读取未通过**：长会话 1,176 行中游标只能覆盖 295 行，最后一页 `more=false`，界面会认为没有更早的消息。原因是游标页的窗口固定为尾部 `max(5000, limit*8)` 事件（`limit=20` 时为 5,000 事件），与优化前一致，不是本次性能提交引入（L-03）。

### 3.6 Tab Store

`tab-state-store.test.ts` 新增 17 个用例（共 28 项、113 断言通过），覆盖 64KB 边界、空闲帧写入前刷新、`pagehide` 同步落盘、组件卸载序列、空闲帧之前/之后崩溃、每次 mutation 重新打开窗口、配额失败与真实调度路径。

-   能保证：内联总量 ≤64KB 时 `saveSessionTabs` 返回即落盘；>64KB 时同一 tick 内落盘不含内联内容的保底；派发 `pagehide` 的正常刷新/关闭在处理函数返回前落盘；空闲帧会自行补写完整内容。
-   **不能保证**：SIGKILL、渲染进程崩溃、断电时，从大存档写入到空闲帧补写之间磁盘上只有保底，该存档所有无 `filePath` 标签页的内联内容丢失；该窗口会被每次 mutation 重新打开（L-02）；`setItem` 之后的持久性由浏览器存储后端负责，本层没有 fsync；配额不足时保底写失败则磁盘上什么都不写；单个无 `filePath` 且 >128KB 的标签页内联内容从不持久化；桌面"应用正常退出"是否派发 `pagehide` 未在真实桌面进程验证。

## 4. 任务三：H18 三类进程故障恢复

| 目标 | 窗口 A（执行中） | 窗口 B（回执前） | 确认方式 | 恢复耗时 |
|---|---|---|---|---|
| DSH 子进程 | 通过 | 通过 | 界面弹窗 | 332 ms / 345 ms |
| Octo Service | 通过 | 通过 | 界面弹窗 | 2,628 ms / 3,239 ms |
| Electron 主进程 | 通过 | 通过 | 同一权限接口（界面未显示弹窗） | 3,715 ms / 3,739 ms |

每类的证据包含：故障前进程树、被终止进程与命令行、存活进程、恢复后执行者列表、模型调用记录、写入计数、故障前后会话消息、恢复耗时、Playwright trace（`m03-h18-*-2f8cdec8d.json`）。

-   故障注入命中目标进程：DSH 以包内 `node + dsh bin --profile` 识别，Service 以 `--utility-sub-type=node.mojom.NodeService` 且父进程为主进程识别，主进程以应用可执行文件识别；测试进程 PID 不在目标中。
-   旧进程及子进程全部退出；恢复后同一 profile 只有 1 个执行者，其父进程链回到主进程。
-   同调用标识重投被拦截（`Interrupted operation already submitted`）；只读操作（`cat result.md`）恢复后正常执行；换新标识的非幂等重试停在待确认状态，写入计数不变；拒绝后返回 `Previous outcome unknown`；允许一次后只再执行一次。
-   会话消息：故障前后用户消息各出现一次、消息 ID 不重复；被中断的工具状态不是 `completed`。
-   桌面变体的界面层是观察项：应用重启后会话页未渲染、权限弹窗未出现（`uiReopen: not-rendered`），确认动作改走 `/permission/{id}/reply` 并记录原因；详见 L-04。

## 5. 任务四：CI 质量门禁

-   `.github/workflows/test.yml`：保留原有 `ledger`、`unit`、`e2e`、`dsh-runtime`；`dsh-runtime` 增加 JUnit、套件摘要（通过/失败/跳过，绑定 `$GITHUB_SHA`）与产物上传；新增 `octo-gate`（根类型检查、octo 测试类型检查、Manifest 自检、核对器单测，摘要中真实桌面场景保持 `not_run`）。
-   `.github/workflows/octo-regression.yml`：手动/夜间专项回归（需 macOS x64、Chrome、GUI），上传 `summary.json`、JUnit、trace、日志。
-   运行记录：见第 11 节。
-   账本四向核对（`ledger` 作业）在最新 SHA 上本来就失败：基线以来 372 个 `fix(` 提交未登记进 `m10/README.md` 提交索引（L-06）。

## 6. 任务五：M3 本机安装包验收

| 项 | 值 |
|---|---|
| 安装包 | `octo-desktop-mac-x64.dmg`，472,954,221 字节，SHA-256 `f9f422048556237c6070cd180e9cd32bb2602816d3a389ad886dee4af76be978` |
| 应用版本 | 1.14.41（dev 渠道） |
| 安装方式 | `hdiutil` 只读挂载后用 `ditto` 复制到仓库外临时目录 |
| 数据隔离 | 应用自带测试 profile 钩子（`OCTO_TEST_USER_DATA` + `OCTO_TEST_SKIP_MIGRATION`） |

12 步全部通过：包身份与包内资源（Node 24.23.0、DSH 0.4.0-rc.2 均在包内）、首次启动与三类进程、本地服务地址与鉴权（无凭据 401）、Make 页面与从界面发送首条消息、真实模型请求与只读工具、受控文件写入与权限弹窗、拒绝生效、会话历史重新打开、退出并重启后仍然存在（消息 ID 完全一致）、服务进程故障恢复（终止 Service 后健康恢复，再次受控写入计数 2）、日志与错误提示可定位、清理与残留检查（进程、端口、临时根目录）。

证据：[`m03-installer-acceptance-2f8cdec8d.json`](deepseek-harness-migration/m03-installer-acceptance-2f8cdec8d.json)。

## 7. 遗留问题清单

| 编号 | 级别 | 问题 | 复现步骤 | 影响 | 责任模块 | 阻塞试用/发布 |
|---|---|---|---|---|---|---|
| L-01 | P1 | App 侧画布（studio）单测在最新 SHA 上大面积失败：`test:studio:ci` 361 通过 / 291 失败，`test:octoapp:ci` 中同批用例同样报错；单独运行 `studio-board-submission.test.tsx` 9 分钟未结束 | `cd packages/app && bun test --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts ./octoapp/pages/studio/board`（CI 同款命令） | 画布编组器渲染的 `VoiceInputButton` 抛出 `Language context must be used within a context provider`；CI `unit` 作业在最新 SHA 上会失败 | app studio / `packages/ui` 语言上下文 | 阻塞"核心单测全绿"的发布判断；不涉及数据安全。是否在 CI 环境同样失败见第 5 节运行记录 |
| L-02 | P1 | Tab Store 每次 mutation 都把已落盘的完整内容降级为保底，崩溃丢失窗口被反复重开 | `tab-state-store.test.ts` 新增用例"已落盘的完整内容被下一次 mutation 降级回保底" | 大存档在 SIGKILL/崩溃窗口内丢失无 `filePath` 标签页的内联内容（标签列表与 activeId 保留） | app make 页 `tab-state-store.ts` | 否（仅崩溃窗口内） |
| L-03 | P1 | 长会话最早历史不可达：游标页固定读尾部 `max(5000, limit*8)` 事件，`limit=20` 时为 5000 事件；超过该窗口的历史无法通过游标读到，接口会回答"没有更早的消息" | `bench-session-view.ts` 游标走查（`reachedEarliest=false`）；优化前后两版一致 | 长会话无法回看 5000 事件之前的消息 | runtime `session-view.ts` | 否（有条件通过项） |
| L-04 | P2 | 应用重启后会话页不渲染、权限弹窗不出现（全新测试 profile、未设置产品/版本）；接口层会话完整、消息 ID 不变 | H18 桌面变体证据 `uiReopen: not-rendered`；M3 重启步骤 `uiAfterRestart` 全为 false | 桌面故障的界面层证据缺失；真实 profile 是否复现未验证 | app 启动与项目上下文 | 否 |
| L-05 | P2 | 打包应用的日志目录不随测试 profile 隔离（`~/Library/Logs/Octo AI Dev`），每次启动都会在该目录执行 7 天清理；本轮运行未写入该目录 | 启动打包应用后查看 `app.getPath("logs")` | 测试运行会触碰真实日志目录 | desktop `logging.ts` | 否 |
| L-06 | P2 | 账本四向核对在最新 SHA 上失败：基线以来 372 个 `fix(` 提交未登记进 `m10/README.md` 提交索引 | `python3 docs/goal/deepseek-harness-migration/scripts/m10-fourway-check.py` | CI `ledger` 作业失败 | 迁移账本维护者 | 阻塞 CI `ledger` 作业，与本轮改动无关 |
| L-07 | P2 | 试跑期间出现 3 次 `Octo Agent Dev Helper` 崩溃报告（SIGABRT，`node::OnFatalError` / `napi_fatal_error`），时间 11:21、13:11、13:31；正式运行未复现 | `~/Library/Logs/DiagnosticReports/Octo Agent Dev Helper-2026-12-31-*.ips` | 根因未定位；可能与终止 DSH 子进程或关闭应用有关 | desktop / runtime | 否 |
| L-08 | P2 | Manifest 大部分行没有执行器：H1 无回放夹具，H2 未绑定执行器，U2 多数未实现；Manifest 覆盖率 41/279 | `summary.json` 的 `rows` | 冻结清单与实际可执行范围差距大，不能据此宣称场景覆盖 | 测试负责人 | 否 |
| L-09 | P2 | 标题栏 Agent 实例轮询组件 `AgentInstancesEntry` 没有生产挂载点，空闲轮询请求量无法在界面层对比（两版实测均为 0） | `bench-agent-polling.ts` | 任务二第 5 条中"空闲状态 Agent 实例轮询请求量"只能给出源码间隔（2000 → 15000 ms）与挂载情况 | app | 否 |
| L-10 | P3 | H08、H09、H18 的 Manifest 只声明 H2 行，而现有用例由页面发起；本轮按 H2 行登记并在摘要备注标明驱动方式 | `variants.ts` 中 `browserDrivenH2` | 登记口径需负责人确认（补 U1 行或改为纯接口驱动） | 测试负责人 | 否 |
| L-11 | P3 | 桌面构建会重排被跟踪的生成文件 `packages/sdk/js/src/v2/gen/types.gen.ts`（仅类型联合顺序），构建不是幂等的 | `cd packages/desktop && bun run build` 后 `git status` | 每次构建都会弄脏工作区 | desktop 构建 / SDK 生成 | 否 |
| L-12 | 过程 | M3 首次试跑使用了真实用户数据目录约 20 秒（打包应用从操作系统账户解析数据目录，不看 `$HOME`），改动了 `~/Library/Application Support/ai.octo.desktop.dev` 下 Chromium 层文件（`Preferences`、`DevToolsActivePort`、`Local Storage/leveldb`、`blob_storage`），未写入产品数据；脚本已改为强制隔离并校验 | — | 用户真实目录有 Chromium 层改动，无法还原 | 本轮执行者 | 否；已披露 |
| L-13 | 过程 | M3 的会话由接口准备（项目弹窗需要服务端已知项目），首条消息及后续操作从界面发送 | `m3.installer.ts` 第 4 步 | "从界面创建会话"实际是"接口建会话 + 界面发消息" | 本轮执行者 | 否；已披露 |
| L-14 | P0 | Runtime 套件在最新 SHA 上 31 个失败：18 个是 `octo-runtime` 插件的 `ctx.inject(['systemPrompt'], …)` 在测试桩上下文上不存在，13 个在原生 Goal/Team、模型切换与插件命令路径 | `cd packages/opencode && OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 OCTO_MODEL_MATRIX_TEST=1 OCTO_DSH_BIN=… bun test test/runtime --timeout 300000` | 核心单测不通过；CI `dsh-runtime` 作业失败 | runtime / `octo-runtime` / 测试桩维护者 | 是（核心用例失败）；与本轮改动无关 |
| L-15 | P2 | CI `dsh-runtime` 作业的跳过白名单只有 M9-37，没有 DSH 0.4 版本门控的 5 个 M15 T3 workflow 跳过，该作业会因"未在白名单的跳过"失败；workflow 编排能力在 0.4 上缺失待产品决策 | `.github/workflows/test.yml` 的 `OCTO_DSH_ALLOWED_SKIP_PATTERNS` | CI 作业失败；能力缺口 | 迁移与 CI 维护者 | 阻塞 CI `dsh-runtime` 作业 |
| L-16 | P2 | 干净检出的根类型检查失败：`src/provider/provider.ts` 引用被 gitignore 的生成文件 `models-snapshot.js`（TS2307） | 干净克隆后 `bun typecheck`；CI 日志见第 11 节第一次运行 | 修复前 PR 门禁与 `typecheck` 工作流在最新 SHA 上必然失败 | opencode / CI | 已修复：`octo-gate` 与 `typecheck.yml` 在类型检查前运行仓库内的生成脚本（`b4cd38882`） |
| L-17 | P2 | 自托管运行器在本次 PR 期间约 26 分钟内没有接单，`unit`、`e2e`、`dsh-runtime` 没有 CI 运行记录 | PR #1400 的运行页面 | 这三类测试只有本机 macOS 的运行结果 | CI 基础设施 | 否；需要补 CI 运行记录 |

## 8. 阶段验收门槛对照

| 验收项 | 通过条件 | 本轮结果 | 判定 |
|---|---|---|---|
| 测试调度 | Manifest 与实际结果逐项核对 | 41 个计划变体逐项有唯一结果，0 违规 | 通过 |
| 最新代码复验 | 结果绑定最新 SHA | 正式运行绑定 `2f8cdec8d161a59e2c9d9f5e1d7c417d40cbeb26`，起止 HEAD 一致，工作区干净 | 通过 |
| 核心回归 | 核心单测及已具备条件的专项测试通过 | Runtime 31 个失败、App studio 291 个失败；H01–H09、H18 浏览器与安装包专项全部通过 | **不通过** |
| H18 恢复 | 三类进程、两个时间窗口均有证据 | 6 个安装包变体 + 4 个浏览器变体通过；无重复副作用、无双执行者、无盲目重试 | 通过（桌面变体界面层为观察项） |
| CI 门禁 | PR 快速门禁实际运行并可阻断失败 | `octo-gate` 在真实 PR 上运行：第一次被 TS2307 拦下，修复后通过；`ledger` 因既有账本漂移失败；`unit`、`e2e`、`dsh-runtime` 因自托管运行器未接单没有运行记录 | 通过（门禁本身）；三类既有作业无 CI 运行记录 |
| 本机安装包 | 本机安装包完成核心链路验收 | 12/12 步通过 | 通过 |
| 证据完整性 | 日志、摘要、trace 与 SHA 对应 | 摘要、基线、6 份 H18 证据、M3 证据、trace 齐备并与 SHA 对应 | 通过 |

## 9. 证据索引

已归档到 `docs/goal/deepseek-harness-migration/`：

-   `m03-summary-2f8cdec8d.json`、`m03-summary-2f8cdec8d.md`、`m03-baseline-2f8cdec8d.json`：正式运行的摘要与基线。
-   `m03-h18-{dsh,service,desktop}-{running,before-ack}-2f8cdec8d.json`：H18 六个安装包变体的证据。
-   `m03-installer-acceptance-2f8cdec8d.json`：M3 安装包验收证据。
-   `perf-compare-2f8cdec8d.json`：性能前后对比。

仅保留在本机（未上传）：`packages/app/e2e/test-results/octo-eaead516-fe6d-4cd1-8e81-6d94d7de7e01/`（JUnit、Playwright trace、进程日志、场景自带的 A/B.json）、`packages/opencode/.artifacts/runtime/`（Runtime 套件日志与 JUnit）、`packages/app/.artifacts/unit/`（App 套件 JUnit）。

## 10. 过程说明与副作用披露

-   **真实用户数据目录**：M3 第一次试跑时，打包应用从操作系统账户解析数据目录（不看 `$HOME`），在真实目录 `~/Library/Application Support/ai.octo.desktop.dev` 运行了约 20 秒，改动了 Chromium 层的 `Preferences`、`DevToolsActivePort`、`Local Storage/leveldb`、`blob_storage`；未写入产品数据（会话、数据库），正式目录 `ai.octo.desktop` 未被触碰。这些改动无法还原。脚本随后改为强制使用应用自带的测试 profile 钩子并校验数据目录，未再触碰真实目录。
-   **系统崩溃报告**：试跑期间 macOS 在 `~/Library/Logs/DiagnosticReports` 生成了 3 份 `Octo Agent Dev Helper` 崩溃报告（见 L-07）；正式运行未再产生。
-   **日志目录**：打包应用的日志目录 `~/Library/Logs/Octo AI Dev` 不随测试 profile 隔离；本轮运行期间该目录内文件的修改时间没有变化（未被写入）。
-   **运行期间仓库变化**：第一次正式重跑期间，有人执行了 `git pull` 合入远端 4 个提交，核对器标记 `HEAD_CHANGED_DURING_RUN`；随后在合入后的 SHA 上重新构建安装包并重跑，本记录的结果来自第二次正式运行。
-   **构建副作用**：桌面构建会重排 `packages/sdk/js/src/v2/gen/types.gen.ts`（仅类型声明），每次构建后已还原（L-11）。
-   **未上传的原始材料**：日志、trace 与 JUnit 只保留在本机。

## 11. CI 运行记录（PR #1400）

-   PR：<https://github.com/MyHeavenDyf/UXAI/pull/1400>（`exp/harness-base-switch-next-gate` → `exp/harness-base-switch`）。
-   三次运行，每次推送触发一次：

| 头提交 | `octo manifest gate` | `ledger four-way check` | 其余 5 个作业 |
|---|---|---|---|
| `ee351da69` | 失败：`src/provider/provider.ts(744,18): error TS2307: Cannot find module './models-snapshot.js'`（干净检出缺少被 gitignore 的生成文件） | 失败（既有账本漂移） | 在自托管运行器上排队，未启动 |
| `2b3312708` | 失败：同一 TS2307（改用 GitHub 托管运行器后实际运行，门禁成功阻断） | 失败 | 排队，未启动 |
| `b4cd38882` | **通过**（2 分 7 秒） | 失败 | 排队，未启动 |

-   结论：PR 快速门禁在真实 PR 上运行并阻断了失败；`ledger` 的失败是既有账本漂移（L-06）；`unit`、`e2e`、`dsh-runtime` 三个既有作业因自托管运行器未接单而没有 CI 运行记录（L-17），本轮只有本机 macOS 的结果。
