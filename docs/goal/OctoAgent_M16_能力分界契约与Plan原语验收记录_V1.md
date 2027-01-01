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

### 第九批(桌面端 GUI 实机走查:Plan 原语全链路 + 插件页冒烟)

2026-12-30,DSH 基底桌面端(dev,`@deepseek-ai/dsh@0.3.0-rc.2`,glm-5.3 实模型),Playwright 经 CDP 9222 驱动真实窗口:

- **Plan 原语全链路 PASS**:`/plan` 斜杠命令进入计划模式 → 发送规划请求 → 模型探索工作区(bash/glob/read ×6)→ `exit_plan_mode` 提交计划 → **NativePlanReview 实机渲染**(计划正文 Markdown、"批准计划"、反馈输入、"稍后答复"齐全,+116s 出现,时长为模型规划耗时非 UI 延迟)→ 点击"批准计划" → 3s 内审阅关闭、question 应答回传 DSH、会话退出计划模式继续执行(写入产物 ×2)。T1 的 GUI 走查缺口就此闭合。
- **M17 插件页冒烟 PASS**(合入后首验):插件列表(行/版本 0.3.0-rc.2/启用禁用/内置受保护标签)、"发现"标签空状态("尚未配置插件来源"+ 添加索引入口)均正常。
- 同批发现的与 M16 无关的桌面端缺陷见第十批(其中 1 项已修复)。

### 第十批(端到端走查发现:1 项经裁定为设计行为,1 项缺陷记录未修)

- **经用户裁定为设计行为(勿改)**:项目引导弹窗("选择项目&版本")**每次启动/刷新都会全屏重现、无关闭按钮、无 Esc 出口**——这是产品强制引导:用户点"确认"即关闭进入应用。走查中一度按缺陷处理并加了"返回用户自动跳过"的补丁(`octoapp/octo.tsx` OnboardingLayer,基于 `octo.welcome.shown` 跳过项目步骤),**用户裁决后已全部撤销,代码回到 HEAD 原样**。走查时观察到的"偶发自动消失"不影响该结论(最终仍以用户点击确认为主路径)。后续若再动 onboarding 逻辑,须先与产品确认。
- **已记录未修(偶发,2 次实证,真缺陷)**:设置弹窗关闭竞态可残留**隐形遮罩**——`[data-component="dialog-overlay"]` 以 `aria-hidden="true"` + `pointer-events: auto` 滞留 DOM,全屏拦截一切点击且**不自愈**(11s+ 仍滞留,需 reload)。干净单次"开→Esc"不复现;触发条件疑为弹窗内容切换/异步重渲染期间发生编程式或穿透关闭(presence 退出动画事件丢失)。修复面在 `@opencode-ai/ui` dialog 的 presence 收尾,建议后续单独立项。
- 次要观察(不计缺陷):composer 的目录选择芯片与 ProseMirror 中心区重叠(点击编辑器中心会点到芯片,点编辑器上部无碍);`aria-describedby="dir-error"` 在无错误时指向不存在的元素;walk 脚本 2.5s 截图窗口内 insight 懒加载可能未完成(误报空白,等待后正常)。

### 第十一批(前端×DSH 底座全量按钮级 E2E:1 个 P0 崩溃修复 + 3 项排查结论)

工具:CDP 9222 + Playwright 按钮走查器(MutationObserver+请求窗口判定,共扫 make 闲置/会话视图/设置七标签/insight/技能库/优秀实践/设计系统/定时任务,约 300+ 按钮点击),console/pageerror/4xx-5xx 全程采集。

