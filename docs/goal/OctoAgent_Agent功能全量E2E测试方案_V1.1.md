# OctoAgent 桌面端 Agent 功能全量 E2E 测试方案 V1.1

- 日期:2026-12-31(V1.0 → V1.1:基线切 DSH 0.4.0-rc.2、workflow 域改降级验证、补 0.4 新能力面)
- 分支:`exp/m16-boundary-plan`(DSH 基底线,commit da284aab3 起)
- 基线:DSH `@deepseek-ai/dsh@0.4.0-rc.2`(纯净安装,manifest 949 文件,哈希 `47466b77e0b4…`,CI 可复现已验证),glm-5.3 真模型;本地安装 `~/octo-dsh-runtime-04`(`OPENCODE_RUNTIME_DSH_BIN` 指向),0.3 安装保留为回退
- 关联:验收记录第十一/十二批(已完成部分)、第十三批(DSH 0.4 升级与存量迁移);能力分界表(七能力域)见 M16 任务书
- 约束:零 DSH 改动(隔离层/前端可改);每轮缺陷当轮修复+回归+入台账(第十四批起)

## 0. 环境与方法

| 项 | 内容 |
|---|---|
| 环境 | dev 桌面端(`packages/desktop`,CDP 9222)+ DSH 0.4 sidecar + 工作区 `/Users/myheaven/Documents/test` |
| 驱动 | Playwright 经 CDP(真实鼠标/键盘事件,非合成 `el.click()`);DSH 会话日志(`node:zlib` 的 `zstdDecompressSync` 解压 `session.v4.jsonl.zstd`)做服务端交叉验证;SSE 原始流探针(fetch 流式读,含 `event:` 命名事件) |
| 判定 | 每用例三维度:①UI 渲染(截图+DOM 断言)②服务端落盘(journal 事件序列)③事件流(SSE 到达)——三者一致才判过 |
| 已知环境限制(不测) | Studio 图像生成(dev 渠道指向 `localhost:3000` 本地 mock 未运行)、语音输入(无麦克风)、真实账号登录登出、打包版更新流 |
| 0.4 专属注意 | workflow 家族已被 0.4 移除(§1.6);压缩策略走新语义(`headroomTokens`/`quoteRatio`,存量迁移已验);团队模式启用改 profile 级(README),团队用例需确认开关行为 |

状态标记:✅ = 通过;⚠ = 已测未过(缺陷入台账);◐ = 部分覆盖/阻塞;⬜ = 待测。R1–R9 见第十四至二十一批;§1–§4 完毕(修复链:488429158/985d76086/e450a41a8/f300c0992/46dc0171a/8aae79555;D-7/8+D-1+R9-1 留专项)。

## 1. Agent 七能力域(对齐能力分界表)

### 1.1 Agent Loop 会话回路

- ✅ prompt→模型→回复完整回合(回合落盘、turn/end completed、usage)
- ✅ 中止(abort):提交键变停止→`POST /abort` 200→回合终止
- ✅ 多轮连续对话(R1:5 轮含跨轮记忆召回)
- ✅ **工具调用闭环**(R1:bash/read/write+edit 四例全过;工作区内免弹 dock 属 0.4 语义,越界升级经 R1 修复后必弹)
- ⚠ 重新生成(R1:测 FAIL——fork 写句柄缺陷,已记录待专项)
- ⚠ 继续(R1:同 fork 缺陷)
- ◐ 回合中模型切换(R1:阻塞于单模型环境;机制面已验:菜单可开、queued-route 端点 200、hint 组件在)
- ✅ 上下文压缩(R1:/compact 全链:command/run→compaction→UI 回执;⬜ 长会话自动压缩待长会话场景补)
- ⚠ 会话搜索(R1:测 FAIL——桌面流无入口、dsh-session-search 零接线,缺陷已记录)
- ◐ 辅助模型链(R1 观察:服务端 11/11 会话标题生成生效;侧栏实时同步为缺陷④)

### 1.2 Goal 目标

