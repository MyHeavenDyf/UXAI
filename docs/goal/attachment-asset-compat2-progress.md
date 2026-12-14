# 统一附件资产管理改造进度

## 基线与数据保护

- 任务书：`统一附件资产管理与历史数据兼容改造.md`，保留原文。
- 开发分支：`fix/attachment-asset-compat2`。
- 基线：`85f6ccfd36da7a7254f78cf7ce1ce45786eb32f1`，已将本地 dev 快进到此 origin/dev。
- 首次 fetch 成功；后续远程复核遇到 curl 52 空响应、curl 28 连接超时，仍需再次确认远程没有更新。
- 开始恢复 Goal 时工作区只有未跟踪的 docs/goal；没有覆盖、丢弃或 stash 用户修改。
- 不访问或修改真实历史数据库；所有复现使用临时 fixture。

## 阶段 Gate

| 阶段 | 状态 | 证据与剩余工作 |
| --- | --- | --- |
| P0 | Gate未完成 | 17条故障已用真实HTTP fixture复现并定位异常token；原故障机器/Session仍需真实环境验收 |
| P1 | Gate未完成 | 读取投影修复、非法Part隔离、50/150分页、错误重试及800条回归已实现测试；原故障Session及最终P0/P1清单待验收 |
| P2 | Gate未完成 | Blob存储、元数据/引用、授权流式上传与Range下载、完整性/孤儿巡检，以及PNG/JPEG/GIF/BMP/WebP/PDF/ZIP/WAV/MP3/MP4签名校验已实现；其他格式探测及通用缩略图基础设施仍待完成 |
| P3 | Gate未完成 | 新Part/Tool/MCP、本地二进制、模型临时解析及Prompt二进制草稿发送已接入；全部附件来源无Base64持久化审计、真实UI/后端端到端和供应商覆盖待完成 |
| P4 | Gate未完成 | 分批/优先迁移、暂停续跑、失败记录、精确回滚、WAL快照已实现；真实历史升级、整库Blob灾备及自动降级策略仍待完成 |
| P5 | Gate未完成 | 消息资产预览、二进制草稿（成功发送/明确移除后回收本地Blob）、Portable V1/V2已实现并回归；远程分享预览能力协商及完整媒体UI待完成 |
| P6 | Gate未完成 | MCP实际媒体、Fork/删除引用、可恢复GC、Studio统一缩略图写入及网格/详情/全屏历史预览已接入；原图来源、兼容副本清理和全生命周期验收仍待完成 |
| P7 | Gate未完成 | 已有相关模块测试、类型检查、前端/本机原生构建、真实Chrome与性能样本；最终全量回归、Windows/Linux运行、峰值性能和完整发布回滚仍待完成 |

## 初始化时观察（历史记录，当前实现见阶段表与后续各轮）

- `session/prompt.ts`：本地图片和 MCP image/resource blob 均构造 Data URL。
- `session/message-v2.ts`：hydrate 直接组装持久化 Part；模型转换读取 Data URL。
- Effect session messages：有后续游标时返回 raw JSON，无后续游标时返回 schema 编码对象；两条序列化路径需要对照验证。
- `session/portable.ts`：现为 version 1，已有 manifest/files/blob 机制，应扩展复用。
- `packages/core/src/global.ts`：数据目录现为 XDG opencode，附件路径设计不得移动原数据库。

## 验收纪律

没有执行的测试不记为通过。原故障 Session 位于另一台机器的路径，需用合成数据验证，并将真实环境验收保持为未完成。Goal 仅在任务书全部强制 Gate 有证据后标记完成。

## 第一轮实现与验证

- 远程复核：HTTP/1.1 fetch 已成功，核对 HEAD 与 origin/dev。
- 已证实：仅 400KB Data URL 不会触发 16/17 边界错误（16、17、limit=0 均 200）。
- 已证实：17 条 fixture 中含负数 assistant tokens 时最后一页 HTTP 400；修复前测试失败于 status=400。
- 修复：历史 assistant/step-finish token 异常只修正读取投影并记录上下文与异常数值，不覆写原始数据库。
- 客户端修复：SDK错误、非2xx及非数组payload必须抛错，防止失败结果写为消息空列表。
- OpenCode 回归：Bun 1.3.13，53通过/0失败，140断言（session-messages + messages-pagination）。
- App 回归：14通过/0失败，29断言（message-page + optimistic/pagination）；App typecheck通过。
- OpenCode typecheck通过。
- 首轮运行遭遇沙箱 FSEvents 初始化失败，随后使用现有 OPENCODE_EXPERIMENTAL_DISABLE_FILEWATCHER=true 禁用无关文件监听运行，断言实际执行通过；不将首次失败计作通过。
- P2 blob store 开发中；P0/P1 尚有异常Part隔离、错误UI和800条分页等未完成，不视为阶段Gate通过。

## 第二轮：P2 基础层

- 新增独立 Blob Store：SHA256资产ID和分片key、原子临时写、fsync、内容去重、跨实例并发、输入快照、完整性校验、大小限制、路径和symlink防护。
- 新增严格 Data URL 解码：限制解码前尺寸、校验Base64规范编码、PNG/JPEG签名检查。其他MIME的完整内容探测仍需扩充。
- 按仓库命令生成 `20261211051925_attachment_assets` 数据库迁移，含资产表、引用表、外键和索引，不迁移数据库路径。
- 迁移测试使用真实临时磁盘数据库，重复升级保留历史消息原文，并拒绝无效引用。测试初次遗漏生产环境启用的 foreign_keys pragma，已对齐生产设置后验证，保留外键断言。
- Bun 1.3.13：test/attachment 共9通过、0失败、41断言。
- 尚未完成：全局附件路径、Manager与引用事务、授权API、缩略图/Range、入口接入及后续阶段；本轮不代表P2 Gate完成。

## 第三轮：资产管理与引用

- Manager已实现 ingest、reference、按session引用读取。先完整验证Blob，再插入元数据；数据库失败只留下可恢复孤儿，不发布引用。
- 引用事务校验Part、Message与Session关系，重复引用幂等；读取要求ready资产及匹配session引用。
- 真实SQLite和磁盘测试验证10并发ingest复用元数据、未授权session拒绝读取、无效Part拒绝引用、删除会话释放引用且保留资产。
- test/attachment目前12通过、0失败，53断言。
- 尚未完成HTTP授权边界：Manager为内部接口，reference不能直接暴露给任意客户端；需在route层验证当前workspace/session及上传授权。
- P1分页UI和800条分页回归并行进行；其他未完成Gate继续保留。

## 第四轮：分页UI、路径和引用解析

- Octo首屏50条/历史150条；Make与Insight加入加载历史、错误提示、原页重试，失败保留消息与游标。
- 800条真实SQLite分页回归包含相同时间戳跨页、无重复遗漏及游标终止。
- 附件路径统一由attachmentRoot解析：macOS Application Support、Windows LocalAppData、Linux XDG/default，支持OCTO_ATTACHMENT_DIR绝对路径及桌面fallback XDG隔离，不改变数据库路径。
- FilePart与输入schema增加可选assetID。新增ingest/模型请求解析函数，验证原Part不被修改，尚未接入生产持久化与模型链路，不能视为P3完成。
- 后端attachment+pagination合跑61通过、0失败、197断言。
- UI测试需要--conditions=browser；不带该条件时Solid服务端解析报client-only错误，不能记为断言通过。
- SDK生成首次默认环境因WAL checkpoint失败退出；随后使用独立临时XDG目录成功生成，后续所有生成均使用隔离目录。
- 内容HTTP API正并行实现与测试。所有未通过Gate保持未完成。

## 第五轮：内容HTTP与生产写入入口

- Hono/Effect新增GET/HEAD内容接口，project/directory/session/reference授权，ETag/304、Range206/416、If-Range、nosniff。真实HTTP+响应测试3通过38断言。当前完整Buffer读取，尚未流式/thumbnail/upload，P2 Gate仍未完成。
- SyncEvent新写入Part事件先ingest二进制，事件及Part保存asset引用；projector事务内更新引用，避免Part已写但引用未建立。Tool completed附件采用同一入口。
- 模型转换在请求副本解析资产引用，保持持久化Part不变。FilePart和输入schema新增可选assetID并重生成SDK。
- 历史400KB fixture改为直接插入旧格式数据库，继续验证旧消息读取；它不应调用新版上传校验。保留原有全部读取断言。
- attachment/历史HTTP/model转换合跑51通过0失败145断言；新增持久化引用断言与内容API合跑6通过0失败58断言。
- UI资产预览适配尚在进行。Fork/import/事件重放的跨session资产授权、历史迁移、Portable V2、GC以及新入口完整扫描均仍待完成，不能认定P3或后续阶段完成。

