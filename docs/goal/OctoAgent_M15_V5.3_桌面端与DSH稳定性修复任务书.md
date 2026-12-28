# OctoAgent M15 V5.3｜桌面端与 DSH 稳定性修复任务书

2026-12-28 · 修订自 V5.2 · 同一候选分阶段收口 · 待实施、待验收

| 项目 | 约定 |
| --- | --- |
| 分支与基线 | [MyHeavenDyf/UXAI · exp/harness-base-switch · 4806f523e](https://github.com/MyHeavenDyf/UXAI/commit/4806f523e0b450e7ef24f1ac65930526f3380290) |
| 增量范围 | [0a5bd3334 至 4806f523e](https://github.com/MyHeavenDyf/UXAI/compare/0a5bd3334...4806f523e) 的 5 个提交、48 个文件 |
| 既有要求 | [M15 V5.1](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/docs/goal/OctoAgent_M15_DSH原生能力对齐与稳定性修复任务书_V5.1.md) 的原生能力边界及 29 项回归编号继续有效。本轮执行 F1–F8，已满足的功能保留。本轮不修改 DSH 源码、不升级 DSH 版本。 |
| 既有证据 | [验收记录 V2](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/docs/goal/OctoAgent_M15_DSH原生能力对齐与稳定性修复验收记录_V2.md) 对应 `b8925ddf4`，不能覆盖最新文件刷新及桌面打包改动；其中 T5 已按“未复现”记录。 |
| 运行时 | DSH 0.3.0-rc.2。记录候选实际加载的前端、服务端、DSH、Node 版本及构建来源。 |
| 交付方式 | 同一候选提交；P0 证据在候选内关闭，P1 平台、性能和企业环境证据可分阶段收口；最终只提交一份新的统一验收记录。 |

**V5.3 相对 V5.2 的修订**：① F1 按 4806 中已可定位的 `modelsApiHeaders → createSdkForServer → 本地服务 configureModelsApiHeaders` 链路重写；复现要求处于已登录状态，并记录完整的 `Access-Control-Request-Headers`，修复按实际请求头集合收口，不只处理 `uiplustoken`。② 恢复 V5.1 的“同一候选、证据分阶段收口”，不再以“一次全部验收”为交付前提；明确 P0 关闭、F7 未复现和未测项的处理。③ 明确 29 项映射只是回归索引，各 F 验收段的新证据是必交项。④ 补充 F2 目标 profile、F4 会话级桥接的并发保证、F7 若根因在 DSH 的处理、V3 验收记录和执行前置条件。范围 F1–F8、29 项编号及 DSH 边界不变。

## 一、交付目标

打包客户端在已登录状态能连接本地服务，模型目录与调用正常。第三方插件只能按用户最后确认的来源安装。目标恢复提示与实际运行一致。附件及工作流意图只作用于所属请求。长会话能找回已完成的工作流。父子 Agent 的消息和文件刷新在并发输出时保持稳定。

| 编号 | 风险 | 本轮工作 | 评审依据 |
| --- | --- | --- | --- |
| F1 | P0 | 打包后本地 API 的跨域预检：SDK 模型头注入集合未被允许 | 用户已有报错；注入链已可定位，需按实际请求头收口 |
| F2 | P0 | 插件预检结果与实际安装来源一致 | 旧检查请求可在输入变更后回写，需复现竞态；目标 profile 身份需显式核对 |
| F3 | P0 | Goal 恢复回执不误报 | 纯函数复现 active 且 disarmed 被判为成功 |
| F4 | P0 | 上传清单与单轮意图隔离 | 纯函数确认清单进入稳定上下文，模型侧影响待实测；同会话命令并发待核实 |
| F5 | P1 | Insight 工作流排队与指导 | 本地队列缺少工作流快照，页面行为待验证 |
| F6 | P1 | 长历史工作流恢复 | 纯函数复现只有结束事件时结果为空 |
| F7 | P1 | 父子回复重复、大文本闪烁 | 用户反馈，当前分支尚未实机复现；V2 记录 T5 未复现 |
| F8 | P1 | 文件刷新、目录权限与桌面性能 | 最新改动需打包实测 |

P0 和 P1 均在同一候选交付。修复已确认的缺陷，待验证问题先采证。DSH 继续负责 Plugin、Workflow、Jobs、Goal 和执行生命周期。Octo 负责产品映射、交互、企业资源与可观测性。优先复用现有服务和组件；不新增执行引擎、历史数据库、命名工作流目录、全局重试框架或交付件分享。

本轮明确不做：

- 不修改 DSH 源码、不升级 DSH 版本。若 F4、F6 或 F7 证实需要 DSH 内部改动，提交派发、事件或接口证据及影响评估，另立 DSH 变更任务，不混入本候选。
- 不通过放宽 CORS 到任意来源或任意请求头、关闭 webSecurity、关闭本地服务认证或控制台脚本绕过实现修复。
- 不按文本去重、不隐藏合法中间步骤、只保留最后一条消息或重写整个消息渲染层。
- 不以扩大固定窗口常量、无界循环、新增历史数据库或第二套工作流执行系统解决历史缺失。

### 1.1 交付与关闭规则

本轮不要求把 V5.1 的 29 项全部重跑。必交项是 F1–F8 各自的复现、修复和证据，以及 29 项中受影响路径与待补边界的结论。29 项映射表只是回归索引，不能替代各 F 验收段要求的新证据。

| 范围 | 关闭要求 |
| --- | --- |
| P0 F1–F4 | 已确认的代码缺陷必须修复；至少有能在当前候选重复执行的行为测试，以及受影响的真实 DSH 或打包桌面关键路径证据。若采证证明并非缺陷，以记录的原始证据关闭，不伪造修复。P0 未关闭不得放行。 |
| F5、F6 | 已确认缺陷，必须修复并补行为测试；页面或真实 DSH 证据可以后补，但最终记录只能标为未测或未完成，不得称为通过。 |
| F7 | 先复现。未复现时提交环境、输入、次数、工具名、事件序号和录屏或事件证据，保留用例并标为未复现，不做猜测性修改。复现后按层级修复；根因在 DSH 内部时不在本候选修改 DSH。 |
| F8 | 以 4806 已有改动做打包回归、TCC、性能和 Windows 验证；发现回归才修复。Windows 未执行时单独标记未测。 |

本轮提交定义：同一候选提交代码、行为测试、P0 证据和新的统一验收记录；P1 可以带有明确标注的未测或未复现项。完整验收要求适用项全部有证据并通过；未测、未复现和仅源码断言都不能转写为通过。候选 SHA 变化后，受影响证据必须重跑。

## 二、F1–F8 开发要求

### F1　修复打包环境的跨域预检

[HTTP API 中间件](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/opencode/src/server/routes/instance/httpapi/server.ts#L103-L134) · [Origin 校验](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/opencode/src/server/cors.ts) · [服务端入口](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/opencode/src/server/server.ts) · [模型头生成](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/network/models-api.ts#L125-L136) · [本地 SDK 包装](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/utils/server.ts#L21-L55) · [健康检查](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/utils/server-health.ts#L83-L93) · [本地消费](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/opencode/src/server/routes/instance/httpapi/handlers/session.ts#L545-L565)

**已定位的链路**（以 4806 为准，仍需实际抓包确认完整集合）

- 渲染端 `modelsApiHeaders()` 从 localStorage 读取 `uiplustoken`、`userInfo.thirdToken`、`userInfo.account`；配置了模型 API 地址时，还会附加 `x-opencode-models-api-source` 和 `x-opencode-models-api-url`。
- `createSdkForServer()` 把上述头并入本地 SDK 客户端的请求；健康检查也使用同一创建路径。
- 本地服务在 session、provider 等请求中调用 `configureModelsApiHeaders()`，使用这些头配置模型 API。
- Electron 的 `webRequest` 拦截默认只匹配 `apiBaseUrl` 的企业域名，不覆盖 `127.0.0.1` 或 `localhost`；本地预检的来源是渲染端 SDK，不是该拦截器。只有设置 `OCTO_AUTH_INJECT_URLS` 或 `apiBaseUrl` 无法解析时，注入范围才会扩大。
- Effect HttpApi 与 legacy Hono 的允许头列表都没有上述模型头。

**复现**　保存用户报错的原文、截图或脱敏日志。先登录，确认 localStorage 中 `uiplusToken` 以及实际存在的其他模型头来源；另记录一次未登录状态作为对照。在打包版从 `oc://renderer` 请求实际动态端口的 `/global/health`。记录 OPTIONS 的 Origin、完整的 `Access-Control-Request-Headers`、返回的允许头及后续业务请求是否发出。继续核对全局事件流、会话、模型目录与模型调用、插件查询和工作流历史，记录影响范围。若健康检查未携带模型头，改用携带同一 SDK 客户端头的本地 API 请求复现并记录原因。禁止记录凭据值。

1. 以抓到的 `Access-Control-Request-Headers` 为唯一依据，逐项追踪发送方和本地消费方；不要只修 `uiplustoken`。核对 Effect HttpApi、legacy Hono 和实际打包启用的服务端，避免只改开发环境。
2. 若某头只用于企业后端、上报或上传，将注入范围限制到明确的企业目标，不让它进入本地 SDK 请求。若本地服务确实消费该头（当前代码显示模型头在 session、provider 处被读取），在不删除必要功能的前提下，为本地受信任路径放行对应请求头；能按路径收敛的优先收敛。
3. 不关闭 webSecurity，不设置任意来源或任意请求头通配，不通过控制台脚本规避。保留既有的目录、工作区、鉴权、事件恢复、幂等和票据请求头，保持 Origin 信任边界与本地服务认证。同步检查企业请求的模型、登录和上传能力不被破坏。
4. 若最终采证显示无需预检或没有任何多余头，记录原始证据并按证据关闭；不得为统一格式添加不必要头。

**验收**　已登录冷启动及刷新后健康检查成功、SSE 能建立并收到事件、新建会话及发消息正常、模型目录与模型调用（环境允许时）正常，至少一次插件查询和工作流历史查询成功。记录完整请求头与允许头匹配；非允许来源不能因此获得读取权限。保留自动化预检回归及打包版脱敏网络记录。实际打包启用的后端路径必须通过；若两套后端可按开关切换，两套都要回归。

### F2　让插件预检结果真正失效

[检查与安装确认](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/components/settings-plugins.tsx#L508-L541) · [输入变更](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/components/settings-plugins.tsx#L868-L904)

**复现**　开始检查 A，延迟返回。输入改为 B，不点击第二次检查，再返回 A 的结果。重点覆盖这个时序；只测试两次检查逆序返回无法发现本问题。

- 复用并扩展现有请求版本号。来源、版本、Registry、目录、索引、预填内容或目标 profile 改变时，使在途检查失效，清空旧结果并正确结束等待状态。过期响应的成功、失败及 finally 都不能覆盖新状态。
- 最终确认核对当前来源、检查时的目录和目标 profile。保持市场、手动、本地选择和对话预填各自的来源身份。目标 profile 必须是可验证的标识；若现有检查结果没有该字段，补充该字段或等价的检查身份，不能从当前 UI 状态推断。缺少必要检查时要求重新确认，不默认安装旧包。
- 保留原生单次审批和防重复提交。`waitForInstall` 返回 null 时回读安装列表，不能推断成功或取消。原任务尚活跃时不重复安装。

**验收**　上述 A→B 无再次检查时安装调用为零。重新验证 B 并连点确认时仅一次 B。另测同名切仓库、跨目录、目标 profile 变化、关闭重开、旧请求晚到和拒绝安装。断言真实传入管理器的来源及调用次数。

### F3　修复 Goal 恢复误判

[回执函数](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/utils/command-receipt.ts#L76-L95) · [Make](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/pages/make/index.tsx#L1812-L1832) · [Insight](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/pages/insight/index.tsx#L905-L927)

在两端共享的判定逻辑中保留 `live`、`phase`、`activation` 等原生信息。区分“请求已接收”“目标已保留”和“正在执行”。正常请求不增加固定预读，超时后使用原会话已有查询路径核对一次，不自动重发。DSH 0.3.0-rc.2 中恢复后的 active 目标可能是 disarmed，不能仅凭 `phase === "active"` 判定恢复成功。

| 模拟结果 | 必须观察到的反馈 |
| --- | --- |
| resume 后 active、disarmed，或已确认没有活跃运行 | 不将恢复执行判为成功。显示目标已保留，允许核对后继续 |
| 激活信息缺失、读取失败或目标已被替换 | 结果待确认，保留目标与草稿，不改写新目标 |
| 已有可靠证据表明目标恢复 | 更新真实状态，连续点击不会额外启动一次 |
| clear 返回明确 null 与缺少 goal 字段 | 前者可确认已清除，后者不能判成功 |
| 原生拒绝或响应迟到 | 显示具体原因，只影响原请求，不覆盖新输入 |

**验收**　补真实结构的判定测试和两端超时交互测试，至少覆盖一次冷启动 Goal 继续执行。保留已经修好的 clear 逻辑。

### F4　将附件清单从稳定上下文分离

[Make 上传清单](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/pages/make/index.tsx#L4987-L5037) · [上下文分类](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/opencode/src/runtime/session-view.ts#L717-L739) · [命令执行与清理](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/opencode/src/runtime/session-view.ts#L2532-L2544) · [运行时上下文](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/octo-runtime/index.js#L956-L972)

- 在组成消息时分开工作区指令与 `manifestText`。工作区走原会话通道，清单、插件及工作流选择走单轮通道。使用明确元数据区分，禁止通过搜索正文猜测，也不将清单拼入 Goal 目标正文。
- 保持先校验再写入。优先原生请求级传递。当前桥接的 `/session/context`、`/session/turn-context` 以会话为键；若没有原生请求级接口，本轮在宿主侧对同会话命令做串行化或等价的请求归属控制，确保 A 的结束或清理不覆盖 B 的材料，取消或拒绝不污染下一轮。不修改 DSH 源码。
- 保留历史引用及目标确需的持久信息。

**验收**　使用带唯一标记的实际上传清单，检查成功、文件失效、取消、排队及交错完成后的请求。原轮可读，下一轮和 Goal 续跑不再额外注入旧清单，工作区指令完整。覆盖同会话命令并发。仅测试模拟的 plugin 和 workflow 两个字段不能通过。

### F5　补齐 Insight 工作流排队快照

[入队逻辑](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/pages/insight/index.tsx#L2574-L2621) · [队列定义](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/pages/insight/utils/send-queue.ts) · [实际投递](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/pages/insight/utils/queue-drain.ts)

- 沿用 `pluginTool` 快照机制，将前台或后台意图绑定到具体队列项。异步搬运附件前固定原会话、目录与选择；成功入队仅清理已提交草稿的选择。失败保留原稿，避免覆盖用户新输入。
- 普通出队、编辑回填、立即指导、页面卸载后的全局投递共用同一意图。恢复旧队列时字段缺失视为未选择。确认原生工具实际调用后才显示运行记录。
- 不引入命名工作流目录或第二套执行系统。工作流意图只表达本轮是否使用 DSH `workflow` 工具及前台或后台方式。

**必测**　A 正在生成时，B 选后台工作流并带附件入队，C 发送普通消息（同一会话排在 B 后，或另一会话；记录清楚）。切会话再返回。B 的实际模型输入只携带一次后台意图，C 不继承。再测前台、改为指导、撤销、拒绝和附件快照期间切换目录。对照 Make 既有行为。

### F6　长会话中保留工作流记录

[尾部窗口读取](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/opencode/src/runtime/session-view.ts#L1662-L1702) · [事件重建](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/utils/workflow-runs.ts#L86-L145) · [面板](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/components/native-workflow-panel.tsx#L56-L128)

保留普通会话不加载 Workflow Trace 和首屏有界读取。优先复用消息所属轮次、原生事件及现有分页游标。按用户查看的历史或明确的加载动作补读，不在打开会话时扫描整份日志；面板需提供加载更早记录或回到所属轮次的操作，不能只提示不完整而无后续操作。

| 场景 | 验收标准 |
| --- | --- |
| 仅收到带有效 runId 的结束事件 | 至少保留可识别终态摘要，缺失信息标为待补全。迟到的开始事件合并成同一节点 |
| 整次运行早于末尾 5,000 条事件 | 回到所属轮次或按需加载更早记录后可找回，不能只提示不完整而无后续操作 |
| 最后一条事件恰为 run-end | 按原生游标包含关系验证窗口边界，不漏最新终态 |
| 同名运行交错、乱序、跨页 | 终态不回退，不重复创建。仅在证据唯一时关联 Job，无法确认时允许独立查看 Jobs，禁止猜测后定向停止 |

覆盖 20,000 条事件中前段已有运行、单次运行跨度超过 5,000 条、刷新、断线重连和历史连续翻页。禁止仅扩大常量、无界循环或新增历史库。保留 V5.1 的本轮标签语义及已有子会话映射。

### F7　父子 Agent 重复回复与大文本闪烁

先复现，再修改。使用同一会话对照模型响应、实际派发次数、工具调用 ID、原生事件序号、产品消息 ID 和最终页面。已有 Teams 后端用例不能代替消息页面验证。

**单句复现输入**

> 请使用 task 工具派发给 octo_code 子 Agent。子 Agent 只需要回复一句“子Agent执行成功”，禁止调用其他工具，禁止读取和修改文件。请等待子 Agent 返回结果，主 Agent 只汇报一次。

若当前 DSH 预设未暴露上述工具名，记录实际工具名并用原生等价派发路径复测。分别判断模型重复总结、重复派发、事件重放或页面重复渲染。按身份处理重复事件，保留合法中间步骤和不同成员的相同文本。

若根因定位在 DSH 的原生派发或事件层，提交派发次数、事件序号、运行标识和模型输出证据，单列 DSH 变更评估并记录版本影响；本候选不修改 DSH 源码，不在 Octo 侧按文本去重。

**长输出验收**　用可控模型或固定事件回放生成超过 10 万字符的子任务输出，包含代码块、表格和连续文本。展开、折叠、滚动、选择文字、切换父子会话及重连。记录组件重挂载、Markdown 解析耗时、布局与主线程长任务。检查重复答复、闪烁、模糊、跳位和选区丢失。验证单独停止、成员授权与兄弟任务互不影响。

未复现时提交环境、输入、次数、录屏或事件证据，保留用例并注明未复现。不得为了通过而按文本去重、只保留最后一条消息或重写整个渲染层。

### F8　文件刷新、资源耗尽和桌面性能

[文件面板](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/pages/make/components/design-files/design-files-panel.tsx#L210-L246) · [请求重试](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/app/octoapp/pages/make/utils/retryable-fetch.ts) · [桌面打包配置](https://github.com/MyHeavenDyf/UXAI/blob/4806f523e0b450e7ef24f1ac65930526f3380290/packages/desktop/electron-builder.config.ts#L165-L176)

4806 已包含项目文件刷新、取消时不继续退避、明确资源耗尽不重试、macOS TCC 提示等改动。本轮优先验证这些改动，不重写；只有实测回归才修复。

| 验证项 | 操作与通过条件 |
| --- | --- |
| 项目文件树 | 同项目切换会话不因 sessionId 变化重复扫描。切项目、路径或分类后正确刷新，旧请求不能覆盖新内容 |
| 会话文件与隐藏面板 | 会话级文件保持隔离。隐藏时不发无关列表请求，重新打开能看到隐藏期间新增或修改的文件 |
| 请求风暴与取消 | 记录连续刷新时的请求次数及峰值并发。取消后不继续退避或重试。明确资源耗尽错误不重试，临时网络错误维持有界策略 |
| 通用 `Failed to fetch` | 结合 DevTools 实际网络失败原因、请求数与取消状态判断，不能仅凭该字符串判定资源耗尽或断言已修复。复现放大后优先减重复请求 |
| macOS 实际打包版 | 在桌面、文稿、下载目录验证同意、拒绝及重新授权，分别检查 Electron 与 Node/DSH 实际读写结果。拒绝后给出可操作提示，不循环请求 |
| Windows 关键路径 | 冷启动、本地 API、会话、插件预检、附件、文件面板与工作流。未执行时单独标记未测 |

**性能对照**　以 4806f523e 和最终候选同机、同数据、同构建方式比较。主平台普通会话、1 主 3 子展开、1 主 3 子折叠各自动切换 100 次。记录点击到目标内容可见且输入框响应的 P95、请求、长任务、监听和内存趋势。大历史复用 F6，1 主 10 子压力场景复用 F7。普通会话全量 Workflow Trace 请求为零，折叠后无持续明细读取，反复切换后监听不累积。稳定可复现的回退需定位并复测。若要量化 4806 文件刷新提交本身的收益，再与其父提交 `3f7c2d04d` 对照。

## 三、一次贯穿验收

在隔离工作区使用真实打包客户端及同版本 DSH，允许可控模型用于重复触发异常。全程记录候选 SHA、工作区和运行标识，不采集凭据或私人文件。先登录，使 F1 的模型头存在。

1. 以已登录状态冷启动，记录 F1 的脱敏预检，然后建立本地连接并完成一次普通问答；在设置检查插件来源 A，改成 B 并重新检查后确认只能安装 B。
2. 创建带附件的 Goal，暂停并重启，核实 `phase` 与 `activation`（active 且 disarmed 不视为继续执行）。明确继续后验证目标推进且没有重复注入附件清单。
3. 在 Insight 忙碌时排入后台工作流与普通消息。切换会话，核对意图归属、成员进度和作业身份。
4. 子 Agent 输出期间切换文件面板并处理一次成员授权。更改一项需重启的插件配置，选择稍后重启，确认活跃任务没有被中断。
5. 工作流结束后重启，按原轮次回看历史、插件状态和文件结果。刷新只能恢复显示，不能重跑工具或重复修改文件。

## 四、验收记录及交付判定

| 对应任务 | 既有用例索引 |
| --- | --- |
| F1、F8 | 桌面专项、V10、Octo 产品冒烟 |
| F2 | P01–P06、X01 |
| F3、F4 | V01–V04、V09、A01、A03、A05、A08 |
| F5、F6 | W01–W04、V07、A02、A07 |
| F7 | V05–V08、A04、A06 |

仓库 V5.1 的 29 项清单保留。映射表只是回归索引，不要求本轮把 29 项全部重跑；每个 F 验收段要求的新证据必须单独提交。一个场景可以覆盖多个编号。未变更路径可引用适用且可追溯的旧证据，但 V2 的“未测”不能直接转为通过；源码字符串检查不能替代上述证据。桌面专项和 Octo 产品冒烟按 V5.1 T6 的桌面与产品回归范围单独记录，它们不在 29 个编号内。

新增一份统一验收记录 `docs/goal/OctoAgent_M15_DSH原生能力对齐与稳定性修复验收记录_V3.md`，保留 V2 及更早记录，不覆盖旧候选。记录各用例的预期、实际、平台、命令、证据及结果，并写明评审基线 SHA、候选 SHA、DSH/Node/前端/服务端版本、构建来源和本地保留项。

- 统一使用通过、失败、未测、受阻、不适用。标明纯函数、组件、真实 DSH 配可控模型、实际企业模型和桌面打包验证的区别。企业账号、平台或权限条件不足时说明影响，不用模拟结果代替。
- P0 未关闭、误停任务、重复执行、错误安装、跨轮附件或工作流意图污染、历史或文件丢失均不得放行。适用项缺证据时保留未完成状态，不宣告完整验收。
- 回退只撤销本次变更，保留用户插件配置、会话和文件。交付清单注明未复现问题和未覆盖平台。
- 提交必要代码、行为回归测试、性能对照、脱敏网络记录、新的 V3 验收记录及回退说明。实际调用参数、模型输入、事件和页面行为优先于源码字符串断言。

## 五、执行前置条件与执行指令

**执行前置条件**

- 执行前处理工作区未提交改动：与本次无关的改动先提交或暂存；执行时若存在 macOS TCC、错误展示等未提交改动，先明确纳入本候选或排除。候选 SHA 必须包含全部交付改动，验收记录写明评审基线 SHA、候选 SHA 及本地保留项。
- 同一候选提交，证据分阶段收口：A 代码与自动化回归；B 人工页面、跨平台、性能与贯穿证据。B 可在 A 后完成，但不得更换候选；证据与候选 SHA 绑定，候选变化后受影响证据重跑。最终只提交一份 V3 统一验收记录。
- 使用隔离 profile、隔离工作区和工作区副本；设置 `OCTO_DSH_BIN` 指向锁定版本并确认页面连接的是候选运行时。不采集凭据或私人文件。
- 本轮不修改 DSH 源码、不升级 DSH 版本。若需要 DSH 内部改动，先提交证据和影响评估，另立任务。

### 可直接交给 DSH 的执行指令

> 在 exp/harness-base-switch 上，以 4806f523e 为评审基线，按 M15 V5.3 在同一候选完成 F1–F8。保留 V5.1 的原生能力边界、29 项编号和现有已满足功能；不修改 DSH 源码、不升级 DSH 版本。优先关闭 F1–F4：F1 先登录抓包，核对 SDK 模型头的完整注入集合、本地消费方和两套服务端允许头，按实际请求头收口并验证模型功能；F2 复现 A→B 直接确认并加入目标 profile 校验；F3 保留 live/phase/activation，区分目标已保留与正在执行；F4 将上传清单从稳定上下文移出，并处理同会话命令并发。随后修复 F5/F6 的队列快照与历史恢复。F7 先复现，未复现只提交证据，若根因在 DSH 内部则另立任务、不在本候选修改 DSH。F8 以 4806 已有改动做打包回归、macOS TCC、性能与 Windows 验证。按各 F 验收段提交行为测试、真实 DSH/桌面证据和性能对照；不要要求 29 项全部重跑，但每项都要有结论。最后新增 V3 验收记录，统一交付代码、测试、证据、限制和回退说明。不得把未实测路径写成已修复。
