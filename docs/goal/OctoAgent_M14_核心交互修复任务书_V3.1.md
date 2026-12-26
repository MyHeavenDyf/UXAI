# OctoAgent M14 核心交互修复任务书

**V3.1 · 2026-12-26 · 一次完整交付（P0 优先）**

| 项目 | 约定 |
|---|---|
| 分支 | MyHeavenDyf/UXAI · `exp/harness-base-switch` |
| 评审基线 | [7c58656f3](https://github.com/MyHeavenDyf/UXAI/commit/7c58656f3da3ae8609091151e936161f9c2f7cd8) · DSH 0.3.0-rc.2 |
| 适用范围 | Make、Insight 的 DSH 会话，以及直接相关的命令处理、队列和协作组件 |
| 使用方式 | 替代 M14 V3.0。V3.1 对本版第 1.1 节的五处分歧作出决定，其余 T/V 编号和基线不变 |
| 明确排除 | 交付件分享及其模拟链路（不改分享接口、按钮或接收端，不作为本次验收条件）；不为 Insight 新增第二个队列投递方或“立即指导”；不新建调度器、工作台、审阅页或权限系统 |

**验收目标**　用户输入的命令按原意执行，附件与草稿不丢，回退后继续对话使用正确上下文，切换会话不会误操作其他任务，正在进行的协作可以被发现并控制。另在普通项目中，/goal、/plan 及其后续模型轮次仍能获知产物目录，同时目标正文保持纯净。

## 1. 本版修订与取舍

### 1.1 相对 V3.0 的五项决定

这些是 V3.0 在执行前会卡住的规格点，本版直接给出结论。实现时不得再按旧表述重新选择。

| 编号 | V3.0 的问题 | 本版决定 |
|---|---|---|
| R1 | T1 要求把工作区约束改走“已有会话或模型上下文通道”，但当前 `[Artifact Folder]` 只通过消息前缀或命令 parts 进入模型，没有现成的按会话上下文通道 | 明确允许在现有 runtime plugin / DSH prompt section 中补一个最小的按会话只读上下文能力，承载 Workspace 与 Artifact Folder 声明。该上下文必须能进入 `/goal`、`/plan` 后续模型轮次，但不得进入 `/goal` 的目标正文、控制命令或命令参数；若复用现成 DSH prompt section 能力即可实现，不改 DSH 源码 |
| R2 | T3 一方面说首条回退会删除会话，另一方面要求“从这里继续”不删除原会话，V05 又要求源记录完整 | 首条回退也不删除源会话。首条之前没有可复用的 before Fork，允许新建空会话或等价分支并在新会话继续；原会话、文件和历史版本保留且可再次打开。只有用户显式执行删除操作时才调用删除会话。V05 增加首条回退检查 |
| R3 | T5 要求“复用 Make 的编辑、删除和立即指导”，V07 又说“按两端已有操作验证”，但 Insight 只有本地队列的删除/回填，没有原地编辑和立即指导 | 不为 Insight 新增“立即指导”或第二个投递方。Make 的编辑、删除、立即指导保持现状并回归；Insight 保留本地队列、附件快照与现有发送机制，本次只验收回执匹配、停止保留、删除/回填编辑及已消费项保护。V07 按两端现有操作验证 |
| R4 | T6 只引用了前端三处代码，但计划模式状态与计划正文需要经过桥接才能到达产品 | 增加最小桥接任务：把 DSH 的 `plan/mode` 状态暴露给产品，并让 plan-review 问题携带计划正文。当前问题映射只保留 question/header/options 等字段，`detail` 被丢弃；事件桥接也没有映射 `plan/mode`。复用现有输入区和问题 dock，不新建审阅页、权限系统或计划工作台 |
| R5 | 真实运行时用例在 `OCTO_DSH_BIN` 未设置时会整组 skip；V09 不指向具体用例；V10 只取 30 次样本；“两套路由”指代不清 | 验收固定 DSH 0.3.0-rc.2，必须设置 `OCTO_DSH_BIN`，skip 不计通过。V09 指向具体 M13 用例；V10 每场景至少 100 次切换；“两套路由”改为“实际启用的 `session.command` 入口”，两页共用同一组装/判定逻辑 |

### 1.2 保留的取舍

当前代码已经有冷目标读取与继续、原生工具执行前校验、Make 重新生成 Fork、Insight 停止保留队列、Todo 面板及后台日志尾部展示。保留这些实现。以下结论来自源码静态复核，运行时表现以本次验收为准。

| 上轮建议 | 本版决定 |
|---|---|
| Plan Mode 完整新界面、动态权限管理 | 保留现有命令和审批。补模式可见性、退出与实际审批验证，不新建审阅页或权限系统。计划正文与状态经现有问题 dock / 输入区呈现 |
| 首轮预设 Teams、子 Agent 引用、完整执行轨迹 | 不新增配置、引用协议或工作台。保证现有团队开关和成员入口可用 |
| Make 与 Insight 队列统一 | 统一停止、回执、失败保护。沿用各自队列；只保留已经支持的立即指导，不为 Insight 新增第二投递方 |
| 新建统一事件服务、全面改造协作面板 | 当前已过滤 part.delta 等高频事件。先测新增成员能否及时出现和实际请求数，复现后局部修复 |
| 历史回退全面改为 Fork | 普通重新生成已有 Fork。只补显式回退后的分支连续性与数据保护；首条回退改用新建会话/等价分支，不删除源会话 |

## 2. 开发任务

### T1　命令文本与系统上下文分离

**风险**　Make 会向命令 parts 添加工作区或产物目录说明，后端会将额外文本拼入命令行。DSH 对 pause、resume、clear 做完整匹配。多出的说明可能使控制指令被当作创建目标，或污染用户保存的目标正文。此外，Make 在识别命令前会用 `replace(/  +/g, ' ')` 压缩连续空格并 `trim()` 用户文本，目标正文中的缩进会被破坏。

依据见 [make/index.tsx L4710](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/pages/make/index.tsx#L4710)、[make/index.tsx L4781](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/pages/make/index.tsx#L4781-L4789)、[runtime/session-view.ts L708](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/opencode/src/runtime/session-view.ts#L708-L744)、[DSH Goal 解析规则](https://github.com/deepseek-ai/deepseek-harness/blob/17ffa58bc3de6516d8963d26fa49821feb41b29e/packages/goal/command-goal/src/index.ts#L35-L46)。

- [ ] 在现有命令组装位置建立显式分类：原生控制命令、带正文的目标或规划指令、普通消息、技能。控制命令（如 `/goal` 查询、`/goal pause|resume|clear`、`/plan off`）只传原始指令，不附工作区提示、文件清单或技能展示文本。不要通过字符串截断、压缩连续空格或 `trim()` 清洗用户正文。
- [ ] 创建和编辑目标时保留用户换行、缩进和正文中的斜杠。工作区约束改由按会话模型上下文承载（见 R1）；不得把目录规则写进目标。上下文必须让后续 goal/plan 模型轮次看到产物目录，但不得污染命令参数。不能无损传递的输入须在发送前明确说明。
- [ ] Make 和 Insight 共用已有后端处理能力。先确认当前实际启用的 `session.command` 入口；仓库里若存在 httpapi 与 instance 两套实现，只处理实际启用且受影响的实现，并保证两页结果一致。拒绝、未知结果均不能触发普通提示词兜底重发。保持既有多技能选择行为。
- [ ] 把命令分类与正文/上下文组装抽成两页共用的纯函数或等价可测入口，V01、V02 从该入口及实际页面复核，避免页面内各写一套。

### T2　附件、引用与草稿按提交结果处理

**风险**　Insight 的目标和规划命令没有传入已选附件与引用。Make 在命令完成前清空附件，失败分支主要恢复文字。

依据见 [insight/index.tsx L796](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/pages/insight/index.tsx#L796-L816)、[insight/index.tsx L2200](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/pages/insight/index.tsx#L2200-L2217)、[make/index.tsx L4643](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/pages/make/index.tsx#L4643-L4663)、[make/index.tsx L4826](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/pages/make/index.tsx#L4826-L4834)。

- [ ] 复用普通发送路径已有的附件快照与选模信息。Insight 发送带正文的 `/goal`、`/goal edit` 或 `/plan <message>` 时，确认图片、模型和推理档位进入实际请求。能力不支持的文件或引用保留在编辑器并说明原因。禁止仅用文件名冒充已读取附件。
- [ ] 发送成功只清理该次提交的输入。拒绝时恢复原草稿、图片、文件、技能及引用；异步返回不得覆盖用户后续输入。超时先核对回执，避免重复创建目标。
- [ ] 纯控制命令不消费无关附件。用户有附件时保留待用或解释后阻止提交，不静默丢弃。

命令与附件的行为边界按 DSH 0.3.0-rc.2 的既有能力实现，不新增协议：

| 输入 | 类型 | 附件与模型行为 |
|---|---|---|
| `/goal`、`/goal pause`、`/goal resume`、`/goal clear`、`/plan off` | 纯控制 | 不消费附件；DSH 本身会拒绝部分带附件的控制命令，产品须完整保留输入并说明，不静默清除 |
| `/goal <objective>`、`/goal edit <objective>` | 带正文的目标命令 | 图片按命令附件通道传入；其他文件或引用不支持时保留并说明；模型/推理档位进入实际请求 |
| `/plan <message>` | 带正文的规划命令 | 同上；`/plan off` 不在此列 |

### T3　回退后刷新或切换会话仍从正确位置继续

**风险**　Make 将编辑器文档保存到本地，但待 Fork 位置仅存于组件状态，离开会话会清除。底层 revert 只隐藏消息，模型上下文仍保留。回退到首条消息另有删除会话的处理。

依据见 [make/index.tsx L2391](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/pages/make/index.tsx#L2391-L2419)、[make/index.tsx L2460](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/pages/make/index.tsx#L2460-L2482)、[make/index.tsx L2646](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/pages/make/index.tsx#L2646-L2698)、[runtime/session-view.ts L2729](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/opencode/src/runtime/session-view.ts#L2729-L2748)。

- [ ] 从历史位置继续时，优先复用现有 before Fork。可立即创建分支并在分支编辑，或将边界随草稿一起恢复。选用改动更小的一种，不维护两套状态。首条回退没有可复用的 before Fork，改用新建空会话或等价分支；无论哪种方式，都不得删除源会话、文件或历史版本。
- [ ] 目标位置失效或分支创建失败时保留原草稿，阻止静默发回旧上下文。普通重新生成、从这里继续、首条回退均不删除原会话、文件或历史版本；只有用户显式删除才删除。显式文件回退须让用户知道影响范围，沿用现有确认机制。
- [ ] 覆盖首条、中间轮、最后一轮。核对实际模型请求中的历史内容，不能仅以界面隐藏作为成功依据；同时核对源会话仍可打开且文件未被删除。

### T4　会话切换时保证团队开关操作对象正确

依据见 [components/native-agent-panel.tsx L654](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/components/native-agent-panel.tsx#L654-L704)。当前开关异步读取后直接回填，首次挂载时会话元数据可能尚未就绪。

- [ ] 复用 GoalBar 已有的请求代次保护，核对工作区、会话和最新请求。元数据就绪后补读，切换时重置旧的确认、错误和等待状态。
- [ ] 团队模式尚未读到时不猜测为关闭，显示读取中或未知。提交确认必须针对打开确认框时的根会话。若用户已切换会话则取消旧确认；在途结果不得覆盖新会话。已开启的团队发生关闭时，提示保留历史任务及对后续协作的影响。

### T5　队列回执按身份匹配

依据见 [components/native-queue-dock.tsx L135](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/components/native-queue-dock.tsx#L135-L151)。现有一对一匹配仍允许正文相同的记录先于精确 ID 命中，存在错误隐藏待确认项的风险。没有证据证明宿主已丢失消息。

- [ ] 先完成全部可靠标识匹配，明确 ID 冲突时禁止按正文配对。只有缺少可比标识且无歧义时才使用兼容匹配；否则保留待确认状态，禁止自动重发。
- [ ] 两端普通停止均保留未执行输入。Make 的编辑、删除和立即指导保持现状并回归；已消费项不再接受重复操作。Insight 保留本地队列、本地附件快照和现有发送机制，不引入第二个投递方；验证其停止保留、删除/回填编辑与回执匹配，不要求新增立即指导。

### T6　补齐最小可见反馈，按实测修复性能

依据见 [components/native-agent-panel.tsx L784](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/components/native-agent-panel.tsx#L784-L803)、[components/native-agent-panel.tsx L875](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/components/native-agent-panel.tsx#L875-L936)、[components/native-agent-panel.tsx L1099](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/app/octoapp/components/native-agent-panel.tsx#L1099-L1132)。计划模式的现状另有桥接缺口，见 R4 及 [event-bridge.ts L683](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/opencode/src/runtime/event-bridge.ts#L683-L724)、[question.ts L84](https://github.com/MyHeavenDyf/UXAI/blob/7c58656f3da3ae8609091151e936161f9c2f7cd8/packages/opencode/src/runtime/question.ts#L84-L108)。

- [ ] 把 DSH 的 `plan/mode` 状态暴露给产品。进入原生规划模式后，使用已有输入框区域显示当前状态和退出操作，以运行时确认状态为准；刷新或重启后恢复真实状态，读不到时显示未知，不显示为关闭。退出继续使用 `/plan off`，不新建审阅页或权限系统。
- [ ] 计划需可查看、修改意见、批准或拒绝。把 `exit_plan_mode` 运行时审阅问题中的计划正文带到现有问题 dock（可用 `detail`/工具参数），补齐当前被丢弃的正文；批准、继续规划及自定义反馈继续走现有问题回答通道。已有入口能满足就直接复用，批准计划不改变当前工具权限。
- [ ] 验证同一 busy 状态下稍后创建的成员和后台任务是否可见。若入口未出现，优先复用已有结构事件触发一次按需刷新。检查已有子会话进入、返回、追加要求以及作业停止的真实反馈。
- [ ] 只处理实测的漏更新、重复请求或监听泄漏。保留无数据时收起、长日志显示尾部和终态停止轮询。等待用户、执行中、停止待确认及失败使用现有文案区域，不新增进度条或轮询计时器。

## 3. 统一验收

### 3.1 验收环境

- 使用真实 DSH 运行时与可控模型。DSH 固定为评审基线对应的 0.3.0-rc.2，必须用 `OCTO_DSH_BIN` 指向该二进制；未设置导致整组 skip 的，不计为通过。记录二进制路径与版本。
- 可控模型优先复用现有 fake-llm 测试插件（`packages/opencode/test/runtime/fixtures/fake-llm-plugin`）或同等能力的记录型模型；验收记录须给出实际模型 ID、推理档位和模型输入中与断言相关的片段。
- 优先复用已有测试，缺失部分补断言。命令用例必须从实际页面或同一套前端组装函数发起，避免直接调用后端漏掉输入污染；若为此抽出了共用函数，在记录中注明。
- 每条验收记录写明执行入口、实际执行用例数、skip 数、命令与环境。未测平台或无法运行的项目明确标注，不以旧版本结果代替。

### 3.2 验收矩阵

| 编号 | 操作 | 通过标准 |
|---|---|---|
| V01 | 代码工作区和普通项目分别执行 /goal 查询、创建、暂停、继续、编辑与清除 | 查询不创建，控制命令不触发普通模型请求；目标正文只含用户输入（含换行、缩进与斜杠），无系统说明；普通项目的 goal 后续模型请求能看到产物目录的只读上下文；命令与按钮效果一致，无额外普通模型请求 |
| V02 | 输入“解释 /plan 和 /goal”，再进入规划、提修改意见、拒绝、批准及 /plan off | 普通文本不执行命令；模式可见、可退出，刷新或重启后状态与运行时一致；计划正文可查看且与运行时一致；批准前不实施，批准后只执行一次，批准不改变工具权限 |
| V03 | Make、Insight 分别用图片和引用发送目标与规划命令 | 带正文的 /goal、/goal edit、/plan 将图片送入实际请求，模型 ID 和推理档位正确；纯控制命令不消费附件；不能支持时明确拒绝且完整保留输入 |
| V04 | 提交后立即输入下一条，再模拟命令被拒、超时或响应迟到 | 原草稿和附件可找回，新输入不被覆盖，无重复提交 |
| V05 | 从首条、中间轮、最后一轮回退，分别 Ctrl+R、切换会话再返回、注入 Fork 失败 | 下一轮请求不含回退点之后的唯一标记；失败不向旧会话发送；首条回退也不删除源会话；源记录及文件完整 |
| V06 | A 开启团队、B 关闭，快速 A→B→A，打乱接口返回顺序，确认中切换 | 开关与真实状态一致，无跨会话写入；首次元数据晚到也能正常显示；模式未读到时不显示为关闭 |
| V07 | 两条同文不同附件消息逆序确认，分别执行停止、删除及两端现有队列操作（Make 另测立即指导） | 回执归属准确，停止不清空队列；已消费项不重投；按两端现有操作验证，Insight 不新增投递方 |
| V08 | 一个持续运行的目标中途创建成员与 Jobs，展开查看，切换会话后返回 | 无需手动刷新即可发现；成员导航正确，日志最新错误可见，停止未知不展示成功 |
| V09 | 原生目标暂停后重启，旧计划存在待补偿操作；同时复跑原有隔离测试 | 用户可直接继续，原生任务不自启，旧补偿只影响原任务。至少复跑 `m13-goal-lifecycle.integration.test.ts`（a paused goal stays disarmed across a runtime restart and does not auto-continue）与 `m13-a09-a31-restart.integration.test.ts`（old and native families restart together without cross-compensation），并记录受影响的隔离用例 |
| V10 | 相同环境对照基线与候选版本，普通会话、1 主 3 子展开和折叠各切换 100 次 | 记录点击至内容可交互的 P95、请求数和监听变化。基线从 7c58656f3 构建，使用同一 DSH 二进制与模型。折叠后无持续明细读取，监听不累积。可复现的明显回退需定位 |

### 3.3 性能与证据规则

性能数据只用于判断是否需要修改。P95 恶化超过 10% 时同条件复测，排除环境抖动；样本量不足或差异落在阈值附近时，扩样至每场景至少 200 次复测，仍复现才认定为回退。后端历史读取耗时不能代替 UI 切换耗时。未测平台明确标注，不以旧版本全量结果代替本次验证。

## 4. 交付要求

同一候选提交交付代码差异及一份简短验收记录。列出 SHA、环境、DSH 二进制与版本、命令、实际执行与跳过用例、测试结果、必要截图、未验证项和遗留风险。沿用项目已有检查，不新增测试平台，不要求真实供应商调用、DMG 打包或重新运行所有历史场景。发现错误执行、数据丢失、跨会话操作或重复副作用时，修复并复验后再判断是否可合入。

执行顺序按 P0 → P1：先完成 T1–T3（命令污染、附件丢失、历史上下文错误）并自测，再完成 T4–T6；P0 未全部通过前不做 T6 的性能优化和收尾。最终仍按同一候选提交一次交付。

### 可直接交给 DSH 的执行指令

> 在 UXAI 的 exp/harness-base-switch 分支，以 7c58656f3 为基线，按本任务书 V3.1 完成 T1–T6 和 V01–V10。先对照基线核查最新变更，保护工作区已有修改。按 P0（T1–T3）→ P1（T4–T6）推进，P0 未通过前不做 T6 的性能优化。T1 若需要，允许在现有 runtime plugin / DSH prompt section 中补最小按会话只读上下文，但不得把目录说明写进目标正文、控制命令或命令参数。T3 首条回退也不得删除源会话；T5 不为 Insight 新增第二投递方；T6 需补 plan 状态与计划正文的最小桥接。验收前将 OCTO_DSH_BIN 指向 DSH 0.3.0-rc.2，skip 不计通过。先复现再修复，已经解决的路径补证据即可。优先修复命令被污染、附件丢失、历史回退后上下文错误。沿用现有队列、原生能力、权限和 UI，不新建调度器或工作台，不涉及交付件分享。连续完成开发、自测、自查和修复，按同一候选提交交付代码差异与验收记录。无法实测的项目注明原因，不自行合并、发布或删除历史数据。