## 第六轮：跨会话写入授权与Fork

- 发现直接提交已知assetID可建立其他会话引用的风险；新引用输入必须先通过本会话已有引用/上传授权验证。
- 新增attachment_upload会话授权表和迁移，原始数据ingest后建立授权，删除会话时级联释放。Fork先验证来源会话读取授权，再授予目标会话访问权，复用同一Blob。
- 回归覆盖跨会话引用拒绝及Fork共享资产，manager测试3通过0失败22断言。
- 并行代理因账户用量限制中断，已保留其尚未提交的UI与历史迁移草稿。Portable代理未产出实现；这些仍为未验收工作，不能报告完成。

## 第七轮：历史迁移与回滚核心

- 接手中断草稿，实现持久化迁移原文、迁移结果、状态、错误及游标；显式runBatch/pause/resume/retry/rollback接口。
- 选择器只扫描File/Tool附件字段，排除失败及已回滚记录，避免文本中出现data:造成反复扫描或优先会话被失败记录堵住。
- 迁移先写文件再事务更新Part与引用；并发修改原Part时拒绝覆盖。
- 真实临时数据库：22条旧附件、1条非法；20+2分批，重新构造实例继续、失败隔离、幂等、暂停、重试、原文回滚均执行。故意损坏Blob后仍可从保留原文安全回滚。
- test/attachment：14通过0失败80断言。
- 尚未启用生产后台自动迁移；并发跨worker互斥、file://旧路径、迁移总数统计、WAL一致备份/整库降级仍需实现，P4 Gate仍未完成。

## 第八轮：附件UI鉴权与资源清理

- 接手中断的UI改动：DataProvider注入鉴权读取回调，Octo各入口提供当前server凭据和directory；公共消息及Make/Insight缩略图通过Blob URL展示asset引用，失败显示占位。
- 新增loadAttachmentURL生命周期处理：AbortController、迟到响应隔离、revokeObjectURL，保留旧Data URL兼容。
- 真实HTTP集成覆盖Basic凭据、session授权、directory编码、404及非法asset引用；测试服务器显式处理浏览器CORS预检，修正HappyDOM Response不适用于Bun.serve的测试环境问题。最终1测试8断言通过。
- UI资源清理/文件类型测试6通过0失败14断言；App与UI类型检查通过。
- 尚未完成：所有视频/音频/工具产物预览入口的全局覆盖，缩略图缓存、文件下载、Portable兼容；P5 Gate仍未完成。

## 第九轮：Portable V2资产打包

- manifest接受V1/V2，默认新导出V2；资产元数据与blobs/<sha256>打包，同资产去重。
- readBundle在创建会话前验证assetID/hash/blob路径/大小/完整性和重复ID；导入使用校验后的Blob建立本地资产与目标会话授权，再写Part。
- 增加显式compatibility:"v1"导出参数并同步Hono/Effect/SDK，将资产恢复为Data URL供旧客户端读取。新版普通消息API不走该降级路径。
- 新增真实往返测试：V2去重、V1降级、两者导入、篡改Blob拒绝，1通过8断言。
- 首轮完整Portable文件75测试：68通过7失败（本机HTTP监听被沙箱阻止）；授权本机监听后完整重跑正在进行，不将失败标为通过。
- OpenCode类型检查通过，SDK使用临时隔离XDG目录重生成成功。
- 尚未完成分享预览服务的真实V2验收、客户端能力协商、旧客户端升级降级保护及全量跨平台分享验收，P5 Gate仍未完成。
- 完整Portable重跑结果：75通过0失败，101.48秒；日志 `/private/tmp/octo-portable-compat-test.log`。保留首次环境失败记录。

## 第十轮：后台迁移生命周期

- 生产bootstrap创建InstanceState管理的迁移worker，启动延迟1秒、每5秒最多一批，不等待全库扫描完成。
- worker按实例作用域自动中断；批处理传递AbortSignal，事务提交前检查关闭/取消，未完成文件写入只可能留下可恢复孤儿。
- 使用仓库现有Flock，以数据库路径为key对跨进程/跨实例批次串行化，保持每次20条及既有字节预算。
- 普通测试默认禁用自动worker以免修改fixture，后台行为另用真实作用域测试显式启动；验证异步迁移和scope关闭后停止。worker+legacy测试2通过0失败12断言。
- 尚未完成当前会话优先调度、file://历史路径、统计管理接口、整库WAL备份/降级保护；P4仍不视为完成。

## 第十一轮：二进制上传与异常Part隔离

- Hono/Effect新增POST /attachment/upload，application/octet-stream正文，sessionID+mime查询参数；验证当前project/directory/session后写二进制并授予会话访问权，返回asset引用。SDK已隔离重生成。
- Manager增加ingestBytes，避免上传必须先转Base64。Data URL仍是旧格式及模型兼容路径，不写入新Part正文。
- 上传HTTP回归覆盖二进制往返、重复上传复用assetID、错误PNG拒绝、未知session拒绝；attachment+内容接口合跑18通过0失败127断言。
- 历史Part读取增加Schema校验；非法Part日志包含session/message/part和字段路径，返回明确占位，不覆盖原始数据库。同页正常消息全部保留。
- 历史HTTP+分页合跑55通过0失败164断言；OpenCode类型检查通过。
- 尚需：上传传输层提前限流/流式写入、MIME更多格式检测、客户端切换上传接口、服务端存储失败与输入错误状态细分；当前仍未满足完整P2/P3 Gate。

## 第十二轮：可恢复GC核心

- 新增GC默认dry-run，以资产年龄、引用表、近期上传授权和实际Part JSON联合判断；不依赖ref_count。实际文件仍被Part引用但索引缺失时也保护。
- 执行模式在immediate事务中预留pending状态，二次检查引用，将managed Blob移入migration/quarantine；不永久删除原始字节，支持恢复。
- 增加pending状态中断恢复，校验原位置或隔离区Blob后恢复ready；失败逐条返回原因而不删除数据。
- grant操作改为事务并检查ready，防GC预留后建立新的上传授权。
- GC与store测试7通过0失败38断言；初次typecheck暴露Node驱动run返回void，与Bun不同，已改用RETURNING跨驱动写法后重验。
- 尚未完成：手动管理入口、无元数据孤儿扫描、自动回收策略、Studio Provider统一、GC与上传的进程级故障注入/跨平台完整验证，P6 Gate仍未完成。

## 第十三轮：历史本地文件与优先迁移

- 迁移扫描支持File/Tool中的本地二进制file://引用；text/plain本地路径仍按既有文本引用语义保留。
- 文件读取拒绝远程主机、URL参数/fragment、符号链接和非普通文件，按打开句柄stat限大小，固定长度读取并检查读期间变化。原始文件不移动、不删除。
- 成功文件写成asset引用；缺失文件保留原URL并记录ENOENT，不阻断其他附件。迁移与本地文件回归2通过18断言；含worker合跑3通过21断言。
- 消息分页触发当前session优先迁移；worker优先批次清空后再全库扫描，切换会话时旧批次完成不会清除新优先级。
- 普通新写入的file://不统一强制读取：Portable恢复消息早于恢复文件，贸然在该入口读会破坏导入；本轮仅在历史迁移显式启用localFiles，生产Prompt既有读取流程保持。后续仍需完成所有新本地二进制入口的直接存储接入。
- OpenCode类型检查通过。历史缺失文件的UI提示、批次字节统计纳入本地文件实际大小、迁移统计接口和跨平台UNC策略仍需补齐，P4/P7未完成。

## 第十四轮：跨模块回归与同步事件修复

- 广泛回归首次沙箱监听失败后授权重跑，暴露63失败：SyncEvent对所有事件无条件包装Promise破坏V2同步执行器，产生AsyncFiberError。现仅对含Data URL/asset引用的File或Tool附件进行异步处理，普通事件保留同步路径。
- 修复后Prompt/model/Studio history/Portable Studio合跑132通过2失败；两项失败为上游测试按旧名build查找持久化Agent/可用名称，而现有Agent实现始终映射build→octo_ai（agent.ts既有逻辑）。尝试显式build配置不能绕过该映射，已撤回该fixture改动。
- 测试按真实别名校验octo_ai，任务运行metadata各字段断言全部保留；错误清单测试同时断言实际别名解析结果。两项及新增图片测试合跑3通过0失败12断言。
- 新增真实HTTP模型适配集成：两张有效PNG以asset引用存储，实际OpenAI-compatible请求包含图片Data URL而不含asset://；模型调用后数据库读取仍为asset引用。该测试通过5断言。
- OpenCode类型检查通过。尚未完成所有供应商/真实外部模型、MCP全量及性能验收；未将本轮记作最终验收。
- 临时日志：/private/tmp/octo-attachment-cross-module-approved.log（失败证据）、octo-attachment-cross-module-fixed.log（132/2）、octo-attachment-prompt-focused.log（3/0）。