- ✅ /goal 设定目标(R2:命令面创建→goal/change 事件链→面板渲染→三轮驱动→文件落盘)
- ✅ goal 驱动多轮(R2:3 轮 goal-round 注入循环,零人工,update_goal complete 收束)
- ✅ 控制面 goal 读桥(R2:200 且与 journal 逐字段一致;附 goals 集合端点)

### 1.3 Plan Mode 计划模式(M16 已建)

- ✅ 进入/退出计划模式(`/plan` 斜杠命令)
- ✅ exit_plan_mode→NativePlanReview 审阅 UI→批准→退出计划模式继续执行(全链路,含 journal 与应答回传)
- ✅ 反馈回路(R3:语义链路四验收点旁路验证全成立——反馈回传/重新规划/再审/批准退出;UI 阻塞已修 e450a41a8)
- ✅ 稍后答复后重新唤起(R3:dismiss 语义 journal 明文记录、计划模式保持、20s 审阅 UI 再现)

### 1.4 Subagent 子代理

- ✅ 派发 octo_code 子会话(R4:全链 23s——创建/卡片/回传/落盘)
- ⚠ 归属渲染(R4:三重断链——子会话 SSE/agent 字段/卡片状态,前端专项已记录)
- ✅ 结果回传与整合(R4:send_message→inbox→turn2 核验总结)
- ◐ 中止(R4:级联中止已修 f300c0992;中止窗口极窄+后台无 UI 停止手段已记录)

### 1.5 Agent Teams 团队

- ⚠ 团队开关(R5:404 已修 46dc0171a——wrapper 补 directory;409 次序约束记录为产品决策;0.4 语义=根会话级启用)
- ✅ 看板渲染+实时更新(R5:≤2.4s,根会话事件流触发 REST 重拉,非专用 SSE;容错改派实证)
- ✅ 协作面板与 agent-instances(R5:四区完整,全 live,含查看/引用/进入)
- ✅ 子代理控制(R5:中断 ≤4s 生效,含确认弹层;模型侧原生控制工具实证)

### 1.6 Workflow 工作流(0.4 能力已移除,改降级验证)

DSH 0.4 整体移除 workflow 家族(`tool-workflow/*` 事件保留 log-only 仅供旧日志)。原"运行完整 workflow"两用例失去 DSH 依托,改为:

- ✅ 前端入口降级(R6:入口可见可点但零崩溃,模型以 subagent 并行自然降级;W-1 开口=入口未隐藏/无提示,产品决策)
- ✅ 旧会话轨迹只读(R6:56 会话零 workflow 事件;旧 0.3 会话 UI 零报错;合成事件注入正向验证精确返回)

### 1.7 Jobs 定时任务

- ⚠ NL 创建全环(R7:D-1 双调度断链——模型 schedule_create 走 DSH 原生存储,不写产品表,任务永不执行;UI 手动路径全环 PASS)
- ✅ 任务列表/执行历史/刷新(R7:双 surface+事件驱动+审计保留)
- ✅ 启用/禁用/编辑/删除(R7:全环含 76s 禁用验证+编辑生效+过期 400 设计内;D-2 闹钟入口 SPA 不现)
- ✅ schedule 模型解析链(R7:model=NULL 两次执行均 glm-5.3,与主会话一致,worker 复用活跃 runtime)

## 2. 会话与内容操作

- ✅ 创建/删除/重命名/置顶(含会话列表事件实时性——第十二批修复后 live 验证)
- ✅ 分组(R8 测出 D-6 外键断链,已修 8aae79555——mapSession 补影子 session 行)
- ◐ 分享(R8:链接 500=环境缺分享服务;ZIP✓/Markdown✓)
- ✅ 分支 fork 本体(R8:1s 复制+标题继承;prompt 500=R1 已知 P1)
- ⚠ 回退(R8:D-7 入口不渲染+D-8 UI 不刷新;服务端正确)
- ⬜ 继续(continue from message)
- ✅ 附件(R8:pill→模型 read 答对;图片多模态守卫=预期)
- ✅ 文件面板(R8:树 45/筛选/预览;diff toggle 不可达 P2;VCS 按钮渲染未点)
- ✅ 终端(R8:pty 200 zsh canvas 正确,echo/pwd 输出对)
- ✅ todo dock(R8:todo_write×4 事件+面板渲染+折叠)
- ⬜ question dock(模型提问应答)/ permission dock(工具授权,与 1.1 工具闭环同测)
- ✅ 长会话稳定性(R8:6 turns 0 error 0 泄漏;自动压缩未触发=短会话)