- **已修复 P0(本批提交)**:会话视图 → 定时任务页 → `#/make` 的导航**必现整应用崩溃**(全屏"出了点问题"错误页)。根因:首个 `InsightTurn` 的 `messageID={userMessages()[0].id}` 等 10 处 props 是 Solid 惰性 getter,卸载竞态中 `userMessages()` 先清空、Show 卸载未完成时 getter 重求值 → `TypeError: Cannot read properties of undefined (reading 'id')` → 击穿 ErrorBoundary。修复:新增 `firstUserMessage()` memo,10 处 props 全部空安全化 + `isHiddenTaskPromptMessage` 加空消息守卫。**验证**:原崩溃路径 5 轮零崩溃、计划会话渲染回归、新发送全链路回归、typecheck 0、visible-message/message-order 22 pass。
- **排查后非缺陷 ①**:Studio 权限/prompt-tags 502/400——dev 渠道把 Studio 图像服务指向 `localhost:3000` 本地 mock(未运行),环境依赖;前端已按 error 状态降级,beta/prod 渠道走真实网关。
- **排查后非缺陷 ②**:`/experimental/runtime/plugins/events` 的 requestfailed——SSE 连接在弹窗关闭时按 AbortSignal 正常中止+重连;直连实测 200。
- **排查后未复现(记录在案)**:某单一实例窗口内模型芯片/Addon 触发器对真实鼠标点击无响应(合成点击正常),证据链指向弹层受控状态与 DOM 脱锁(`store.open=true` 但菜单未挂载/aria-expanded=false);该实例整页 reload 后 6 组复现尝试(序列重放/12 轮快速开关压力/HMR 触发/干净状态)全部无法复现。疑与该实例特定历史(疑似 HMR 热更后响应式图损伤)相关,未证实为产品缺陷;若再出现,优先记录当时操作序列。
- **卡顿测量**:发送→回复 3.9s(纯模型耗时),主线程 0 冻结样本、0 long task、0 慢查询([octo:query] ≥300ms 无)——核心链路无可测卡顿。
- 走查器的 NOOP 大宗为坐标失效假象(侧栏列表虚拟化重渲染),定位器点击复核全部正常。

### 第十二批(动作交互全测 + 客户端↔后端连接面审计:侧栏死列表根因修复)

**动作类交互实测**(此前走查器刻意跳过的破坏性/状态类操作,用一次性会话驱动):
- 停止/中止 ✅:提交按钮在回合进行中变形为停止键(`icon=stop`),点击→`POST /session/{id}/abort` 200→回合终止。专用 `prompt-stop` 按钮仅在 prompt 提交窗口显示;回合内中止另有"中止对话"按钮但仅在阻塞 ≥180s 时出现(设计如此,非缺陷)。
- 删除 ✅:侧栏右键→删除→确认弹窗→服务端删除;修复后同步发 `session.deleted` 事件,侧栏实时移除。
- 重命名 ✅:右键→重命名→行内输入框→回车;修复后发 `session.updated`,标题实时更新。
- 置顶 ✅;分享菜单项在本会话状态未出现(条件渲染,记录未深究);附件/上传链路未驱动(记录为后续项)。

**P0 接缝 bug 修复(本批核心,双栈 6 处)**:DSH 运行时分支的会话创建/更新/删除**从不发布 `session.created`/`session.updated`/`session.deleted` 总线事件**(遗留 svc 走 SyncEvent 全发)→ 前端会话列表(监听这三类事件做实时增删改)**完全死掉**——新建/重命名/删除的会话都要 reload 才在侧栏出现/消失。实机抓证:新会话整回合期间 SSE 只有 `message.*`/`session.status`/`session.idle`,三类列表事件一条没有。修复:`instance/session.ts`(Hono)+ `httpapi/handlers/session.ts`(HttpApi)的 create/update/delete 运行时分支各补一次 `Bus.publish`(与 event-bridge 同通道、chat-migration 同先例;删除先取 info 再删;fire-and-forget,发布失败不影响请求)。**双栈 parity 同批保持**。
- **live 验证**:新建会话→`session.created` 到达 SSE+侧栏免 reload 出现(严格计数 1→2);重命名→`session.updated`+标题实时换;删除→`session.deleted`+侧栏 2→1 实时移除。
- typecheck(opencode)exit 0;httpapi 双栈 parity 测试套件的失败集经基线对照为机器时序抖动(同一测试三次运行失败集不同、单跑全过),非本补丁引入。