## 第十五轮：可重复性能基准

- 新增100/800/3000消息的真实SQLite基准，各25样本P50/P95，游标完整性逐条校验；本地50条读取P95为0.73～1.26ms。
- 新增100MiB文件完整校验与去重，及100次2.6MB真实PNG并发上传（并发10）基准；没有额外活动Blob和临时文件。
- 写入校验改为分块SHA256，减少整份临时/目标文件的读取Buffer。内存仍偏高，未宣称性能验收完成。
- 性能+store测试9通过0失败；详细机器、耗时、样本数、响应大小、磁盘及内存限制见attachment-performance-report.md。
- 端到端UI、视频、缩略图、多不同附件、完整峰值及Windows/Linux性能仍待验收。

## 第十六轮：真实MCP资源与工具附件

- 发现MCP Resource blob原来只产生Binary content文字，未把内容作为附件传入。现转为File Part并保留ResourceSource URI，经统一ingest存为asset引用；不再重复添加原始不透明URI文件。
- 新增真实MCP Streamable HTTP协议服务器与Prompt集成，覆盖connect、resources/read、tools/list、tools/call，验证Resource图片与Tool图片均持久化为资产引用，工具结果后对话完成。
- 测试初次未显式建立MCP连接，已修正；后续工具响应被中文标题请求消耗，通过对实际含工具声明的模型请求匹配测试响应解决，未修改生产标题行为或降低附件断言。
- 最终真实MCP集成1通过0失败10断言；日志/private/tmp/octo-mcp-resource-tool-attachment.log；OpenCode类型检查通过。
- MCP audio内容也纳入统一附件入口（此前只处理image），实际音频codec/供应商兼容尚未验收。
- Studio Provider/历史资源所有权、音视频全量回归、MCP执行重放与跨版本协议仍待完成，P6 Gate不宣称通过。

## 第十七轮：维护CLI与WAL一致备份

- 新增attachment CLI：status/migrate/pause/resume/retry/rollback/gc/recover/restore/integrity/backup，实际CLI已在隔离XDG和内存数据库中执行status成功。
- status显示实际数据库/资产路径、持久状态、Part分组统计和最多100条失败原因，不输出原始Base64。GC默认dry-run，仅--apply进入隔离执行。
- 备份通过SQLite VACUUM INTO创建一致快照并验证integrity_check；私有临时目录+0600权限，原子发布且拒绝覆盖输出。首次预建空文件方案在本SQLite版本失败，已改为私有临时目录生成并重验。
- 真实磁盘WAL测试覆盖已提交内容、快照完整性及重复备份不覆盖；维护状态/必填参数测试共2通过0失败13断言。OpenCode类型检查通过。
- 操作说明见attachment-operations.md。整库自动降级、完整Blob灾备和三平台发布演练未完成，不认为P4/P7 Gate通过。

## 第十八轮：Studio 跨会话生命周期保护

- GC 增加 Studio 历史原图/缩略图与生成任务输入/结果的实际引用检查。历史表独立于会话存在，删除会话后仍保护历史媒体；删除历史后才进入延迟隔离回收。
- 新增真实数据库测试，覆盖任务尚未物化的输入/结果、删除会话后的原图和预览、删除历史后的释放与隔离恢复。GC 测试共2通过0失败23断言。
- 这一步修复回收安全边界；Studio Provider 元数据统一、资产内容读取授权和前端展示接入仍需完成，不宣称P6 Gate通过。

## 第十九轮：上传读取阶段限流与错误分类

- Hono 与 Effect 上传共用按块计数的请求体读取；Effect 使用 handleRaw，避免框架先将整个请求体解析为内存数组。Content-Length 超限提前拒绝，缺失/虚报长度仍按实际字节限100MiB并取消源流。
- 长度不符、流失败、中止与无效MIME返回400；文件写入或授权失败返回500。空PNG/JPEG不再被当作有效图片，空通用二进制仍可上传。
- 两套路由真实集成覆盖超限请求、幂等上传、会话隔离、真实磁盘目录故障与内容读取；另覆盖分块超限时停止继续读取/取消、精确边界和中止。测试7通过0失败89断言，类型检查通过。
- 首次受限环境集成触发macOS FSEvents错误；在允许文件监听的环境重跑通过。上传仍有有界内存缓冲，流式落盘及客户端全部上传入口替换未完成，不宣称P2/P3/P7 Gate通过。

## 第二十轮：校验后分块下载与回收重传修复

- 下载改为在同一个只读文件句柄上按64KiB校验SHA256，再按64KiB响应；拒绝符号链接/替换的inode，保留Range/HEAD/ETag行为。取消、空文件、HEAD/304/416及读错误均关闭句柄，不再为HTTP响应读取/复制整份Blob。
- 回归发现GC隔离后的同内容重新上传会因旧failed元数据而失败。现校验上传后恢复ready，并通过与GC相同的跨进程锁协调落盘和隔离；进入锁等待前复制调用方字节，避免外部修改。
- 新增真实文件句柄测试（校验后路径被隔离仍读取正确字节、范围、取消、缺失/损坏/符号链接）及两种启动顺序下GC/上传并发测试。Store/Manager/GC/两套路由合跑18通过0失败173断言；类型检查通过。
- 单独100MiB流式读取基准通过：校验275.85ms，总763.41ms，块上限65,536B，采样RSS增长4,321,280B。报告明确为store层采样，不作为完整HTTP/UI或进程绝对峰值验收。
- 剩余完整上传流式落盘、Studio统一展示、迁移/降级和三平台Gate仍未完成。

## 第二十一轮：迁移中断自动续跑

- 已核对上一轮实际日志：附件、模型/MCP、Studio历史及HTTP相关回归133通过0失败799断言，日志`/private/tmp/octo-attachment-expanded-regression.log`。
- 修复迁移在实例关闭时将取消误标为failed的问题。取消发生在原始JSON保存之后、Part事务提交之前时，保留pending和旧游标；原始Part不变，重新实例化迁移器后自动处理，无需手工retry。
- 新测试持有真实上传/GC锁，确定性地在pending阶段取消，然后验证原数据、状态、游标与重启结果；未模拟迁移实现。迁移/worker合跑3通过0失败24断言；OpenCode类型检查通过。
- 首次执行受限环境无法写Bun临时目录，允许隔离临时目录执行后通过。实际强制终止进程与完整升级/降级演练、其余既有Gate仍需完成，Goal保持active。

## 第二十二轮：本地新附件直接入库

- Prompt本地二进制入口改用有大小限制的文件读取和统一ingest/grant，直接产生asset引用，避免先构建整段Base64再解码落盘。文本和目录入口维持各自读取语义。
- 完整Prompt回归75通过0失败341断言，日志`/private/tmp/octo-local-asset-prompt.log`。新增真实本地二进制测试验证直接入库、逐字节读取和再次按资产引用发送，1通过0失败4断言；OpenCode类型检查通过。
- 本轮覆盖Prompt本地二进制入口；客户端上传入口、Studio统一接入及其他尚未完成的验收仍继续推进。

## 第二十三轮：本地文件迁移批次预算

- 批次字节统计改为UTF-8 JSON字节数加本地二进制文件的预检大小，保留32MiB建议预算；本地文件不再因URL很短而一次连续迁移20份大文件。
- 大于预算的单个Part允许独占一批以免饥饿；文件读取阶段仍执行每资产大小和文件变化检查。预检失败继续交给原有逐Part错误记录，不阻断后续迁移。
- 新增两份真实17MiB本地文件迁移验证：第一批仅处理一份，第二份保留原URL到下一批；迁移/文件安全测试3通过0失败30断言。类型检查初次暴露fixture的PartData类型问题，按既有历史fixture方式修正后重验。

## 第二十四轮：前端生产构建

- 在packages/app执行`bun run build`，Vite生产构建退出码0，产物位于packages/app/dist；完整日志`/private/tmp/octo-attachment-app-build.log`。构建未修改受版本管理的源码。
- 日志存在CSS属性、静态/动态混合导入及重复wasm sourcemap产物警告，未将其隐藏或记为无警告通过。
- 本次仅证明前端生产构建成功；原生二进制、桌面打包、Windows/Linux运行及完整发布验收仍未完成。原生构建脚本会清空现有dist，后续需先保护既有构建产物再执行。

## 第二十五轮：macOS原生构建及附件命令启动