## 3. 技能/知识/资产

- ✅ 技能库+@skill 引用(R9:全链含 <skill_content> 注入+模型遵守;R9-1 间歇锁 composer 留专项)
- ✅ 技能配置读取(R9:tool/call+import:false 门控生效)
- ✅ 资产库(R9:空态正确——平台资产内建空/产品资产需先选产品)
- ✅ 设计系统+优秀实践(R9:数据空态正确,注入链路不可达=无绑定数据)

## 4. 模型与配置

- ✅ 模型选择器(弹层打开/模型列表/Agent Teams 开关位)
- ✅ 提供商配置(R9:列表+状态+自定义入口渲染正常)
- ✅ 模型列表(R9:8 项+搜索过滤;深度思考未测=单模型环境)
- ✅ MCP(R9:添加入口+3 内置 server 连接状态正常;工具调用未测=需 server)
- ✅ 记忆管理(R9:39 条+开关+删除入口 UI 渲染正常)
- ✅ 插件页冒烟(M17:列表/发现/空状态)
- ◐ M17 深测(R9:发现页索引添加/移除✓;配置编辑阻塞=无可用入口行;安装/卸载未深测)

## 5. 应用壳与跨切面

- ✅ 全页面渲染巡游、✅ 设置 8 标签按钮走查、✅ 基础卡顿测量(0 long task/0 慢查询)
- ⬜ 多工作区切换(workspace switcher→目录上下文切换)
- ⬜ 深链 `opencode://` 分享会话打开
- ⬜ 窗口状态恢复(重开恢复会话/tab)
- ⬜ i18n 中英切换
- ⬜ 键盘快捷键(Enter 提交/Shift-Enter 换行/Esc 关闭/斜杠面板导航)
- ⬜ 新用户首启引导路径(临时清 localStorage 模拟新用户;注意项目引导弹窗为设计行为)
- ⬜ **错误恢复**:侧车崩溃重连、SSE 断线重连(Last-Event-ID 补发)、DSH 进程异常
- ⬜ 性能:冷启动耗时、会话创建延迟、100+ 会话列表渲染

## 6. 连接面(贯穿执行,随时记录)

- ✅ 24 端点巡游审计(全 2xx/3xx)、✅ SSE 三流连通(global event / session events / plugins events)、✅ 会话列表事件
- ⬜ octo 控制面 21 个扩展端点逐一驱动(goal/jobs/board/插件操作)
- ⬜ IPC 面:文件选择器/对话框/存储(随对应功能用例覆盖)
- ⬜ SSE 断流重连与事件补发

## 7. 执行计划与产出

- **顺序**:§1→§2→§3→§4→§5,§6 贯穿记录;每个能力域一轮
- **每轮产出**:用例截图 + journal 证据 + SSE 事件记录;缺陷当轮修复+回归,入验收记录第十四批起
- **规模**:待测 ⬜ 约 57 个用例(较 V1.0 +3:会话搜索/辅助模型/workflow 降级对),预计 6–8 轮;高风险优先:工具授权、子代理、团队看板、定时任务全环、M17 深测
- **测试工作区操作授权**:附件/VCS(拉取/提交代码)等会写文件的操作默认在 `/Users/myheaven/Documents/test` 直接执行

## 8. 待确认决策点(用户)

1. 范围增删(如 Studio 图像生成是否起本地 mock 一并测)
2. 域优先级(默认按章节顺序,可指定先打穿某域)
3. 测试工作区写操作授权(默认直接执行)
4. workflow 前端入口的产品口径(§1.6:接管编排 / 下线入口——影响该域验收标准)
