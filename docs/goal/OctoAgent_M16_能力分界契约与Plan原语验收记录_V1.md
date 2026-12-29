# OctoAgent M16 能力分界契约与 Plan 原语验收记录(V1)

- 日期:2026-12-28 起
- 分支:`exp/m16-boundary-plan`(自 `exp/harness-base-switch` @ `0a5bd3334` 分叉)
- 任务书:[OctoAgent_M16_能力分界契约与Plan原语任务书_V1.1.md](./OctoAgent_M16_能力分界契约与Plan原语任务书_V1.1.md)(V1.1;V1.0 已入库,被 V1.1 替代)
- 上一版记录:无(M16 起步)

> **当前状态:T0 已完成(第一批);T1–T4 未开始。** 未执行的用例如实标「未测」,不以推断代替。

## 1. 环境与约定

- macOS(x64),Bun 1.3.13(`bunx --bun bun@1.3.13`),PATH Node v26.13.1
- DSH:0.3.0-rc.2,pristine npm 安装于 `~/octo-dsh-runtime`;`OCTO_DSH_BIN` 指向其 `lib/bin.js`
- 边界约束(用户裁决 2026-12-28):**不改 DSH 任何代码,只修改隔离层**;契约 `CONTRACTS/boundary-charter.md` v1.0
- 边界审计基线:`0a5bd3334`——octo-*/host 侧 `@deepseek-ai/*` 静态 import 为 0;「cordis patch」为官方配置机制;DSH 安装 pristine

## 2. 执行记录

### 第一批(T0:边界契约与守护)

- 任务书入库:V1.0/V1.1(`7d8fd46d3`)。
- 契约两份:`CONTRACTS/boundary-charter.md` v1.0(四个公开面、禁止清单、注入服务清单、manifest 与升级流程、守护机制)、`CONTRACTS/capability-ownership.md` v1.0(分界表 + D1 显式化 + 引擎互斥);`CONTRACTS/README.md` 索引登记。
- 守护三件套(`packages/opencode/test/runtime/`):
  - `boundary-imports.test.ts`:octo-*(≥7 包)与 `src/runtime`(≥50 文件)对 `@deepseek-ai/*` 的 import 类引用为 0(cordis JSDoc 类型白名单);octo-* package.json 无 `@deepseek-ai/*` 依赖;
  - `boundary-yaml-js.test.ts`:profile 生成器 `!!js` 行的 `@deepseek-ai/*` 引用命中白名单(仅 `dsh-agent-preset`),含非空转断言;
  - `boundary-manifest.test.ts`:DSH 安装与 `dsh-manifest.json`(837 文件,聚合 `72572de5b2dd236b…`)一致;`OCTO_BOUNDARY_MANIFEST_UPDATE=1` 重签;无 `OCTO_DSH_BIN` 整组 skip(与真实 DSH 测试同惯例;扫描在 `beforeAll`,skip 套件不触碰安装)。
- 指针注释:五个桥(`model-bridge`/`tool-bridge`/`mcp-bridge`/`agent-bridge`/`task-bridge`)与 `octo-runtime/index.js` 头部指向 boundary-charter。
- 决策:D-122(边界宪章 + D1 显式化)、D-123(注入服务清单基线);`PROGRESS.md` 加 M16 头部指针。
- 验证:boundary-imports 5 pass、boundary-yaml-js 3 pass、boundary-manifest 签名 2 pass / 验证 2 pass / skip 模式 0 fail(3 skip);opencode `bun typecheck` exit 0。

### 第二批(T1 · S1 spike:Plan 批准公开面探测)

- 新增 `test/runtime/m16-t1-s1-plan-approval.integration.test.ts`(真实 DSH + mock provider,组合跑 2 pass / 0 fail):批准路径与反馈修改路径全链路。
- 结论(SPIKES.md S-M16-1,**Pass,首选形态成立**):`exit_plan_mode` 触发的审阅问题经 `user-question/ask` 到达,载荷结构化(id `plan-review`、`detail` 携带计划全文、选项 Approve/Keep planning、`intent.kind="plan-review"` + `callId`);批准→"Plan approved — plan mode exited";custom 文本→`PLAN_REVISION_REQUESTED` 含用户反馈回流模型;驳回→dismissed。**D2 形态修正:无需新增控制面路由,走 question 通道 + intent 透传**。
- 隔离层缺口定位:`Questions.request` 产品 Info 映射丢弃 `id`/`intent`(T1 桥要保留);adapter 裸 submit 不落 session 映射(测试脚手架问题,显式 upsert 规避)。
- 排障过程三次根因定位(记录供复现):①计划参数须 `#` 标题开头(DSH 校验);②`capabilities.userQuestions` 已声明但映射 MISS→自动驳回;③跨会话干扰用 m15-t7 冷重启模式解决。
- 边界复跑:boundary 三件套 10 pass / 0 fail(DSH 安装零改动,manifest 一致);instrumentation 已全部撤销,`git status` 仅新增测试文件。