- 先将原dist/node移至独立临时目录保护，再以`bun run script/build.ts --single --skip-install`执行macOS x64构建，包含重新构建的内嵌前端。显式移除OCTO_RELEASE，使用验证版本并隔离XDG数据/配置/缓存目录，没有发布操作。
- 构建退出码0；内嵌前端32.80秒完成，生成dist/opencode-darwin-x64/bin/opencode并通过脚本的--version检查。原dist/node已放回原位置；没有受版本管理的源码变化。
- 实际运行编译后程序的`attachment status`退出码0，在隔离目录完成数据库迁移并返回路径和空迁移状态，未使用用户历史库。日志`/private/tmp/octo-attachment-native-build.log`和`/private/tmp/octo-attachment-native-status.log`；隔离根路径记录在`/private/tmp/octo-native-attachment-root.txt`。
- 此项证明macOS x64原生构建与维护命令启动；桌面封装、Windows/Linux运行、真实历史库升级与全量验收仍未完成。

## 第二十六轮：GC扫描不被保留资产阻塞

- 修复GC固定读取前100个旧资产导致后续孤儿永久无法进入候选的问题。现在按ID游标分块扫描，每页100行，单次最多处理100个可回收候选；保留原事务内预留、实际引用二次检查和隔离恢复机制。
- 扩充真实数据库回归：101个较早且受Studio历史保护的资产排在无引用资产之前，确认受保护资产全部保留、后续孤儿仍被识别并隔离恢复。GC回归2通过0失败28断言；OpenCode类型检查通过。
- 本轮扫描只处理已有元数据资产；无元数据Blob孤儿扫描与全量生命周期验收仍未完成。

## 第二十七轮：统一安全文件句柄读取

- 模型/Portable使用的整块read改为打开只读句柄、检查普通文件及大小、固定长度读取、检查读取期间大小/mtime变化并验证SHA256；避免先lstat再按路径readFile时重新打开和无界增长读取。
- verify复用已校验的分块openRead并关闭句柄。新增超过配置限制的已存在Blob拒绝测试，及verify符号链接拒绝测试。
- 初次合跑发现相同内容并发落盘会合法替换inode，严格比较lstat/open的inode误报；改为校验打开句柄上的普通文件与完整内容哈希，保留O_NOFOLLOW及符号链接检查，不降低原去重断言。
- Store/Manager/GC合跑13通过0失败100断言；OpenCode类型检查通过。此处修正第二十轮所述“拒绝替换inode”：安全依据为句柄上的文件类型、大小和哈希，不再单独拒绝合法同内容替换。

## 第二十八轮：资产引用MIME一致性

- 新写入asset引用除会话授权/URL一致外，增加MIME与资产元数据核对；合法大小写归一化，伪造类型拒绝。
- 模型请求副本同时使用资产元数据的MIME与Data URL，避免历史Part错误MIME和实际内容不一致；原始历史对象不修改。
- 新断言覆盖伪造拒绝、大小写归一化、历史副本修正和原对象保持；Manager测试3通过0失败27断言，OpenCode类型检查通过。

## 第二十九轮：最新Portable与Studio历史回归

- 对最新读取/MIME改造重跑portable.test.ts和studio-history-service.test.ts：101通过0失败468断言，84.74秒。覆盖现有V2去重、V1兼容导出导入及Studio历史行为。日志`/private/tmp/octo-attachment-portable-latest.log`。
- Portable Studio媒体、Insight文件、路径、依赖和排除规则另5文件：54通过0失败141断言。日志`/private/tmp/octo-attachment-portable-extra-node.log`。
- 初次补充组52通过2失败：bunx --bun环境将子进程node替换为Bun，使两个“无Bun的Node运行”断言失败。保留原测试及断言，以固定Bun实际可执行文件直接启动测试、PATH前置/usr/local/bin真实Node后全部通过。失败证据保留在`/private/tmp/octo-attachment-portable-extra.log`。
- 本轮仅为上述具体用例的当前版本回归证据，不替代尚未完成的远程分享预览、Studio统一资产接入及跨平台验收。

## 第三十轮：分页完整性巡检

- integrity维护命令由一次读取全部资产元数据改为按ID游标分页，每页100条ready资产，逐项校验并继续收集故障。
- 104份真实资产测试覆盖跨页遍历、损坏/缺失资产分别报告、正常内容仍可读取、损坏字节保持原样且不自动重建缺失文件；加WAL备份和维护参数合跑3通过0失败18断言。
- 首次类型检查发现维护动作联合返回类型需要区分id/partID，测试增加明确形状检查后类型检查通过。未减少断言或跳过失败项。无元数据孤儿扫描及其他未完成Gate保持待办。

## 第三十一轮：只读孤儿Blob扫描

- 新增attachment scan：按目录迭代managed blobs，拒绝异常分片/链接/文件名；在共享上传/GC锁下核对元数据，对未登记文件验证SHA256再报告。只读，不删除或自动登记文件，不扫描隔离区。
- 测试覆盖空库、真实未登记Blob、已登记Blob排除、损坏未登记Blob与原始字节保留。首次合跑发现测试自建元数据跨临时root残留，增加该fixture元数据清理后维护测试4通过0失败24断言。
- 该功能补齐孤儿识别入口，孤儿自动隔离、完整生命周期和其他未完成Gate仍未验收。

## 第三十二轮：孤儿扫描真实路径安全验证

- 新增真实符号链接fixture：blobs根目录链接拒绝；链接分片、合法哈希名的链接文件和异常分片分别列入failures，不计入scanned，不返回孤儿资产。检查外部文件字节原样保留。
- 维护组5通过0失败29断言，OpenCode类型检查通过。这证明当前平台静态链接边界；并发恶意替换目录、Windows/Linux实际文件锁及路径安全运行仍需验收。

## 第三十三轮：Studio图片源复用统一输入校验

- Studio缩略图Data URL入口复用decodeAttachmentDataURL，按50MiB上限在分配解码Buffer前校验大小、严格Base64与PNG/JPEG签名。确定性非法输入记为terminal失败，避免无限重试；保留现有远程Provider下载路径。
- 新增非法Base64、伪造PNG、空图片及有效图片后附非法字符的实际generation源读取测试；缩略图组16通过0失败41断言，OpenCode类型检查通过。
- 该步统一输入验证，不代表Studio存储已统一；原图/缩略图资产写入、历史独立授权与前端消费仍需实现，P6不宣称通过。

## 第三十四轮：Studio缩略图读取统一资产

- loadStudioThumbnailSource识别asset://，通过统一manager读取并执行生成任务会话授权、内容哈希与50MiB读取上限；要求图片MIME和非空内容。继续保留远程Provider下载分支，不将asset URL发送到远程fetch。
- 真实generation测试先引用未授权资产并确认拒绝，再授权后读取并逐字节对比原图。缩略图组17通过0失败44断言，日志`/private/tmp/octo-studio-asset-source.log`，OpenCode类型检查通过。
- 已接入当前会话资产读取；会话删除后历史独立授权、缩略图写入统一存储及前端消费仍待实现，P6 Gate保持未完成。

## 第三十五轮：删除会话后的Studio历史图片源

- 生成任务不存在时，缩略图源读取回退到当前Instance.directory下精确generation/mediaIndex的Studio历史行，仅支持该行原图asset URL；通过资产ready状态、图片MIME、大小及内容哈希读取，不依赖已级联删除的会话授权。
- 当前生成任务仍存在时继续执行会话授权，不将历史回退用于绕过该授权。历史目录不匹配、非法索引及非图片引用拒绝。
- 真实测试删除会话及生成任务后逐字节读取历史资产，再改变历史所属目录确认拒绝。缩略图17通过0失败46断言，日志`/private/tmp/octo-studio-history-assets.log`；OpenCode类型检查通过。
- 缩略图写入统一存储、Studio资产URL前端消费及分享链路仍需完成，P6 Gate保持未完成。

## 第三十六轮：Studio历史回退授权及跨模块验证

- 强化真实授权测试：当前generation与history同时存在时删除上传grant，读取仍拒绝，证明历史行不能绕过当前任务会话授权；随后删除会话/generation，按历史归属恢复读取。历史回退的负数mediaIndex同样拒绝。
- 缩略图、历史服务和Portable Studio媒体3文件合跑46通过0失败191断言，日志`/private/tmp/octo-studio-unified-auth-regression.log`；OpenCode类型检查通过。
- 首次未加入上述断言前的同组46通过189断言也保留日志`/private/tmp/octo-studio-unified-regression.log`。本轮证据不替代尚未实现的统一缩略图写入及前端资产消费。

## 第三十七轮：Studio缩略图上传统一解码

