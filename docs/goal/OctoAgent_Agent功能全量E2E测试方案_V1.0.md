# OctoAgent 桌面端 Agent 功能全量 E2E 测试方案 V1.0

- 日期:2026-12-30
- 分支:`exp/m16-boundary-plan`(DSH 基底线,commit a95404930 起)
- 基线:DSH `@deepseek-ai/dsh@0.3.0-rc.2`(纯净安装,manifest 哈希 `72572de5b2dd…`),glm-5.3 真模型
- 关联:验收记录第十一/十二批已完成部分见 `OctoAgent_M16_能力分界契约与Plan原语验收记录_V1.md`;能力分界表(七能力域)见 M16 任务书
- 约束:零 DSH 改动(隔离层/前端可改);每轮缺陷当轮修复+回归+入台账

## 0. 环境与方法

| 项 | 内容 |
|---|---|
| 环境 | dev 桌面端(`packages/desktop`,CDP 9222)+ DSH sidecar + 工作区 `/Users/myheaven/Documents/test` |
| 驱动 | Playwright 经 CDP(真实鼠标/键盘事件,非合成 `el.click()`);DSH 会话日志(`node:zlib` 的 `zstdDecompressSync` 解压 `session.v4.jsonl.zstd`)做服务端交叉验证;SSE 原始流探针(fetch 流式读,含 `event:` 命名事件) |
| 判定 | 每用例三维度:①UI 渲染(截图+DOM 断言)②服务端落盘(journal 事件序列)③事件流(SSE 到达)——三者一致才判过 |
| 已知环境限制(不测) | Studio 图像生成(dev 渠道指向 `localhost:3000` 本地 mock 未运行)、语音输入(无麦克风)、真实账号登录登出、打包版更新流 |

状态标记:✅ = 已覆盖(第十一/十二批);⬜ = 待测。

## 1. Agent 七能力域(对齐能力分界表)

### 1.1 Agent Loop 会话回路

- ✅ prompt→模型→回复完整回合(回合落盘、turn/end completed、usage)
- ✅ 中止(abort):提交键变停止→`POST /abort` 200→回合终止
- ⬜ 多轮连续对话(5+ 轮上下文保持与引用)
- ⬜ **工具调用闭环**:bash/read/write/edit 各一例——触发→permission dock 授权→批准执行→结果渲染→journal 中 tool/call+tool/result
- ⬜ 重新生成(regenerate)
- ⬜ 继续(continue)
- ⬜ 回合中模型切换(queued model switch hint 显示与生效)
- ⬜ 上下文压缩:`/compact` 手动;长会话自动压缩触发
- ⬜ 会话搜索(session-query)

### 1.2 Goal 目标

- ⬜ `/goal` 设定目标→goal 面板渲染(轮次/进度)
- ⬜ goal 驱动多轮执行直至完成/终止(goal-round-driver)
- ⬜ 控制面 `/experimental/runtime/session/{id}/goal` 读桥

### 1.3 Plan Mode 计划模式(M16 已建)

- ✅ 进入/退出计划模式(`/plan` 斜杠命令)
- ✅ exit_plan_mode→NativePlanReview 审阅 UI→批准→退出计划模式继续执行(全链路,含 journal 与应答回传)
- ⬜ **反馈回路**:填修改意见→回传模型→按意见重新规划→再审阅
- ⬜ "稍后答复"(dismiss)后重新唤起

### 1.4 Subagent 子代理

- ⬜ 派发 `octo_code`/`octo_design` 子会话(发明确要派发的任务)
- ⬜ 子会话消息在主会话的归属渲染(气泡/折叠/锚点)
- ⬜ 子代理结果回传主会话与整合
- ⬜ 子代理中止/失败处理

### 1.5 Agent Teams 团队

- ⬜ 团队开关(NewSessionTeamToggle)建团队会话
- ⬜ **看板(team-tasks)渲染 + 事件驱动实时更新**(board SSE+team/task journal 事件,实机驱动而非仅守卫测试)
- ⬜ 协作面板(collab panel)与 agent-instances 显示
- ⬜ 子代理控制(subagent-control)

### 1.6 Workflow 工作流

- ⬜ 工作流意图 chip、模式切换(toggleWorkflowMode)
- ⬜ 一次完整 workflow 运行(workflow-run 事件与 UI)

### 1.7 Jobs 定时任务

- ⬜ 自然语言创建定时任务→落库→到点执行→产生会话(全环)
- ⬜ 任务列表/执行历史(200 条索引)/刷新
- ⬜ 启用/禁用/编辑/删除任务
- ⬜ schedule 默认模型解析链(recent-model,历史 bug 区)

## 2. 会话与内容操作

- ✅ 创建/删除/重命名/置顶(含会话列表事件实时性——第十二批修复后 live 验证)
- ⬜ 分组:创建/删除/移动会话入组
- ⬜ 分享:链接生成/导出日志 ZIP/复制 Markdown
- ⬜ 分支(fork)
- ⬜ 回退(revert 到历史消息)
- ⬜ 继续(continue from message)
- ⬜ 附件:上传→发送→预览→移除
- ⬜ 文件面板:文件树/diff 视图/拉取代码/提交代码/上传(VCS 操作直接在测试工作区执行)
- ⬜ 终端面板(DSH terminal)
- ⬜ todo dock(任务清单渲染与勾选)
- ⬜ question dock(模型提问应答)/ permission dock(工具授权,与 1.1 工具闭环同测)
- ⬜ 长会话(30+ 轮)稳定性

## 3. 技能/知识/资产

- ⬜ 技能库浏览 + **@skill 引用到对话**(技能注入生效)
- ⬜ 技能配置读取(skill_config)
- ⬜ 资产库:产品资产浏览/下载/引用
- ⬜ 设计系统页、优秀实践页(注入对话)

## 4. 模型与配置

- ✅ 模型选择器(弹层打开/模型列表/Agent Teams 开关位)
- ⬜ 提供商配置页
- ⬜ 模型添加/删除、深度思考选项
- ⬜ **MCP**:添加 server→连接→工具在会话中被调用
- ⬜ 记忆管理:会话写入记忆→面板查看→清除
- ✅ 插件页冒烟(M17:列表/发现/空状态)
- ⬜ **M17 深测**:插件配置编辑+实时应用、安装/卸载、发现页添加索引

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
- **每轮产出**:用例截图 + journal 证据 + SSE 事件记录;缺陷当轮修复+回归,入验收记录第十三批起
- **规模**:待测 ⬜ 约 55 个用例,预计 6–8 轮;高风险优先:工具授权、子代理、团队看板、定时任务全环、M17 深测
- **测试工作区操作授权**:附件/VCS(拉取/提交代码)等会写文件的操作默认在 `/Users/myheaven/Documents/test` 直接执行

## 8. 待确认决策点(用户)

1. 范围增删(如 Studio 图像生成是否起本地 mock 一并测)
2. 域优先级(默认按章节顺序,可指定先打穿某域)
3. 测试工作区写操作授权(默认直接执行)