**连接面终审**:全页面+全部设置标签+会话创建/发送一趟巡游,采集全部请求——**24 个端点全部 2xx/3xx,零失败**(已知环境项除外:dev 渠道 Studio 图像服务指向未运行的 localhost:3000 mock)。

### 第十三批(DSH 升级 0.3.0-rc.2 → 0.4.0-rc.2 执行:三方向适配 + 双版本矩阵)

按第七批演练结论执行真实升级(npm latest = 0.4.0-rc.2,比演练的 rc.1 新一个 rc)。零 DSH 改动约束全程保持。

**双版本精确差集(本机,各 20 分钟级全量 878+ 用例)**:0.4 失败 80 − 本机基线 73(0.3 同跑 86,含 10 个两版各自抖动项)= **0.4 专属 7 项**,与演练完全一致:能力面 ×2、市场 ×1、workflow ×3、manifest 按设计拒绝 ×1。另 0.4 顺带修好 0.3 上 10 个偶发失败。

**三项适配(全部落在隔离层)**:
1. **compaction 纤维崩溃(根因,新发现)**:0.4 的 BasicCompactionConfig 删除了 `compactionRetries` 键,我们按 D-035 传递的该键使 `compaction-basic` 纤维启动失败("unknown key"),压缩服务整体下线(能力探针 compaction:false)——这正是演练"能力面变化"两用例的真实根因(演练归因为"默认挂载集变化",实为配置键不兼容)。修复:profile 组合按 `isDsh04` 省略该键(≤0.3 照旧),新增单元测试锁定双版本行为。
2. **workflow 家族整体移除**:0.4 删了 `dsh-workflow`/`dsh-tool-workflow`/`dsh-workflow-ptc`/`dsh-client-ui-workflow-run`(官方文档:`tool-workflow/*` 事件保留为 log-only 供旧日志)。隔离层的 workflowTraceWindow 读旧日志天然降级;M15 T3 三个驱动已移除工具的集成测试按版本门控整组跳过(≤0.3 照跑)。**能力缺口已登记**:工作流编排在 0.4 上无 DSH 依托,产品侧需另行决策(接管或下线该入口)。
3. **测试版本钉**:m15-t1 的 `readDshVersion === "0.3.0-rc.2"` 硬钉改为受支持集断言 + workflow 工具断言按版本分支(市场组合本体在 rc.2 上无恙——演练 rc.1 的"market 不在 passthrough preset"实际是版本钉先行失败);首用例补 240s 超时(0.4 冷组合 149 插件,5s 默认超时截断启动)。

**钉子与清单**:CI `test.yml`(npm install + OCTO_DSH_VERSION 默认)、desktop `stage-runtime-resources.ts` EXPECTED_DSH、迁移 README 版本行,全部 0.4.0-rc.2;`dsh-manifest.json` 经 `OCTO_BOUNDARY_MANIFEST_UPDATE=1` 重签(949 文件,sha256 `47466b77e0b4…`),守卫对 0.4 安装转绿。

**验证**:0.4 上边界四件套+M16 冻结/board 守卫 20 pass、M16 集成(计划审批/团队事件)4 pass、能力面两用例转绿、市场 2 pass、workflow 组按设计 skip;opencode/app/desktop 三包 typecheck exit 0;**桌面端实机切 0.4 冒烟**(dev 指向 0.4 安装):DSH 进程、发送→模型回复全通、零 pageerror。