- 缩略图上传由宽松Buffer.from(base64)改用统一decodeAttachmentDataURL，解码前限大小并校验规范Base64；保留WebP容器校验与已有产物幂等语义。非法输入作为terminal失败处理。
- 新增有效WebP Base64后附非法字符/换行以及纯非法内容的实际保存测试，验证拒绝且任务failed；缩略图组18通过0失败54断言，日志`/private/tmp/octo-studio-thumbnail-input.log`，OpenCode类型检查通过。
- 本轮统一输入解码，文件仍按现有Studio路径写入；统一缩略图资产存储/前端消费仍待实现，不宣称P6通过。

## 第三十八轮：Studio缩略图替换失败保护

- 临时缩略图以wx/0600写入，校验后直接rename，不再提前unlink目标；finally清理临时文件。替换失败时保留原目标，不留下临时文件。
- 真实故障fixture在目标路径放置带保留内容的目录，触发替换失败，验证内容原样保留且没有.tmp残留。缩略图组19通过0失败57断言，日志`/private/tmp/octo-studio-thumbnail-atomic.log`，OpenCode类型检查通过。
- 本轮为写入安全修复；统一资产存储及其余P6/P7验收仍未完成。

## 第三十九轮：客户端二进制上传基础函数

- 新增attachmentUploader，按现有服务器凭证/平台fetch发送Blob到上传接口；携带目录和session，检查100MiB输入上限、MIME、返回资产ID/URL和大小，支持AbortSignal，不将密码放入URL。
- 真实Node HTTP服务验证原始二进制字节和授权/目录/session；与内容读取合跑2通过0失败15断言。初次类型检查暴露可选password未收窄，改为显式传递已收窄字段后App类型检查通过。
- 这是发送流程接入前的共用传输层；尚未切换Prompt界面上传行为。下一步需处理新会话建立、命令/普通发送及失败输入恢复，P3 Gate仍未完成。

## 第四十轮：普通草稿发送使用资产上传

- sendFollowupDraft普通消息在worktree等待成功后，逐附件通过当前SDK客户端的attachment.upload发送Blob，使用明确session/directory，再将asset引用送入promptAsync；错误沿既有catch移除乐观消息并交由外层恢复输入。原始草稿与乐观预览保留。
- SDK上传复用既有客户端的凭证和传输配置。新增发送顺序/原始二进制/正确session与directory/最终引用断言；发送组5通过0失败17断言，日志`/private/tmp/octo-submit-binary.log`；App类型检查通过。
- 附件选择阶段仍保存Data URL，发送时转Blob；自定义命令两条发送路径尚未接入，本轮不宣称客户端全部切换或P3通过。下一步需补上传失败恢复专项与命令接入。

## 第四十一轮：草稿命令上传与失败保持

- sendFollowupDraft内部普通消息和自定义命令复用同一附件上传函数；命令附件也先上传为当前会话资产再提交命令。上传位于既有try/catch和worktree等待之后。
- 增加上传失败不继续prompt请求、原草稿JSON保持不变，以及命令上传先于命令提交的断言；发送组5通过0失败26断言，日志`/private/tmp/octo-submit-command-assets.log`，App类型检查通过。
- createPromptSubmit直接命令分支仍需接入；附件选择阶段Data URL内存表示、取消上传与端到端交互验证仍未完成，P3保持未完成。

## 第四十二轮：直接命令复用二进制上传

- 抽出promptFileUploader，普通消息、草稿命令、createPromptSubmit直接命令共用相同SDK上传和session/directory参数。直接命令以异步链先上传再提交，统一进入既有catch恢复输入。
- App类型检查通过；既有发送组5通过0失败26断言，日志`/private/tmp/octo-submit-direct-assets.log`。当前已有专项覆盖普通/草稿命令，直接命令分支的独立交互与失败恢复专项仍需补齐，不能用既有测试替代完整客户端验收。
- 附件选择阶段Data URL内存表示、上传取消和端到端场景仍未完成，P3保持未完成。

## 第四十三轮：直接命令成功与失败恢复专项

- 在既有UI上下文fixture中实际调用createPromptSubmit.handleSubmit，覆盖直接命令携带二进制附件的成功/失败两条分支。确认原始字节、当前session和directory、先上传后命令、命令参数为asset引用。
- 上传失败时只产生upload调用、不产生command调用，并通过usePrompt.set恢复与原草稿相等的内容。使用有界异步等待收取直接命令异步链结果，未降低断言。
- 发送组6通过0失败33断言，日志`/private/tmp/octo-direct-command-upload-test.log`；App类型检查通过。该测试使用现有上下文fixture，不作为真实浏览器/真实后端端到端证明；附件选择、取消上传与完整P3仍待完成。

## 第四十四轮：客户端合跑与编码替身隔离修复

- 合跑附件选择、请求组装、发送和真实HTTP读写暴露公共encode模块替身只导出base64Encode，污染后续读取测试需要的base64Decode。移除不必要替身，使用真实公共编码实现，全部原断言保留。
- 修复后4文件27通过0失败100断言，日志`/private/tmp/octo-attachment-client-regression-fixed.log`；失败证据`/private/tmp/octo-attachment-client-regression.log`。
- UI Blob URL取消/释放测试2通过0失败6断言；UI/App类型检查通过。初次UI测试受Bun临时目录限制，允许临时缓存后按UI包实际无happydom依赖运行通过。
- 这些是当前模块级兼容回归，附件选择阶段内存改造、上传取消和完整浏览器端到端Gate仍未完成。

## 第四十五轮：草稿上传关联停止控制器

- sendFollowupDraft普通/命令在worktree等待后将上传阶段登记到既有pending停止表，信号传入Data URL到Blob读取和SDK上传，并在上传后检查取消状态，避免服务端延迟返回后继续提交。
- 完成/失败通过控制器身份检查清理登记，避免旧请求finally误删新登记；既有停止操作可终止此阶段。直接命令独立分支尚未接入取消。
- 既有发送组6通过0失败33断言，日志`/private/tmp/octo-upload-abort-regression.log`，App类型检查通过。真实点击停止/延迟上传取消的专项仍需补齐，当前不宣称取消验收通过。

## 第四十六轮：延迟上传停止与迟到结果专项

- 调用createPromptSubmit.abort实际停止处理函数，验证sendFollowupDraft上传登记的信号被置为aborted。使用可控延迟传输在取消后仍返回成功，验证不会继续prompt请求，原草稿保持不变。
- 测试立即订阅异步失败，避免真正传输在abort时立即拒绝造成未处理拒绝；现有上下文fixture补全停止操作所需todo/message状态。
- 发送组6通过0失败37断言，日志`/private/tmp/octo-upload-stop-late.log`；App类型检查通过。本轮是处理函数级交互证据，真实浏览器端到端、直接命令取消与选择阶段内存改造仍需完成。

## 第四十七轮：直接命令上传停止控制

- 直接命令上传登记到pending控制表，信号传递到共用上传函数，并在附件全部返回后再次检查取消；finally按控制器身份清理，避免覆盖后续请求登记。
- 专项从成功/失败扩展为成功/失败/延迟取消三种模式；调用实际submit.abort，确认信号已取消、忽略取消的迟到上传不触发command且草稿恢复。发送组6通过0失败44断言，日志`/private/tmp/octo-direct-command-cancel.log`。
- 初次类型检查发现测试异步赋值变量被静态收窄为undefined，改用读取函数取得异步状态后App类型检查通过。真实浏览器端到端与附件选择阶段内存改造仍待完成。

## 第四十八轮：选择阶段解码前大小检查

- 核对prompt持久化实现后确认不能直接将Data URL替换为临时Blob URL：刷新会失效，必须同时设计二进制草稿存储与恢复。该迁移尚未实现，不能宣称选择阶段内存改造完成。
- attachmentMime入口先拒绝超过100MiB的File，再进行MIME分类/抽样，避免超限图片/PDF直接进入FileReader构建Base64。沿用现有选择失败提示。
- 使用小文件并覆盖size元数据验证图片/PDF/通用二进制/文本四类超限均在slice前拒绝，精确边界仍可通过；此fixture用于逻辑边界，不作为真实100MiB内存性能证据。选择组8通过0失败13断言，App类型检查通过。

## 第四十九轮：二进制草稿持久化基础

- 新增独立IndexedDB Blob存储put/get/remove，prompt JSON可仅保存引用；写入等待事务complete后返回，出错/abort拒绝，操作结束关闭数据库。输入限制100MiB，读取检查Blob类型。
- 独立无头Chrome、临时HTTP源的真实IndexedDB测试验证二进制字节/MIME在页面刷新后保持一致，并验证显式删除。1通过0失败，App类型检查通过；运行命令在app包：`bunx --bun bun@1.3.13 test ./octoapp/utils/draft-attachment-store.browser.test.ts`。该测试要求已安装Chrome及本地监听能力，不代表其他平台已运行。
- 存储尚未接入选择/预览/发送及历史草稿恢复，当前界面仍为Data URL；后续需完成引用生命周期、失败占位及清理，不宣称选择阶段改造完成。
- 新浏览器测试首次类型检查发现字符串形式page.evaluate返回类型推断为void；增加结果类型参数后重新执行App类型检查通过。真实浏览器运行结果不受此类型注解影响。