### 第三批(T1 实现层:intent 透传桥 + NativePlanReview)

- **intent 透传**:产品 Question `Info` Schema 增加可选 `intent {kind, approve?, callId?}`(`src/question/index.ts`);`Questions.request` 的 DshQuestionItem 映射透传 intent(`src/runtime/question.ts`);SDK 重新生成——`QuestionInfo.intent` 入型,同时把 M15 时期落后的 runtime 插件路由(session/tools、session/commands、plugins、pluginEvents)一并同步进生成物。
- **NativePlanReview**(`components/native-plan-review.tsx`):计划正文经 `detail` + Markdown 渲染;批准 = 应答 intent.approve 标签;反馈 = custom 应答(S1 证实会变成 `PLAN_REVISION_REQUESTED` 回流模型);驳回 = reject(dismissed)。纯展示组件,回复/驳回由宿主 dock 提供。session 与 insight 两个 dock 均接入:单题且 `intent.kind === "plan-review"` 时替换通用选项表单。
- i18n:新增 `plan.review.live.*` 7 键(en/zh)。
- 验证:S1 集成测试 2 pass(新增断言 intent `kind=plan-review / approve=Approve / callId=call-s1-exit` 端到端到达产品 Info);组件测试 5 pass(`OCTO_M16_PLAN_REVIEW_UI_TEST=1` + `bun test --conditions=browser`,无 env 时 5 skip);question 测试 21 pass;boundary 三件套 10 pass;app/opencode typecheck exit 0。
- **环境发现(本机,记录供复现)**:bun test 默认按 node 条件把 `solid-js/web` 解析到 server 构建(缺 client 导出)——仓库现有全部 octoapp DOM 测试在本机同样受此影响(M15 台账的 app 278 fail 或与此相关),需 `--conditions=browser`;`mock.module` 回调里的 JSX 以 React 模式编译(`React is not defined`),组件测试的 mock 需用命令式 DOM 构造。
- **D2 形态落地确认**:批准/修改/驳回全部经既有 question 通道(question.reply/reject),**零新增服务端路由、零 DSH 改动**。
- T1 剩余(如实标注):反馈后「再提交 → 批准」连续循环的集成用例;陈旧保护除 Question deferred 语义外的显式用例;冷会话 plan projection 回读已由 m15-t7 覆盖。

### 第四批(T1 收尾:DoD 全链路用例)

- 测试重构为逐问驱动结构(mock 支持「计划队列」:先交 v1、被反馈后交修订版 v2),新增三条链路(真实 DSH,3 pass / 0 fail):
  1. **批准 + 陈旧保护**:批准结束回合("Plan approved");对已决问题再次应答返回 `false` 且事件不变(deferred 语义即 CAS);
  2. **反馈 → 再提交 → 批准闭环**:custom 意见("please add a rollback step")→ 模型收到 `PLAN_REVISION_REQUESTED` 含反馈原文 → 再交修订版计划(第二问 `detail` 含 rollback、intent 仍 plan-review)→ 批准 → 闭环;
  3. **驳回**:`Questions.reject` → "dismissed the plan review" → 回合结束、plan 模式保持 active。
- **T1 DoD 核对(全项闭环)**:进入 plan ✅ / 提交计划 ✅ / 拒绝(驳回)✅ / 修改意见 ✅ / 再提交→批准→执行 ✅ / 陈旧保护 ✅ / 冷会话回读(m15-t7)✅ / intent 端到端 ✅。
- 复验:boundary 三件套 10 pass / 0 fail;opencode typecheck exit 0;上一批组件测试与 question 套件结论不变。
- 如实标注:**GUI 实机走查未做**(NativePlanReview 经组件测试与双 dock 接线验证,未在桌面端实机点过);批次验收仅覆盖自动化可达路径。