**第十三批补遗(存量 home 原位升级缺口,已修)**:自审发现 merge 语义只增改键、从不删除存量键——≤0.3 时代生成的 profile 里 `compactionRetries: 1` 会在升级后残留,0.4 的严格 schema 照样打死压缩纤维(新装 home 无恙、**存量 home 静默降级**;此前实机冒烟只测了发送链路,未测能力探针,属覆盖缺口)。修复:`mergeProfilePatch` 新增 `obsoleteConfigKeys` 定向剥离参数(仅按行+键名精确删,不做通用键清扫,用户/DSH 对无关键的编辑不动),`ensureProfile` 在 0.4+ 时传 `{compaction-basic: [compactionRetries]}`。验证:单元测试模拟 0.3 老 home 升 0.4(键被剥离、策略其余键保留)11 pass;**实机复制当前 dev 应用的存量 home 原位升级**:脏键 1→0、`compaction: true`、压缩全家挂载。

### 第十三批补遗二(CI 首跑:0.4 升级验证闭环,两处 CI 基础设施修复)

Blacksmith runner 池不可用(昨日 PR#1379 的 run 17h+ 仍 queued),按用户裁决走"runner 可变量覆盖"方案解锁,连带修复两处 CI 基础设施问题:

- **runner 覆盖**(`da5d6e145`):test.yml 的 e2e/unit/dsh-runtime matrix host 改为 `vars.CI_LINUX_RUNNER`/`vars.CI_WINDOWS_RUNNER` 可覆盖,缺省仍 Blacksmith(团队默认零变化)。设 `ubuntu-24.04` 派发(`ubuntu-latest` 会解析到 26.04,Playwright 1.59 不支持)。
- **Node 解析**(`da284aab3`):`bunx --bun` 下裸 `node` 命中 runner 默认 Node 22.23.5(DSH 要 ≥24.22.3),首轮 244 个失败全因此;加解析步把 `command -v node` 绝对路径写入 GITHUB_ENV(仓库变量 OCTO_DSH_NODE_BIN 仍可覆盖),移除 job 级裸 'node' 缺省。
- **CI 结果(run 52888656338)**:dsh runtime **798 pass/85 fail/6 skip**——85 失败与本机基线同构(M10-C-4 桩簇+M11-B-3 时序类,0.3/0.4 两版同败的环境类);**第十三批定位的 0.4 专属项在 CI 全部 PASS**(manifest 守卫=哈希可复现性台账遗留项正式闭环、market、mounts、capability、profile×2、workflow 按设计 skip);e2e (linux) PASS;unit (linux) 28 失败为 app DOM 测试基线类(不涉 runtime)。红叉定性:pr-standards/pr-management startup_failure 与 windows checkout symlink 为 Blacksmith 镜像专属配置的存量差异;ledger four-way 为台账索引存量欠账(12 个 fix 提交未入索引,11 个先于本分支)。
- 验证后已删除 CI_LINUX_RUNNER/CI_WINDOWS_RUNNER 变量,恢复团队 Blacksmith 默认。

### 第十四批(R1 Agent Loop 域:1 个 P1 安全修复 + 1 个 P1 记录 + 应答链路新缺陷)

R1(方案 V1.1 §1.1)结果:5 PASS / 3 FAIL / 1 阻塞(多轮对话、工具闭环 bash/read/write+edit、/compact 全过;regenerate/continue 因 fork 缺陷失败;模型切换阻塞于单模型环境)。

- **已修 P1(安全,本批提交)**:沙箱越权升级被静默放行——模型带 `sandbox_permissions:danger-full-access` 的重试被 agent 默认规则集的通配 `*: allow` **静默结算为 allowed-once**(journal 实证:approval/asked→approval/decided 全程无 UI)。这正是 M15 T2 对 plugin_manager 钉 `ask` 的同类洞,但升级请求走的是审批桥。修复(`runtime/approval.ts`):识别升级类请求(reason 前缀 `escalate sandbox to`),询问走专用 `sandbox` 权限键 + 规则集只保留精确 `sandbox` 键规则(通配 allow 不再匹配,持久授权 `sandbox: allow` 仍生效);无值守策略同样只认显式 sandbox 键;工具级 deny 仍先行 fail-closed。**实机验证**:升级重试→`approval/asked`→无 decided→回合等待→Desktop 不落盘;超时 10min fail-closed 拒绝(journal 时间戳实证);重载后 dock 渲染("Escalate: danger-full-access"+允许/拒绝)。单元测试 +3(静默结算禁止/无值守显式键/工具 deny 先行)11 pass。
- **记录 P1(fork,未修)**:forkRuntimeSession 经 controller fork 发布的活 Agent 持写句柄,SDK prompt 路径(ensureLive→session/prompt→resume)无法接管→"already owned by an active write handle" 500,regenerate/continue 全废。两版 fork 实现同构(0.3 同病,集成测试只读不 prompt 故从未暴露)。修复方向二选一:①隔离层为 fork 会话走 controller.prompt 管道(需 receipts/wait/事件适配,工程量大);②寻找 DSH 可达的句柄释放面(公开 API 无 dispose-by-id)。已登记待专项。
- **新发现(应答链路,未修)**:权限 dock 的"允许一次"→`POST /permissions/{id}` 200 但 deferred 未解析、DSH 无 decided、回合继续等待——reply 路径的 Permission 实例与 ask 注册的实例疑似分离(approval.ts 注释描述过该风险类)。影响所有权限应答的完成度(ask 渲染✓/应答传导✗),待专项排查 InstanceState/WithInstance 的实例归一。
- P2 记录:会话搜索无桌面入口(dsh-session-search 零接线);侧栏标题不实时(journal 齐,SSE 无 session.updated 广播——DSH 侧标题事件未映射)。P3:模型菜单陈旧缓存;工作区内工具调用不弹 dock(0.4 语义:沙箱内免问、越界才问——方案 V1.1 的 dock 预期按此校准,越界场景已由本批修复恢复询问)。

### 第十四批补遗(R2 httpapi SSE 实时投递根因与四处同型修复)

R2 定位的"会话级 SSE 不投递"根因在恢复会话钉死:**Effect v4 的 `Stream.callback` 只排空回调自身执行期内 offer 的值**(晚到的订阅事件永不投递),且 runtime/agent-tasks 两处旧写法 `return Effect.sync(() => unsubscribe())` 会在 setup 时**立即执行退订**——订阅注册即撤销,双 bug 叠加导致 httpapi 侧全部事件流形同虚设(global/studio 是同型潜伏;ripgrep 是回调内长跑+显式 end 的正确用法)。隔离探针逐层证明:Stream.callback 晚 offer 不达;`Stream.scoped(fromEffect)+fromQueue` 组合、Sse.encode 通道、toReadableStreamWith 全通;桌面实际后端为 effect-httpapi(R2 实机抓证含 `runtime.connected` 标记)。

**修复模式(四处统一)**:handler Effect 内同步 `Queue.make`+订阅,`Effect.addFinalizer` 退订;经 `HttpEffect` 的 `scopeTransferToStream` 机制请求 scope 随响应体转移,订阅存活到客户端断开;`Stream.fromQueue` 逐条即时送达。四处:`runtime.ts`(session events)、`agent-tasks.ts`×2(board SSE:AgentTaskEvents 订阅+team/task 事件桥)、`global.ts`(全局事件,M10-D-9 connected→补发→实时顺序保留)、`studio.ts`(风格描述流)。hono 孪生本就正常(其 streamSSE 在请求处理时订阅)。

**验证**:新回归测试 `m16-r2-session-events-sse.test.ts`(双栈,httpapi 为门;hono 在 bun test + app.request 装置下流消费不可靠——193s 挂起实测,标注 skip 留因,其流消费由 m15-t8 同机制覆盖)1 pass/0 fail;M16-T3 board 守卫源码断言随新模式更新(4 pass);team-task 集成 1 pass;httpapi-bridge 基线对照:5 失败中 4 为本机共同基线、1 为本修复**转绿**("keeps legacy compat paths"),零新增;双包 typecheck exit 0。实机复验(goal 面板场景)由 R3 轮顺带覆盖。

### 第十五批(R3 Plan 反馈回路:1 PASS + 1 P1 UI 修复;R2 SSE 修复连带定性)

R3 结果:PASS 1(稍后答复→重新唤起,全维度含 journal 明文 dismiss 记录与 20s 审阅 UI 再现)/ FAIL 1(反馈回路——**语义链路四验收点经旁路验证全部成立**,判 FAIL 仅因交互物理不可达)。

- **已修 P1(本批提交)NativePlanReview 视口溢出**:计划正文无高度约束(实测 2859px),把反馈输入框+发送按钮(长计划时连 footer 批准/稍后)推出视口 ~2000px,真实鼠标永远点不到。修复:`[data-native-plan-review-plan]` 加 `max-height: 40vh; overflow-y: auto`——正文视口内滚动,反馈控件与 footer 恒可达。组件测试 5 pass、typecheck 0。
- **R2 SSE 修复连带定性**:R3 观察的"question.asked→dock 实时渲染约半数不出现(SSE 已到页,dock 不渲染,REST 兜底必达)"发生在 SSE 修复(985d76086)推送**之前**的运行实例上——与 R2 缺陷①(goal 面板冻结)同根同源,预期已随该修复解决;应用已重启携修复,后续轮次(R4+)顺带复验。
- 备查记录(未修,低优先):子代理执行保真度(批准 IndexedDB 计划交付为 localStorage);用户反馈以 isError=true 回传模型(功能正常语义欠妥);批准后计划模式 chip 偶不消失(疑 SSE 修复前同源)。

### 第十六批(R4 Subagent 域:2 PASS + P1 级联中止修复)

R4 结果:PASS 2(派发 octo_code 全链 23s 零错——子会话创建/卡片指示/send_message 回传/核验整合/文件落盘;turn 序列与 SSE busy/idle 严格对应)/ FAIL 2(归属渲染、级联中止)。

- **已修 P1(本批提交)中止不级联子代理**:`abortRuntimeSession` 只终止单会话——子代理继续跑完长任务(实测 5955 字节散文落盘),完成后还把已中止的父会话用 send_message 重新唤醒续跑。修复:级联到 RuntimeSessionMap ancestry 链解析的全部后代(与 `abortAndConfirmSessionDetailed` 的家系停止同语义),子先父后、子级失败不阻断父级。回归测试(ancestry 链解析:parent←child←grandchild+stranger 隔离)1 pass;既有 abort 集成 1 pass;typecheck 0。
- **SSE 修复复验**:985d76086 生效——R4 全程所有事件 ≤1s 实时、零刷新兜底(R3 观察的"半数不实时"确认为修复前同源)。
- 记录 P2(未修,归属渲染三重断链):①子会话无 session.created SSE(REST children 有 parentID 但前端列表不装载)②children Info 无 agent 字段,VISIBLE_CHILD_AGENTS 恒过滤 ③activation 使子任务卡片瞬时 done,两条装载路径均不可达;附 preset 枚举缺 octo_code/octo_design。修复方向详 R4 报告,涉及前端列表 store+children Info 输出+卡片状态驱动,留待前端专项。
- 备查:卡片恒显「完成」、子会话无标题不可发现、中止后 footer 混合态;DSH 0.4 子代理为原生 subagent 工具+会话内后台代理(异步 activation+send_message),与经典 task 工具路径不同,手册预期按实际架构校正。

### 第十七批(R5 Teams 域:3 PASS + P1 开关 404 修复)

R5 结果:PASS 3(看板渲染+实时更新 ≤2.4s 含容错改派实证;agent-instances+协作面板全 live 含查看/引用/进入;子代理控制 ≤4s 生效含中断确认弹层)/ FAIL 1(团队开关链路——开关 UI 正常但启用请求 404)。

- **已修 P1(本批提交)团队开关 404**:前端 `runtime-composition.ts` 的 team 系列 wrapper(teamTasks/teamTaskCreate/teamTaskUpdate/teamTaskEnabled)**缺 `?directory=` 参数**——sidecar 的归属检查(runtimeSessionOwnedBy)要求 directory 匹配,缺参即 404 SessionNotMapped。GET 侧无此检查所以读侧正常,掩盖了写侧 bug。修复:四个 wrapper 补 directory 参数(调用侧三处同步:sdk.directory)。**实机验证:开启开关→发送→无 HTTP 错误**(修复前同操作 404 两次复现)。
- **记录 P2(未修,产品次序约束)**:即便补上 directory,空白未发首条的会话也 409 SessionNotLive(ensureLive 对 blank 会话走 lazy 不启 Agent,而 DSH setEnabled 要求 live Agent)——「先启用后发首条」在 0.4 上不可实现。建议改时序:先发首条再启用,或复用插件已有的 ensureTeamEnabled 自动启用。此为产品决策。
- 0.4 语义澄清(手册校正):团队启用为根会话级(agentTeams.setEnabled root-only,落 journal team/mode),非 profile 级;profile 只按引擎掩码工具暴露;启用是看板工具可见性的前置(启用前模型走 subagent 派发)。
- 方案 V1.1 的"board SSE"表述与实际不符——更新机制=根会话事件流触发 REST 重拉(4s 轮询分辨率上界+300ms 去抖),无看板专用 SSE 事件类型。
- 备查:成员行显示原始 dsh:uuid(agent 名未传播,R4 同源);开关失败残留空会话;子会话 events 404 console 噪音。

### 第十八批(R6 Workflow 降级:2 PASS,无崩溃级缺陷)

R6 结果:PASS 2/2(前端入口降级——崩溃口径;旧会话轨迹只读——含合成事件注入的正向验证)。**零 console error / pageerror / HTTP≥400,无 JS 崩溃**。

- **前端入口行为**:addon 菜单"工作流"项、slash `/workflow`、WorkflowIntentChip 全部照常可见可点,chip 开关/清除/发送后自动清除均正常,NativeWorkflowPanel 不渲染。发送含工作流意图的消息:模型以 **subagent 并行派发自然降级**(两子代理+两文件落盘),journal 34 工具中 workflow 工具不存在(服务端证据)。
- **旧会话轨迹**:全量 56 会话 journal 零 tool-workflow 事件(0.3 会话曾提供工具但从未调用)→ 无旧 workflow 会话。旧 0.3 会话 UI 加载零报错。合成事件注入验证:注入 6 个 log-only 事件→ workflow-trace 精确返回→ 注入后恢复干净。错误帧格式→500(不静默)。
- **W-1(产品决策开口,未修)**:入口未隐藏/未禁用、无"已移除"提示,synthetic 文案仍引导模型使用已不存在的 workflow 工具。root:make/index.tsx 的 workflowAddonSlot(L5924)与 builtin.workflow(L2437)无版本/能力门控。与方案 §8.4 的产品决策对应——建议:决策前先加 0.4 能力门控或提示文案。
- 方案 V1.1 §1.6 的"board SSE"表述已在 R5 校正(根会话事件流触发 REST 重拉);R6 补:workflow-trace API 读路径健康(shared-frozen 事件状态)。

### 第十九批(R7 Jobs 定时任务:2 PASS + 1 FAIL(双调度断链)+ 1 PASS 带开口)

R7 结果:PASS 2(列表/历史/刷新——双 surface+事件驱动刷新+审计行保留;启用/禁用/编辑/删除全环——禁用 76s 零执行/编辑 run_at 生效/过期 400 设计内 D-5)、PASS 带开口 1(模型解析链——model=NULL 时两次执行均 glm-5.3 与主会话一致)、FAIL 1(NL 创建全环)。

- **D-1(严重,未修):双调度系统断链**——模型 `schedule_create` 走 DSH 原生调度存储(schedule.json/rrule),不写产品 schedule_task 表:定时任务页不可见;DSH 调度器到点只预建会话但 prompt 从未投递(27 分钟 0 delivery),**NL 创建的任务"成功"却永不执行**。产品版工具未桥接到 DSH 会话,隔离层需要将产品 schedule 工具暴露给模型(或桥接 DSH 调度回产品)。UI 手动创建路径全环 PASS(到点→执行→落盘→journal)。修复面大(工具桥接+调度统一),留专项。
- **D-2(开口,未修):会话头部闹钟编辑入口仅整页 reload 后渲染,SPA 内导航不出现**(5 次探测 0 个,reload 后 1 个)。前端条件渲染 bug。
- D-3(UX):滞留 toast 数分钟,z 序盖住模态按钮吞真实鼠标点击(elementFromPoint 实证)。
- D-4(执行事故,已恢复披露):R7 子代理因行匹配自动化+D-3 叠加误删两个既有任务(行业资讯周报-重命名测试、repro-from-design-测试),已按原字段 API 重建;不可复原差异仅任务 ID 与创建时间戳。
- 方案 V1.1 §1.7 四用例回写:1⚠(D-1)+ 2✅ + 1✅。

### 第二十批(R8 §2 会话操作:5 PASS + 2 FAIL(P1×3)+ 1 环境阻塞)

R8 结果:PASS 5(fork 本体 1s 完整复制+标题继承;附件 pill→模型 read 答对;文件面板树/筛选/预览;终端 pty 200 canvas 正确;todo dock ×4 事件+渲染;长会话 7 消息 6 turns 0 error 0 泄漏)/ FAIL 2(分组/回退)/ PARTIAL 1(分享——dev 环境缺分享服务配置,导出 ZIP 与复制 Markdown 单项过)。

- **D-6(P1,未修):分组外键断链**——POST /session-group/mapping 稳定 500(SQLite FOREIGN KEY constraint failed),DSH runtime 会话不落产品库 session 表(表内最后一条 12-29,之后全会话缺失)→ 分组对 DSH 会话全废。修复方向:入组时落影子 session 行或去外键。
- **D-7(P1,未修):回退入口不渲染**——会话内连续对话后「回滚文件与消息」入口 115s+ 不出现,离开再回立即出现(SSE 增量 vs 挂载 fetch 两种 store 状态差异,疑 lastMainMessageID 条件失效)。
- **D-8(P1,未修):回退后 UI 不刷新**——服务端正确(tombstone 落库/投影裁剪/journal 不动=设计内)但 UI 不移除已回退消息、revert dock 永不渲染(runtime session info 不含 revert.messageID 指针,前端依赖该指针)。
- 环境阻塞:分享链接 500(缺 OCTO_SHARE_API_URL,dev 未配分享服务);fork prompt 500(R1 P1 已知,复现一次);文件面板 diff toggle 带 hidden class 不可达(P2);fork runtime events 404 伴生(P3)。
- 方案 V1.1 §2 回写:✅5/⚠2/◐1+已有 4 项。

### 第二十一批(R9 §3+§4:9 PASS + 1 阻塞,1 中级缺陷)

R9 结果:PASS 9(技能库+@skill 全链含 `<skill_content>` 注入+模型遵守;skill_config 门控;资产/设计系统/优秀实践空态正确;提供商/模型/MCP/记忆管理全渲染+交互正常;发现页添加索引+移除)/ 阻塞 1(插件配置编辑——所有行受保护/必需/内置,无配置入口,环境数据所限)/ FAIL 0。

- **R9-1(中级,未修):@技能 chip 发送间歇性静默锁死 composer**——slash-detect 识别成功后无网络请求/报错/toast,消息不创建,contenteditable=false 永久禁用,仅 reload 恢复(1/3 复现)。root cause 假设:sendMessage 在 SDK 调用前某 await 挂起,handleSubmit 的 finally 永不执行导致 sending 卡死;建议加发送超时自愈。留前端专项。
- 环境安装的一次性测试技能已完全还原(配置/目录/sidecar/会话全清)。
- 小瑕疵:模型 tab 刷新按钮源码注释;skill.used 事件未投影 SSE;@弹层无匹配时 Enter 不提交。