## 第五十轮：持久化草稿引用与发送端解析

- 增加受限ID格式的draft-attachment://引用和Blob解析；引用可写入草稿JSON，读取缺失时明确要求重新选择文件。发送公共上传函数支持从该引用读取Blob，并在读取后检查取消状态，不将本地引用发送给模型。
- 真实Chrome测试验证引用JSON序列化和刷新后原始字节/MIME恢复，删除后明确缺失提示；1通过0失败。发送组6通过0失败44断言，日志`/private/tmp/octo-draft-reference-submit.log`；App类型检查通过。
- 并行bunx启动导致临时安装缓存损坏，串行重试仍无法启动；最终直接使用已缓存@oven/bun-darwin-x64@1.3.13二进制完成浏览器测试，未更换版本或跳过断言。
- 选择/预览入口尚未切换，当前用户界面仍产生Data URL；下一步须接入持久化引用与可释放预览，并处理缺失附件占位。

## 第五十一轮：选择与预览切换二进制草稿引用

- Prompt选择入口先将带归一化MIME的File Blob写入IndexedDB，事务提交后加入draft-attachment引用，不再调用FileReader.readAsDataURL。持久化失败不加入悬空附件；保留旧Data URL草稿读取/发送兼容。
- 附件条与预览弹窗按需读取引用，复用loadAttachmentURL取消/迟到保护与Object URL释放。乐观消息的UI附件解析也识别本地草稿引用，由App内容reader读取Blob，不请求后端解析本地引用。
- App/UI类型检查通过，最新选择/组装/发送/HTTP客户端合跑通过，日志`/private/tmp/octo-binary-selection-regression.log`。真实IndexedDB刷新恢复已有浏览器测试；完整选择→预览→刷新→真实发送的浏览器组合验收仍需补齐。
- 草稿Blob保留策略/自动清理和缺失附件更明确的UI提示仍待实现，不宣称P3/P5完整通过。

## 第五十二轮：真实浏览器二进制草稿组合链路

- 扩展Chrome测试：真实IndexedDB写入→页面刷新→JSON引用解析→Blob URL读取/撤销→实际attachmentUploader发送HTTP→取得asset引用→显式删除/缺失提示。临时HTTP服务验证session/directory及原始字节，不使用传输mock。
- 浏览器1测试通过5断言，App类型检查通过；使用已缓存Bun1.3.13二进制执行draft-attachment-store.browser.test.ts。
- 此fixture的三字节载荷用于验证二进制完整性，未验证图片解码；HTTP接收端为测试服务，未运行完整应用UI/实际附件后端或模型。完整选择/预览UI、真实后端和跨平台Gate仍未完成。

## 第五十三轮：有效图片刷新后解码验证

- 将上述浏览器组合fixture由三字节载荷升级为有效PNG File；刷新后从IndexedDB引用恢复，经Blob URL执行实际Image.decode，断言自然尺寸1×1，再核对预览读取和实际HTTP上传的完整PNG字节。
- 同时保留删除/缺失提示与会话/目录断言。真实Chrome测试1通过5断言，App类型检查通过。
- 本轮补足图片解码证据，接收端仍为测试HTTP服务，未替代完整应用选择组件、实际后端/模型和三平台Gate。

## 第五十四轮：缺失草稿附件占位与重新选择状态

- 附件条和预览弹窗使用独立loading/unavailable文案，缺失时以alert提示重新选择文件，不再只显示空白图片；新增中英文文案，其他语言沿用既有英文回退。
- 修复预览源从失败的本地引用换回旧Data URL时失败状态残留；状态测试验证失败/URL空值及替换后的清除。状态和现有语言回归2通过0失败68断言，App类型检查通过。
- 本轮测试覆盖状态逻辑，未把现有语言回归误算为所有新增文案的逐语言翻译验收。完整组件视觉及浏览器交互仍需验收。

## 第五十五轮：二进制草稿接入后生产构建与合跑

- 在packages/app对选择/预览/发送接入后的当前代码执行`bun run build`，退出码0，Vite生产构建33.83秒。日志`/private/tmp/octo-binary-draft-production-build.log`，保留资源路径/分包等构建警告，未改为静默。
- 最新附件选择、请求组装、普通/命令发送与取消、HTTP传输、预览状态和现有语言6文件合跑30通过0失败184断言，日志`/private/tmp/octo-binary-draft-client-all.log`。
- 本轮确认最新模块集成可编译及既有回归通过；大文件浏览器性能、完整应用真实后端端到端、Blob保留/清理与三平台验收仍未完成，不宣称Goal完成。

## 第五十六轮：真实100MiB浏览器草稿恢复

- Chrome测试实际构造100MiB File并提交IndexedDB，刷新页面后分块读取全部字节并核验内容，显式删除后验证不存在；草稿引用JSON仅42字节。
- Chrome158.0.8127.108单次样本：写入99.6ms，恢复/全量核对/删除931.8ms。浏览器组合测试1通过7断言；App类型检查通过，日志`/private/tmp/octo-browser-draft-100mib.log`。详细范围见性能报告。
- 不把单样本当P95，不把分块读取当峰值内存测量；真实后端大文件上传、完整UI和跨平台Gate仍未完成。

## 第五十七轮：多附件Tool入库顺序与迁移内存

- 历史Tool附件及新Tool附件由Promise.all改为Array.fromAsync逐项入库，避免同一Tool的多个大文件同时读取和复制；保持附件顺序。迁移每份附件前检查AbortSignal。
- 增加包含两份17MiB本地附件的真实Tool Part迁移，验证URL全部转资产、文件名顺序保留，并通过真实Part.zod Schema。迁移/Manager合跑5通过0失败56断言，日志`/private/tmp/octo-tool-attachment-final.log`，OpenCode类型检查通过。
- 首次校验测试误用Effect Schema的parse方法，按现有zod桥接修正并重跑；未删除Schema断言。该项减少并发解码，不代表已测出进程内存峰值或全部性能Gate通过。

## 第五十八轮：客户端同次发送顺序上传

- 普通消息、草稿命令和直接命令复用顺序映射上传，同次发送不再同时读取/发送多份大Blob，保持输入顺序；后续附件仍通过公共上传函数检查取消。
- 延迟传输测试验证两份附件峰值在途上传数1、最终两份附件均提交；发送组6通过0失败48断言，日志`/private/tmp/octo-client-upload-sequential.log`。
- 初次类型检查暴露混合Text/Agent/File映射返回类型推断问题，改为统一async返回后App类型检查通过。此测试量化并发数，不代表测量浏览器/服务端内存峰值；全部性能Gate仍未完成。

## 第五十九轮：顺序入库后的模型/MCP跨模块回归

- 顺序Tool入库改造后，合跑prompt、legacy迁移、Manager授权与attachment HTTP接口4文件：86通过0失败479断言，86.09秒。日志`/private/tmp/octo-model-mcp-sequential-regression.log`。
- 该组包含现有本地HTTP模型图片请求、实际MCP资源/工具协议集成，以及最新迁移和授权行为；不当作所有外部供应商或完整UI端到端证明。
- 更新文档顶部阶段表，分别列出当前已实现能力与剩余Gate，保留P0～P7全部未完成状态；初始化观察明确标为历史记录。原故障Session、Studio完整统一、Windows/Linux实际运行等仍未通过，不宣称Goal完成。

## 第六十轮：Studio历史缩略图独立资产归属

- 为studio_history新增可空thumbnail_asset_id外键及索引，由仓库Drizzle生成迁移20261212061015_studio_thumbnail_asset_reference；保留现有thumbnail_url和所有历史值。
- GC将该字段作为独立引用检查。真实fixture使用旧式缩略图路径加资产ID，删除会话后仍保护缩略图资产，删除历史后释放，保持隔离恢复行为。
- schema升级、GC和Studio历史3文件合跑29通过0失败163断言，日志`/private/tmp/octo-studio-thumbnail-ownership.log`；OpenCode类型检查通过。
- 本轮建立安全归属基础，生产缩略图写入尚未填写该字段；下一步接入统一存储和兼容URL视图，不宣称Studio统一完成。

## 第六十一轮：Studio缩略图登记统一资产