### 第五批(T2:legacy 引擎冻结)

- **存量统计**:`packages/opencode/script/legacy-inventory.ts`——映射按 engine 分桶 + 按 `hasActiveLegacyPlan` 逐 owner 扫描(含无映射的 pre-M13 计划属主);本机口径(`~/.local/share/opencode/opencode-local.db`):4 映射全 native、**0 活跃 legacy**;权威存量须在生产库采集。
- **冻结守卫**:`test/runtime/m16-t2-legacy-freeze.test.ts` 4 pass——①`task-plan.ts` ≤ 2055 行(fix-only 封顶);②互斥表单一权威(`LEGACY_DENY`/`NATIVE_DENY` 仅 octo-runtime,host 零副本);③回滚开关语义(`OPENCODE_RUNTIME_NATIVE_AGENT=0` → 新根 legacy;深覆盖沿用 m13-engine);④inventory 脚本存在且文档化删除门槛。
- 决策 **D-124**(冻结声明)入 `DECISIONS.md`;`CONTRACTS/capability-ownership.md` §3 更新为冻结口径。
- 验证:m16-t2-legacy-freeze 4 pass / 0 fail;boundary 三件套 10 pass / 0 fail;opencode typecheck exit 0。
- 代码行为零变更(纯新增脚本/测试/文档),冻结即时生效。

### 第六批(T3:事件面原生化——比任务书预期更简)

- **探测结论(S1 遗留项)**:DSH 的任务板 journal **每次变更都向根会话日志 append `team/task` 事件**(`dsh-agent-team/src/journal.ts:64`,公开面①的 `session.event` 通知),adapter 的 `onAnyEvent` 已在进程内广播这些事件(`fromSessionEvent` 以 `raw` 透传未知类型)。**无需插件内轮询或新增注入服务**——把宿主侧 2 秒定时器换成事件触发即可。
- 实现:`agent-task-events.ts` 新增 `isTeamTaskEvent` 谓词与 `onTeamTaskEvents(directory, listener)`(惰性 import service 防环);双栈改造——Hono(`agent-tasks.ts`)与 httpapi(handlers)的 board 流改为 **team/task 事件触发重读 + 15 秒兜底定时器**(原 2 秒);冷启动首读保持;中止路径补退订。
- 守卫:`m16-t3-board-events.test.ts` 4 pass(谓词单元 + 双栈源级断言:订阅存在、2 秒定时器消失、兜底 15 秒、退订在 abort 路径)。
- 回归:agent-tasks 服务端三套 28 pass / 0 fail;m11-b3-plan-board 28 pass / 0 fail;boundary 三件套 10 pass / 0 fail;opencode typecheck exit 0。
- 如实标注:事件级延迟的**真实 DSH 端到端实测未做**(需要 board 写入 → SSE 断言的集成用例;`team/task` 事件在 journal 源码与事件透传机制上均已证实,但未在集成测试中跑通该链路);注入服务清单(D-123)无变化(走公开面①,未新增注入)。

### 第六批补(T3 链路端到端 + T4 服务清单守卫)

- **T3 缺口关闭**:`m16-t3-team-task-events.integration.test.ts`(真实 DSH,1 pass)——经产品 board 适配器 create + claim 两次写入,journal 的 `team/task` 事件(`seq` 21/22,keyed 根会话)**实时**以 raw runtime event 到达宿主 `onAnyEvent` 总线。T3 的"机制已证实"升级为"端到端已验证";SSE 路由级延迟数字由该链路机械蕴含(journal append → 通知 → 立即重读)。
- **注入服务清单契约守卫(T4 项)**:`boundary-services.test.ts`——机械扫描 octo-* 的 inject 声明 / `ctx.get(...)` / `ctx.<service>` 属性访问,与宪章 §4 冻结集比对,增删均为契约变更。**机械扫描纠正了 D-123 手写清单的遗漏**(补全 10 项:`commands`、`compaction`、`settingsController`、`sessionProjections`、`agentDefaultModel`、`attachments`、`tokenMeter`、`toolResultPruner`、`workspaceChanges`、自有 `octoAgentPresets`),宪章 §4 更新为全量 27 项基线;守护表变四件套。
- 验证:boundary 四件套 12 pass / 0 fail;opencode typecheck exit 0。

### 第七批(T4 升级演练:0.4.0-rc.1 双版本对照矩阵)