- 缩略图物化后使用统一manager入库并建立session grant；generation结果保存thumbnailAssetID，历史行保存thumbnail_asset_id，GC检查两类归属。保留原thumbnailUrl及旧文件作为兼容视图，避免破坏现有前端与分享URL。
- 新增实际保存后按历史资产ID读取统一Blob并核对WebP字节/MIME、旧URL不变的测试。测试暴露历史generation结果缺少id时归属为空，物化现在在缺失/空id时回退任务row.id；已有非空产物id保持。
- 首轮新增测试失败导致fixture历史残留并连带两项历史断言失败；修复归属后重跑48通过0失败221断言，日志`/private/tmp/octo-studio-managed-thumbnail-recovered.log`；OpenCode类型检查通过。失败证据保留`/private/tmp/octo-studio-managed-thumbnail-final.log`。
- 当前仍有旧路径兼容副本，尚未切换Studio前端直接资产消费、Portable相关资产归属传递及全部原图来源；不宣称P6完成。

## 第六十二轮：Portable V2携带嵌入缩略图资产

- 识别Tool嵌入JSON中的thumbnailAssetID，V2导出通过原会话授权读取Blob并纳入去重资产清单；导入校验清单后为实际引用该资产的会话入库/授权，不向持久化Tool追加伪File Part。
- 新增真实导出zip→核对Blob字节→导入→按新会话授权读取测试，1通过0失败4断言，日志`/private/tmp/octo-portable-studio-thumbnail-asset.log`；OpenCode类型检查通过。
- 遍历附件集合使用副本，避免收集缩略图时修改原Tool attachments。V1仍依赖旧缩略图文件视图；其资产元数据回退清理/重建及完整分享回归下一步补齐，不宣称Portable全部验收完成。

## 第六十三轮：Portable V1缩略图元数据回退

- V1导出/导入递归清理thumbnailAssetID，包括Tool嵌入JSON字符串；保留原URL及旧文件兼容视图，不将源机器资产ID当作目标机器可读引用。V2继续携带/校验Blob并重建会话授权。
- 同一Studio资产的真实V1/V2导出导入专项1通过0失败8断言，日志`/private/tmp/octo-portable-thumbnail-v1-v2.log`；OpenCode类型检查通过。
- 完整Portable、Portable Studio媒体及缩略图回归已完成：99通过0失败416断言，76.25秒，日志`/private/tmp/octo-portable-thumbnail-full.log`。

## 第六十四轮：缺失嵌入缩略图资产提前拒绝

- V2包解析后核对所有嵌入thumbnailAssetID均在已验证资产清单中，缺失在创建导入会话前拒绝；导入逐Part处保留防御检查。V1继续使用已清理资产ID的文件兼容视图。
- 真实zip故障测试删除资产清单，确认错误明确且目标既有会话ID集合不变；同一V1/V2往返专项1通过0失败10断言，日志`/private/tmp/octo-portable-missing-thumbnail.log`，OpenCode类型检查通过。
- 本轮为V2包一致性及导入安全检查，不替代Studio前端资产消费及其余未完成Gate。

## 第六十五轮：导入历史物化与快照资产归属

- 修复Studio历史重建丢失thumbnailAssetID：解析媒体、历史行写入/读取、幂等upsert和generationHistorySnapshot均传递资产ID。旧结果未带ID时coalesce保留已知归属，避免回填清空保护引用。
- Portable真实往返专项扩展至核对历史快照并删除导入会话后执行GC，确认缩略图仍受历史保护；1通过0失败12断言，日志`/private/tmp/octo-portable-history-thumbnail-owner.log`。
- Studio历史/缩略图/GC合跑48通过0失败221断言，日志`/private/tmp/octo-studio-owner-materialization-regression.log`；OpenCode类型检查通过。Studio前端直接资产消费及其余未完成Gate仍待推进。

## 第六十六轮：独立历史资产授权读取基础

- 新增openStudioHistoryAsset，以当前Instance目录、精确历史ID和资产ID匹配历史原图/缩略图归属，要求资产ready后使用同一验证句柄分块读取；不依赖已删除会话的grant。
- 在真实删除会话的GC fixture中读取原图/缩略图字节，拒绝有元数据但无该历史归属的资产、未知历史ID和其他目录。GC/授权组2通过0失败33断言，日志`/private/tmp/octo-studio-history-open-asset.log`，OpenCode类型检查通过。
- HTTP接口、SDK及Studio前端尚未调用此基础入口，下一步需完整接入并保持Hono/Effect一致；本轮不宣称前端直接资产消费完成。

## 第六十七轮：历史资产HTTP与SDK入口

- Hono/Effect同时增加GET/HEAD `/attachment/:assetID/history/:historyID/content`，使用独立历史归属授权及已校验流，复用MIME/Range/ETag/HEAD响应逻辑，不要求已删除会话ID。
- 两套真实路由fixture验证历史记录无会话时GET字节、HEAD长度、206范围、304缓存及未知历史404；HTTP组5通过0失败92断言，日志`/private/tmp/octo-history-asset-http.log`。独立跨目录/错误资产拒绝仍由前轮授权测试覆盖。
- 按仓库脚本在隔离XDG目录重新生成SDK，新增historyContent/historyHead；日志`/private/tmp/octo-sdk-history-assets-build.log`。OpenCode/App类型检查通过。
- Studio前端尚未调用新入口，后续需接入历史缩略图元数据并验证显示与会话删除恢复，不宣称P6完成。

## 第六十八轮：历史元数据与客户端读取传输

- Effect历史列表Schema增加thumbnailAssetID，前端历史列表映射和FileManagerMedia保留该字段；重新生成SDK，避免响应序列化丢失已物化的归属信息。Hono历史列表原有unknown响应保留此字段。
- attachmentContentReader支持historyID，使用历史授权HTTP路径及现有服务器凭证、目录，不再附sessionID；普通会话读取仍要求有效owner并维持旧路径。
- 真实HTTP客户端组2通过0失败18断言，新增历史读取字节、路径及无session参数核对；OpenCode/App类型检查通过，SDK生成在隔离XDG目录执行，日志`/private/tmp/octo-sdk-studio-history-meta.log`。
- 图库组件尚未切换为此读取函数，下一步需按缩略图资产ID加载并释放Blob预览，P6仍未完成。

## 第六十九轮：Studio历史图库直接读取资产缩略图

- 历史图库网格增加StudioHistoryThumbnail，按historyID/thumbnailAssetID及目录使用现有服务器凭证读取资产Blob，复用loadAttachmentURL请求取消、迟到结果防护与Object URL释放；旧thumbnailUrl继续作为加载中/失败回退。
- StudioImage保留thumbnailAssetID，thumbnailMediaSrc仅在合法资产ID且ready时接受Blob缩略图；其他Blob值仍回退原图。详情/全屏仍使用原有兼容视图，后续继续接入。
- 媒体规则和实际历史HTTP客户端合跑15通过0失败71断言，日志`/private/tmp/octo-history-gallery-assets.log`；首次类型检查发现FileManagerMedia字符串duration不适合直接展开到StudioImage，改为显式图片字段映射后App类型检查通过。
- 当前证明网格代码和传输/选择规则，完整图库视觉与删除会话后浏览器端到端验收仍需完成，P6不宣称通过。

## 第七十轮：图库预览状态生命周期

- StudioHistoryThumbnail复用独立useStudioHistoryAsset状态逻辑，保持现有授权传输和旧URL回退；组件不再各自管理异步Blob状态。
- 新测试覆盖切换历史条目取消旧请求、迟到Blob不发布、成功URL释放、切回无资产旧条目清除状态，以及404失败不留下Blob URL从而允许兼容回退。状态/媒体规则15通过0失败62断言，App类型检查通过。
- 测试使用可控异步读取验证生命周期，真实HTTP已有前轮传输测试；此处不冒充完整图库DOM或真实浏览器视觉验收，P6/P7剩余Gate保持未完成。

## 第七十一轮：详情与全屏历史预览读取资产缩略图

- Studio历史详情和全屏预览现在优先读取historyID/thumbnailAssetID授权的缩略图Blob，并使用共享生命周期hook；读取失败继续回退旧thumbnailUrl，关闭/切换时中止请求并忽略迟到结果。
- 新增关闭预览时请求取消及迟到Blob不发布测试；预览生命周期与媒体规则16通过0失败65断言，日志`/private/tmp/octo-studio-history-detail-asset.log`。App类型检查通过，日志`/private/tmp/octo-studio-history-detail-typecheck.log`。
- 本轮接入历史图片的详情/全屏路径，视频海报可复用相同回退函数；没有做Studio完整DOM/真实服务端全链路验收，不代表P6或P7 Gate完成。

## 第七十二轮：HTTP上传流式落盘