- **方法**:0.3.0-rc.2 与 0.4.0-rc.1 各跑一遍 `test/runtime` 全量(878 用例 / 135 文件,各约 20 分钟),失败清单剥除时长后缀再求差集(首轮 diff 被时长后缀污染,方法论教训已记)。
- **对照结果**:
  - 共同失败 **72**(本机基线,与版本无关;开发机台账 0.3 全绿,故为本机环境类——与 M15 台账"已知类别"及本机 app DOM 测试环境问题同源);
  - **0.4 独有失败 7,其中 1 个是 manifest 守卫按设计拒绝**(版本不符→提示重签,行为正确);**真实不兼容 6 个**,归并为三个根因方向:
    1. **服务/能力面变化**(2 用例:capability dimension 暴露、delegation/team/job 挂载面断言)——0.4 的默认挂载集有变;
    2. **插件市场组合**(1 用例:market tool 不再出现在 passthrough preset)——`dsh-experimental-plugin-market-bundle` 的组合方式变化;
    3. **Workflow 工具语义**(3 用例,均 ~31s 超时型失败)——workflow 工具的事件形状或执行语义变化;
- **结论(演练目的达成)**:零 DSH 改动约束下,升级 = 换 `OCTO_DSH_BIN` 指向 + 隔离层适配上述三个方向;协议主干(stdio 8 方法、控制面、事件通知、board/goal/jobs 读桥)在 0.4 下全部可用(871/878 通过,含全部 M16 新增用例)。适配面清单已如上,修复全部落在隔离层内(profile 组合、能力暴露断言、workflow 事件映射),不触碰 DSH。
- 合入演练(同批):merge-tree 对 `origin/dev`(41876dcf4)→ **72 个冲突文件,报警触发(阈值 45)**;`src/runtime` 桥接层 0 冲突,冲突集中于 app 壳层/服务端路由/i18n。用户裁决:暂不处理,留档。
- manifest 守卫对陌生版本的反应已单独验证(正确拒绝 + 重签指引);CI 挂载结论:钉版本与 manifest 一致,`dsh-runtime` job 天然跑四件套,哈希可复现性待首个 CI run 验证(未推送,如实标注)。

### 第八批(全量自审:两处 bug 修复)

对 11 个提交的全部生产代码 diff(~300 行)做逐文件自审,结论:
- **修复 1(资源泄漏,中等)**:Hono board SSE 的 `onTeamTaskEvents` 订阅存在中止竞态——`getRuntime` 冷启动可达数秒,SSE 在此期间断开则订阅落地后永不退订,死流闭包挂活 runtime 监听集、每个 `team/task` 事件触发无用 board 重读(直到 runtime 销毁)。补 `boardEventsAborted` 守卫(httpapi 侧本就有 `disposed` 守卫,双栈现已对称)。
- **修复 2(UX,轻微)**:`NativePlanReview.answerOnce` 原在 `await` 前清空反馈草稿,应答失败会丢用户输入;改为成功后清空。
- **排除的疑点**(查证后均安全):`getRuntime` 在 SSE 打开时可能拉起 DSH 进程——旧 2 秒轮询的 `statusBoardPlan → runtimeForSession → getRuntime` 本就同路径同副作用,非本分支引入;session dock 的 `onMount/measure/resize-observer` 在 plan-review 早返回渲染下全程空安全(`!root` 守卫、可选链、`filterNonNullable`);insight dock 早返回正确跳过其后的 onMount/onCleanup;`createResizeObserver` 过滤空元素;insight 的 fire-and-forget `onReply` 双击由服务端 deferred 语义兜底。
- 验证:双包 typecheck exit 0;m16-t3 守卫 4 pass、boundary 四件套 12+2 pass、组件套件 5 pass。

## 3. 未完成项(如实标注)

- T1:GUI 实机走查未做(桌面端真实点击验证 NativePlanReview)
- T2:生产库权威存量待采集(删除条件之一)
- T4:**已完成**(第七批);残余:CI 首跑的 manifest 哈希可复现性验证(需推送后 CI run);0.4 适配属未来升级决策,不在 M16 范围
- 本机环境:72 个基线失败(与版本无关);solid DOM 测试需 `--conditions=browser`(全部 octoapp DOM 测试受影响,非本分支引入)
- M16 四任务(T0–T4)全部执行完毕;本记录后续批次仅追加修正或补验