- 新增Blob Store临时流写入：分块累计SHA256和大小、受限保存16字节MIME探测头、文件fsync后再校验/发布；超限、取消、流失败和校验失败都会删除临时文件。管理器先在临时文件完成上传，随后短暂持GC锁发布并写资产元数据，避免网络读取期间长期占用GC锁。
- HTTP上传不再调用整段Buffer拼接；直接把Request.body交给管理器，按真实字节限制100MiB，并核对可选Content-Length，授权仍先于读取。旧readAttachmentBody保留作通用兼容工具和边界测试，不再位于生产上传路径。
- Bun 1.3.13 Blob Store + Manager回归12通过0失败90断言，日志`/private/tmp/octo-attachment-stream-store-final.log`；真实Session授权流式上传/读回及虚报长度拒绝1通过4断言，日志`/private/tmp/octo-attachment-stream-route-final.log`；OpenCode类型检查通过，日志`/private/tmp/octo-attachment-stream-typecheck-final.log`。
- 完整HTTP路由测试仍受本机FSEvents初始化失败影响，故不计为全路由通过；流式上传由独立真实Session/Manager测试覆盖。更多格式嗅探、完整HTTP Hono/Effect复核及其余P2/P7 Gate仍未完成。

## 第七十三轮：扩展附件魔数与MIME一致性校验

- 资产入库复用已有签名探测逻辑，校验PNG/JPEG/GIF/BMP/WebP/PDF/ZIP/WAV/MP3/MP4；这些MIME声明必须匹配内容。请求声明`application/octet-stream`时，命中已知签名会规范为真实MIME，未知二进制保持原声明。流式上传只缓存16字节探测头，不重新整文件读入内存。
- 新增伪造PDF/音频/视频MIME拒绝，以及通用二进制的PNG/WAV/MP3/MP4签名识别。附件数据/存储/管理、Studio WebP缩略图和Portable Studio媒体5文件合跑37通过0失败181断言，日志`/private/tmp/octo-attachment-mime-complete.log`；OpenCode类型检查通过，日志`/private/tmp/octo-attachment-mime-typecheck.log`。
- 签名覆盖仍不是所有Office、容器和编解码格式的完整探测；不影响既有扩展名逻辑，但相关安全验收及P2/P7 Gate仍未通过。

## 第七十四轮：回收已发送的浏览器草稿附件

- 明确移除输入框附件时清理对应IndexedDB Blob；普通消息、快捷命令和Shell命令成功后批量清理本次发送的本地draft-attachment引用。失败或中止仍保留Blob供恢复/重试，未发送和排队草稿不做启动期清理。
- 清理函数只接受规范draft-attachment URL，忽略其他URL及畸形引用，并在单个IndexedDB事务中批量删除。
- App prompt发送回归6通过0失败48断言，日志`/private/tmp/octo-draft-cleanup-submit-final.log`；Chrome真实IndexedDB重载、读取、上传、合法/无效引用清理和100MiB流读取回归1通过0失败7断言，Chrome 158.0.8127.108，日志`/private/tmp/octo-draft-cleanup-chrome-retry.log`；App类型检查通过，日志`/private/tmp/octo-draft-cleanup-typecheck-final.log`。
- 浏览器首次测试被沙箱阻止在随机回环端口绑定，批准后独立重跑通过；除成功发送路径依靠prompt发送回归及浏览器存储实测外，尚未运行完整App UI上传/发送/重启E2E，P5/P7 Gate继续未完成。

## 第七十五轮：Studio历史输入图片资产读取

- Studio历史会话重建用户输入图片时保留`assetID`和`sessionID`；预览、拖拽复用及点击复用通过共享`useAttachmentURL`读取受权Blob，`asset://`不再流入DOM。
- 提示词扩展确认后再次生成时，对资产引用经附件读取接口取回Blob并转Data URL；历史URL图片仍沿用原始引用，不额外改变远程图读取路径。
- 新增Studio历史图片资产引用/会话归属回归测试。turns测试65通过0失败184断言，App类型检查通过，`git diff --check`通过。
- 本轮覆盖Studio消息历史输入图，不代表Studio/MCP全链路或删除会话后历史图库验收完成；P5/P6/P7仍有强制Gate未完成。

## 第七十六轮：Make/Insight 用户附件保留资产标识

- 复核预览调用点发现Make `userAttachments` 与Insight图片列表在FilePart映射时丢弃`assetID`，历史资产虽经过`useAttachmentURL`，但读取请求无法正确识别资产引用。
- Make展示对象保留assetID并传入附件读取hook；Insight turn图片投影保留assetID并通过已有hook读取。旧URL和本地附件分支维持原处理。
- App类型检查通过，UI类型检查通过；附件URL生命周期回归2通过0失败6断言。一次UI测试命令引用了app专属preload而未运行测试，改为包内正确命令后通过，该次无效命令未计入验证。
- 本轮覆盖Make/Insight历史图片预览的数据透传和共享生命周期单测，不代表完整页面DOM、E2E或P5/P7 Gate通过。

## 第七十七轮：Studio普通生成历史引用恢复资产身份

- 扩展普通Studio结果回放：从生成请求重建参考图列表后，与同一用户消息的FilePart按原URL/asset URI匹配，补回assetID与会话作用域，使旧请求元数据不再让新版资产引用失去授权读取信息。
- 回归构造真实`asset://` FilePart和工具请求引用，断言历史预览保留资产ID与sessionID。Studio turns测试66通过0失败185断言；App类型检查通过。
- 该映射覆盖普通生成参考图历史；源图类型、不同请求参数格式及完整浏览器图片操作链路仍需进一步验收，P6/P7 Gate未通过。

## 第七十八轮：附件UI授权读取集成复核

- 对Make/Insight历史图片数据透传及Studio普通生成历史资产身份补全后的传输层执行真实本机HTTP回归，覆盖上传二进制、目录编码、现有服务凭证、Session授权读取及未授权拒绝。
- 附件客户端HTTP测试2通过0失败18断言。首次沙箱回环端口绑定被拒，授权后在同一固定Bun版本重跑通过；未把首次环境失败记为测试失败或通过。
- 该证据验证附件传输和会话授权边界；Make/Insight完整DOM渲染、Studio实际图像预览/生成浏览器E2E及剩余平台/发布Gate仍未完成。

## 第七十九轮：真实MCP资源与工具图片持久化验收

- 在提示处理集成测试中启动真实本机MCP JSON-RPC服务，分别返回Resources读取Blob和Tool image内容；执行Session Prompt并检查最终存储：资源FilePart及completed ToolPart附件均使用`asset://`和`assetID`，消息JSON不含原Base64。
- 固定Bun 1.3.13专项1通过0失败10断言，耗时约17秒。沙箱首次运行无法绑定随机回环端口；在授权环境重跑同一命令通过。
- 此证据覆盖两条MCP实际写入链路和持久化结果，不覆盖全部MCP音频/各Resource MIME及真实外部MCP服务器；P3/P6/P7整体Gate仍未通过。

## 第八十轮：模型上下文附件双读单写实路由验证

- 真实提示词/模型HTTP fixture提交两个相同Data URL图片，经资产内容读取后发出含`image_url`和原Base64内容的模型请求；随后重新读取数据库消息，两个FilePart均只含asset URI/assetID。证明模型请求解码只作用于临时请求副本，持久化仍为独立资产。
- 固定Bun 1.3.13专项1通过0失败5断言，耗时约5.6秒；仅在授权本机HTTP监听后运行。
- 本轮验证图片模型请求路径，不覆盖图像供应商真实云端契约、视频/音频模型或100MiB极限性能；P3/P7 Gate仍未完成。

## 第八十一轮：隔离附件回归并复核性能

- 连续两次默认并行运行暴露GC集成fixture与其他测试文件共享进程级SQLite内存数据库/附件根目录产生的缺失Blob竞争；同一GC文件在独立串行时通过。未删除或弱化任何断言。
- OpenCode `test` 与 `test:ci` 脚本加入Bun 1.3.13支持的逐文件`--isolate`，使每个文件的全局内存数据库/fixture状态独立。采用更新后的隔离参数，附件全目录12个文件32通过0失败316断言；GC组覆盖原本失败的两条场景。OpenCode类型检查通过。
- 同次100MiB流性能实测：校验约249ms、读取约527ms、最大输出块64KiB、采样RSS增量约1.8MiB；100MiB落盘约764ms，重复校验p50约473ms/p95约513ms；100次并发大PNG上传p50约95ms/p95约160ms且零额外重复Blob。3000条消息首屏读取p95约0.73ms、响应约18.5KB。
- 以上为本机Darwin x64/Bun 1.3.13数据，不等同Windows/Linux性能或全量仓库回归；P7其余验收仍未完成。
