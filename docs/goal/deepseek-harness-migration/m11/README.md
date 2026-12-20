# M11 执行台账（四向核对）

- 任务书：`docs/goal/OctoAgent_DSH_M11合入收口与多Agent工作台任务书_20261219.md`
- 分支：`exp/harness-base-switch`　起点 HEAD：`0e1196a99`
- 状态取值：`TODO` / `WIP` / `DONE` / `BLOCKED` / `未执行`
- 规则：任务书条目 ↔ 执行记录 ↔ 提交说明 ↔ 账本；未执行必须写明原因，不得留空。
- 验收清单：`m11/AT_CHECKLIST.md`；四向审计：`scripts/m11-fourway-check.py`。
- **范围调整（用户 2026-12-20）**：**M11-D 整阶段不做**；M11-D-4（缺脱敏副本）与 M11-0-5 的 D-R165-1（Studio board FK）不做；**M11-A-7 正式集成不做**（不合入 dev、不推送、不打 tag、不发布、不签名）。其余 M11-0/A/B/C/E 条目继续。

## 批次索引

| 批次 | 提交 | 摘要 |
| --- | --- | --- |
| 第一百四十批 | `c26e95c27` | M11-0-1 安全裁决包（7 条按建议执行登记）、M11-0-2 R-166 修复（8 处理器不持久登记 + URL 校验）、M11-0-10 session-resolve header 形状修复、M11-B-2 C-4 S1 只读桥接收口（含在飞实现提交） |
| 第一百四十一批 | `77f2e4781` | M11-0-3 R-164 `local:` 收敛（共享 file-access-roots）、M11-0-4 R-163 残留（list-directory/export-zip/html-to-pdf/run-pixso-build）+ R-159 7 处 iframe 严格沙箱 |
| 第一百四十二批 | `afc1590d6` | M11-0-6 D12① 终端面板接通（/make 与 /insight 挂 TerminalProvider + TerminalPanel + 入口 + 命令） |
| 第一百四十三批 | `c1c651b94` | M11-0-5 R-165① Studio 画布模式与创建幂等键（DSH 路径） |
| 第一百四十四批 | `b53ab8a19` | M11-0-7 AT-23 英文泄漏与 i18n（第一部分） |
| 第一百四十五批 | `8b9bee76a` | M11-0-7 AT-23 定时任务组件 i18n |
| 第一百四十六批 | `c5728fefc` | M11-0-9 D-AT08-1① plans 上界作用于已加载窗口 |
| 第一百四十七批 | `90fdb918b` | M11-0-8 `/insight` 覆盖与 C-1 入口一致性 |
| 第一百四十八批 | `439285102` | M11-0-11 C-6 exposed 声明与 `/capabilities` 路由；C-2 记录 |
| 第一百四十九批 | `0c8eb6f4e` | M11-0-12 M10-D 收尾（D-6/D-9 实施） |
| 第一百五十批 | `c53730e91` | M11-0-13 推理档位错误码专用 UI 映射 |
| 第一百五十一批 | `f7a2ca639` | M11-0-15 M10-B-5 打包源固化与 Node 门槛对齐 |
| 第一百五十二批 | `ebe8544af` | M11-A-1 试合并重跑（36 文件 / 133 块） |
| 第一百五十三批 | `1592d125d` | M11-0-16 账本重签：RELEASE_CHECKLIST §15 / FINAL_ACCEPTANCE / AT 主表与 0.3 注 / TEST_REPORT / README 顶部 |
| 第一百五十四批 | `67d43b238` | M11-B-1 D-C4-1…4 裁决记录；M11-A-2 集成决策包（D-TM/D-I4/D-I5）记录 |
| 第一百五十五批 | `999899849` | M11-0-10 测试按 DSH 版本断言 agentPreset（0.2.2 无 header preset） |
| 第一百五十六批 | `0c0ad907e` | Hono projection/log-export OpenAPI 参数对齐 |
| 第一百五十七批 | `1366ef544` | M11-0-14 重跑证据：runtime 0.3/0.2.2 673/9/0、server 311/1/11 与 317/1/5、app 2075/278/3、desktop 338/0、typecheck exit 0 |
| 第一百五十八批 | `251a79e95` | M11-B-3 C-4 S2 原生任务板写桥（WIP：create/update/setEnabled + 冷会话/CAS 错误码） |
| 第一百五十九批 | `812ad34dd` | M11-B-3 C-4 S2 goals 写桥（create/edit/pause/resume/complete/block/clear） |
| 第一百六十批 | `e2cd1ab2d` | M11-0-13 /make 空态 gate（sessionMessagesLoaded + SessionLoadErrorGate） |
| 第一百六十一批 | `3e0b3cad0` | M11-0-13 忙时模型切换「待生效」提示（双栈 queued-route 路由 + /make /insight composer + i18n） |
| 第一百六十二批 | `cae401692` | M11-B-3 C-4 S2 写适配（产品写前启用 Team + CAS 冲突回读真实任务） |
| 第一百六十三批 | `ccc9e5c9c` | M11-0-7 `/insight` 页附件/压缩/上下文 toast 与崩溃兜底 i18n |
| 第一百六十四批 | `822dcb66e` | M11-0-15 澄清 settings-controller 在 0.3 运行期已激活（/session/composition 探针） |
| 第一百六十五批 | `0f1dfab83` | M11-B-5 M10-E Agent Instance 读取模型首片（E-1/E-2：稳定家族、header/投影/实例数据、双栈路由） |
| 第一百六十六批 | `b11e24c65` | M11-B-5 真实 DSH 父子实例 / catalog / 重启恢复集成测试 |
| 第一百六十七批 | `c1e4405f7` | M11-B-5 实例状态证据（waiting/failed/cancelled/succeeded/blocked，事件桥活动跟踪） |
| 第一百六十八批 | `3cab268e1` | M10-E-3 Agent 拓扑改造（不按 agent 名兜底、无步骤 owner 可见、waiting/blocked/lost 非空闲） |
| 第一百六十九批 | 本轮文档提交 | M11-B-5 E-5 原生底座核验（ctx.jobs 路由替代 jobController；agentTeams 启用与原生读写已验） |
| 第一百七十批 | `fef68f6dd` | M11-0-7 本地文件操作/落盘失败提示 i18n（AT-23/AT-26 继续） |
| 第一百七十一批 | `279e254f9` | M11-0-7 result-viewer action-bar i18n（按钮/tooltip/toast/下载选项） |
| 第一百七十二批 | `eb95522fd` | M11-0-7 result-viewer 组件剩余文案 i18n（加载/失败/重试/空态/本地文件错误） |
| 第一百七十三批 | `ecfe0ab5c` | M11-0-7 file-manager 组件 i18n（labels/toolbar/breadcrumb/toast/空态） |
| 第一百七十四批 | `17eaf5d2f` | M11-0-7 上传校验错误文案 i18n（external/insight 错误码映射） |
| 第一百七十五批 | `0cdfd8382` | M11-B-5 E-1 finishedAt 证据（turn/end durable time + timing fallback） |
| 第一百七十六批 | `64a1a317d` | M11-B-5 AT-07 原生嵌套委派与三层实例树（subagent.maxDepth=2 + 真实 DSH） |
| 第一百七十七批 | `a3d9333fa` | M11-0-7 make 项目文件面板（design-files）i18n |
| 第一百七十八批 | `153974861` | M11-B-5 E-3 拓扑接入真实 Agent Instance 数据 |
| 第一百七十九批 | `1ee462a36` | M11-B-5 TeamProjection.failure 透出到 Agent Instance/拓扑 |
| 第一百八十批 | `65501bfb8` | M11-B-6 工具面快照与原生 multi-agent 工具可见性断言 |
| 第一百八十一批 | `5ff53f82c` | M11-0-5 R-165② DSH 会话持久化 workspaceID |
| 第一百八十二批 | `4702a212d` | M11-0-5 R-165③ 未物化 DSH 会话生命周期 |
| 第一百八十三批 | `3994b59af` | M11-0-5 R-165④⑤ 全局会话列表与复合游标分页 |
| 第一百八十四批 | `7afd53e83` | M11-0-7 make 会话回合（insight-turn）i18n |
| 第一百八十五批 | `2b493673e` | M11-0-7 主壳/侧栏/onboarding i18n |
| 第一百八十六批 | `8ac535f37` | M11-0-7 studio 侧栏/列表 i18n |
| 第一百八十七批 | `3d8e9df63` | M11-B-3 C-4 S2 Phase 0：任务板映射与开关 |
| 第一百八十八批 | `0c93c98b3` | M11-B-3 C-4 S2 Phase 1：board plan 写适配（create/claim/complete/fail） |
| 第一百八十九批 | `962f2bc02` | M11-B-3 C-4 S2 board plan 真实 DSH 集成（0.3/0.2.2 各 3 pass） |
| 第一百九十批 | `e538dcd59` | M11-B-3 C-4 S2 fail 依赖回退与真实 DSH 验证（0.3/0.2.2 各 4 pass） |
| 第一百九十一批 | `fc2ce898b` | M11-B-3 C-4 S2 board plan cancel 与单写守卫扩展 |
| 第一百九十二批 | `32fed472c` | M11-B-3 C-4 S2 board plan pause/resume 适配 |
| 第一百九十三批 | `b750172d8` | M11-B-3 C-4 S2 board plan dispose 适配 |
| 第一百九十四批 | `cf3a0d90f` | M11-B-3 C-4 S2 task-bridge 路由到 board plan |
| 第一百九十五批 | `f7e798d32` | M11-B-3 C-4 S2 host recovery 跳过 board plan |
| 第一百九十六批 | `e3c743585` | M11-B-3 C-4 S2 board-aware host recovery |
| 第一百九十七批 | `b65f65910` | M11-B-3 C-4 S2 board read merge（status/ready） |
| 第一百九十八批 | `ea2b60991` | M11-B-3 C-4 S2 产品 API detail/list read merge |
| 第一百九十九批 | `f34ae459a` | M11-B-3 C-4 S2 board SSE 轮询（按 source） |
| 第二百批 | `653ad9346`（被测 HEAD） | M11-B-6 当前 HEAD runtime 0.3/0.2.2 全量（各 728/9/0） |
| 第二百零一批 | `8e93357e9`（文档 HEAD；code 653ad9346） | M11-B-6 当前 HEAD server/app/desktop 全量与 typecheck |
| 第二百零二批 | `cabe32575` | M11-B-3 C-4 S2 jobs read/kill bridge（ctx.jobs） |
| 第二百零三批 | `e3fbb7f76`（被测 HEAD） | M11-A-3 保护清单与当前试合并冲突快照 |
| 第二百零四批 | `exp/m11-a3-trial`（本地工作树，merge 进行中） | M11-A-3 冲突解决起步（2/39 已解决） |
| 第二百零五批 | `exp/m11-a3-trial`（本地工作树，merge 进行中） | M11-A-3 SSE/全局状态/壳层冲突解决（12/39 已解决） |
| 第二百零六批 | `exp/m11-a3-trial`（本地工作树，merge 进行中） | M11-A-3 定时任务前端冲突解决（15/39 已解决） |
| 第二百零七批 | `exp/m11-a3-trial`（本地工作树，merge 进行中） | M11-A-3 工具函数/perf/配置/递归索引冲突解决（22/39 已解决） |
| 第二百零八批 | `exp/m11-a3-trial`（本地工作树，merge 进行中） | M11-A-3 Insight/Make 页面与定时任务服务端冲突解决（29/39 已解决） |
| 第二百零九批 | `exp/m11-a3-trial`（本地工作树，merge 进行中） | M11-A-3 schedule-create-dialog 与测试冲突解决（32/39 已解决） |
| 第二百一十批 | `0f9721858`（本地 trial merge） | M11-A-3 39/39 冲突解决 + 本地 trial merge；验证 WIP |
| 第二百一十一批 | `e39a48aeb`（trial merge 后修复） | M11-A-3 trial merge 定向验证（schedule/HTTP/SSE/perf）；全量 WIP |
| 第二百一十二批 | `e39a48aeb`（trial merge） | M11-A-5 app 全量对比与 typecheck；全量矩阵 WIP |
| 第二百一十三批 | `e39a48aeb`（trial merge） | M11-A-5 server/desktop/dev 功能测试；runtime 全量 WIP |
| 第二百一十四批 | `844458da4`（trial merge 后修复） | M11-A-5 runtime 0.3 全量 + B-10 测试适配；0.2.2 WIP |
| 第二百一十五批 | `844458da4`（trial merge） | M11-A-5 runtime 0.2.2 全量 732/9/0；0.3 重跑中 |
| 第二百一十六批 | `844458da4`（trial merge） | M11-A-5 runtime 0.3 修复后全量 732/9/0；runtime 完成 |
| 第二百一十七批 | `844458da4`（trial merge） | M11-A-4 dev 功能/依赖账 + UI_PARITY 处置更新；model-status 190/0 |
| 第二百一十八批 | `cabe32575`（主分支 code HEAD） | M11-B-6 G2 报告（G2 NOT ACHIEVED）；剩余项清单 |
| 第二百一十九批 | `844458da4`（trial merge） | M11-A-6 CDP 实机走查（模型状态/Memory/Design/资产/定时任务/Insight/Studio/个人助手）；部分完成 |
| 第二百二十批 | `ae354b187`（trial merge 后修复） | M11-A-5 desktop typecheck 修复；五包 typecheck 全通过 |
| 第二百二十一批 | `ae354b187`（trial merge） | M11-A-5 回归 37/0 + DoD 结论：**DONE** |
| 第二百二十二批 | `5ecd2b3b3`（主分支 code） | M11-B-3 jobs start/complete 桥；S1+S2 38/0；完整 dispatch→jobs 仍待 |
| 第二百二十三批 | `f42c9f452`（主分支 code） | M11-B-3 jobs get/wait 桥；S1+S2 40/0；完整 dispatch→jobs 仍待 |
| 第二百二十四批 | `ae354b187`（trial merge） | M11-A-4 补测 70/0 + renderer-media 13/0；D-A4-1；**A-4 DONE** |
| 第二百二十五批 | `417d03c72`（主分支 code） | D-C4-5 混合 dispatch job 路径（flag 默认 off）；0.3 crash tests 7/0 + 5/0；S1+S2 42/0 |
| 第二百二十六批 | `e6577e176`（主分支 code） | 混合 dispatch job 默认开启；runtime 0.3/0.2.2 各 739/9/0；默认 m8 crash 7/0 |
| 第二百二十七批 | `e6577e176`（主分支 code） | G2 clean HEAD 全量：runtime 739/9/0、server DSH 312/1/10、in-tree 317/1/5、app 2094/278/3、desktop 338/0 |
| 第二百二十八批 | `1a7393717`（主分支 code） | M11-B-5 AT-07 标题栏独立实例入口；agent-topology 12/0；app typecheck 0；app 2095/278/3 |
| 第二百二十九批 | `—`（验证，不切换） | board write 全量 735/9/4；D-C4-6 保持 off；M11-B-3 文档收口 |
| 第二百三十批 | `c26b1210f`（主分支 code） | dispatch.job_id 记录 + migration；m8-reliability 54/0；S1+S2 42/0；m8 crash exit 0 |
| 第二百三十一批 | `—`（验证） | 默认 job 路径 m10-receipt-crash 5/0；accepted recovery 以 message receipt 为准 |
| 第二百三十二批 | `62adaee40`（主分支 code） | M11-B-4 S3 启动：删除无调用方 `pendingPlans`；task-plan 35/0；typecheck 0 |
| 第二百三十三批 | `8c3e2d1d9`（主分支 code） | M11-B-3 board 默认 `write`（DSH）；runtime 0.3/0.2.2 各 740/9/0；server DSH 312/1/10 |
| 第二百三十四批 | `—`（审计） | M11-B-4 S3 导出扫描：仅 `pendingPlans` 为无调用方编排；bridge 包装保留；S3 仍 WIP |
| 第二百三十五批 | `—`（记录） | M11-0-14 最新 HEAD 记录：runtime 740/9/0、server DSH 312/1/10、app 2095/278/3；重打包/GUI/最终 SHA 待补 |
| 第二百三十六批 | `ae2497b0e`（主分支 code） | M11-B-5 标题栏入口视图 + 2 组件测试（无 plan 实例树）；定向 14/0；app 全量 2101/278/3（同已知失败） |
| 第二百三十七批 | `—`（A-6 走查） | trial CDP：「接续自」通过；本地斜杠 `/preview` 打开；fork UI/全局命令面板仍未打开；资产预览/Desktop 未执行 |
| 第二百三十八批 | `—`（A-6 核对） | fork/接续自确认：make 页「在新对话中继续」调用 `session.fork`；通用 `useSessionCommands`/DialogFork 在 trial app 无调用点 |
| 第二百三十九批 | `d1eb65561`（主分支 code） | AT-07 真实 DSH GUI：SyncProvider 崩溃、入口刷新、`id` 契约修复；标题栏 Agents 4；app 2102/278/3 |
| 第二百四十批 | `—`（M11-0-8 GUI） | C-1 会话信息在 `/make` 与 `/insight` 走查；Usage/Outline/Changes 与 Markdown/ZIP 导出可达 |
| 第二百四十一批 | `—`（M11-0-6 GUI） | 终端面板打开；Terminal input 存在；输入命令无可见输出；AT-25 未通过 |
| 第二百四十二批 | `20e49ac19`（i18n 修复） | make 文件管理页签/voice 听写/insight/studio 标签 i18n；GUI 显示 File manager + Dictation；AT-26 仍受保护 make 页阻塞 |
| 第二百四十三批 | `409c02a2d`（CORS 修复） | D12 终端预检允许 x-opencode-ticket；终端命令/新建/关闭/拖拽/尺寸/重连通过 |
| 第二百四十四批 | `409c02a2d`（server 复验） | CORS 修复后 server DSH 312/1/10、in-tree 317/1/5（已知失败不变）；CORS 定向 15/0 |
| 第二百四十五批 | `0d30049f3`（i18n 修复） | Insight 工具标题/占位/文件管理页签 i18n；`/insight` 终端按钮与命令通过；Ctrl+Backquote 在 headless 未验证 |
| 第二百四十六批 | `4cb77353a`（i18n 修复） | UI 消息/代码展开收起 i18n；GUI `/insight` 显示 Expand message；make 占位仍受保护文件阻塞 |
| 第二百四十七批 | `48d556617`（i18n 修复） | UI reasoning 标题 i18n；UI 37/0、at23 9/0、app full 2102/278/3；make 占位仍阻塞 AT-26 |
| 第二百四十八批 | `—`（AT-07 GUI 复验） | backend 重启后 GUI 层级保持：Agents 4、四节点；冷状态 Unknown；证据 at07-restart.png |
| 第二百四十九批 | `—`（D-SEC-2 复验） | server Basic auth 401/200：/config 与 /session 无凭据/错凭据 401、正确凭据 200 |
| 第二百五十批 | `—`（AT-13 GUI 复验） | 模型切换：composer 菜单选择 `AT07 Model 2` 成功；未发新 turn、soak 未执行 |
| 第二百五十一批 | `—`（AT-13 下一轮尝试） | 第二模型 mock 支持后发送：出现 `Submission unconfirmed`，无新回复；实际使用未证实（夹具/agent bridge 限制） |
| 第二百五十二批 | `07272aa64`（单写守卫） | TaskRegistry 状态写对 board-backed plan/step 拒绝（withBoardWrite 例外）；plan-board+task-plan 55/0、runtime 全量 574/240/0、真实 DSH M11-B-3 5/5、typecheck 0 |
| 第二百五十三批 | `—`（M11-E-4 清单） | 汇总当前未执行/BLOCKED：S2 字面只读/no-step-row、S3、E-1 starting（254/255 后 lost/recovering 已映射）、plan Dock/AT-26 受保护文件、A-6 资产/Desktop、M11-0-14 最终、M11-C 闸门 |
| 第二百五十四批 | `cbd586b57`（E-1 lost） | 产品计划运行步骤 owner 退出时，仅将实际 worker 标 `lost`；B-5 单测 13/0、in-tree runtime 575/240/0、真实 DSH B-5 各 2/0；starting/recovering 仍 BLOCKED |
| 第二百五十五批 | `41fb1bcc7`（E-1 recovering） | 计划步骤 recovering/queued_after_interruption 将实际 worker 标 `recovering`（DSH live/terminal 优先，lost 优先）；B-5 13/0、runtime 575/240/0、真实 DSH B-5 各 2/0、typecheck 0；starting 仍 BLOCKED |
| 第二百五十六批 | `—`（当前 HEAD 全量复验） | code 41fb1bcc7：runtime 0.3/0.2.2 各 741/9/0；server DSH 312/1/10、in-tree 317/1/5；app 2102/278/3；desktop 338/0；typecheck 全 0；G2 仍 NOT ACHIEVED |
| 第二百五十七批 | `dd6fcc542`（E-1 starting） | live 非 seeded 有 catalog 无 turn 证据 subagent 标 starting；B-5 14/0、in-tree runtime 576/240/0、真实 DSH B-5 各 2/0、service 各 1/0、typecheck 0；真实 DSH 瞬态未观察 |
| 第二百五十八批 | `—`（当前 HEAD 全量） | code dd6fcc542：runtime 0.3/0.2.2 各 742/9/0；server DSH 311/1/11（1 条 JSON parity 隔离 flake，隔离复跑 2/0）；in-tree 317/1/5；app 2102/278/3；desktop 338/0；typecheck 0；G2 未达成 |
| 第二百五十九批 | `—`（风险登记） | R-167：server DSH JSON parity 隔离 flake 登记（隔离复跑 2/0；in-tree 无此失败；疑似测试并行/会话状态泄漏） |
| 第二百六十批 | `—`（D-C4-7 收口） | S2/S3 按 D-C4-7 收口：guarded overlay/cache、字面 no-step-row/物理 overlay 表拆分后置；G2 剩余 plan Dock/R-167/签署 |
| 第二百六十一批 | `—`（G2 签署） | G2 ACHIEVED：D-C4-7 + AT-07 标题栏证据；残余 plan Dock BLOCKED、R-167 open；M11-C 尚未开始 |
| 第二百六十二批 | `fd2bf5ff1`（M11-C-2 首片） | 后端 trace 查询（cursor/eventState/messages，两栈同构）；真实 DSH 0.3/0.2.2 trace 各 1/0；runtime 全量 0.3/0.2.2 各 743/9/0；Inspector UI/AT-09 未做 |
| 第二百六十三批 | `c6d4d62fe`（M11-C-2 结构化） | `trace.turns`/`trace.toolCalls` 从真实 turn/step/tool 事件构建；单测 3/0、真实 DSH trace 各 1/0（30 expect）、gate 14/0、S1 26/0、typecheck 0；Attempt/Checkpoint/Evidence/UI/AT-09 未做 |
| 第二百六十四批 | `bdb9a0508`（M11-C-2 Inspector UI） | titlebar 拓扑「查看」+ `AgentInspector` 身份/状态/turn/step/tool/messages；app 全量 2105/278/3（+3 pass，已知 fail/errors 不变）；Attempt/Checkpoint/Evidence/AT-09/四视图未做 |
| 第二百六十五批 | `bcb1da4f6`（M11-C-2 Inspector 元数据） | 模型、当前目标、当前任务、当前步骤、等待原因；app 全量 2105/278/3（expect 9800）；Checkpoint/Evidence/Attempt/AT-09/四视图未做 |
| 第二百六十六批 | `b2e385cef`（M11-C-2 Inspector 计划段） | `/agent-tasks` 读取计划；步骤 attempts/max、lastError、verification、evidence、checkpoints；app 全量 2105/278/3（expect 9850）；每次 Attempt 历史/AT-09/四视图未做 |
| 第二百六十七批 | `f1efc500f`（M11-C-2 DSH attempt） | 每个 assistant/message 记录 seq+usage，Inspector 按 step 展示；真实 DSH trace 各 1/0（31 expect）、app 全量 2105/278/3（9860 expect）；产品计划逐次 attempt 历史/AT-09/四视图未做 |
| 第二百六十八批 | `f95492077`（M11-C-3 时间线） | 真实 DSH 事件时间线 + type 筛选 + Inspector/Timeline 双 tab；app 全量 2107/278/3（9907 expect）；产品计划事件/cursor/重连/四视图/AT-09 未做 |
| 第二百六十九批 | `d82e7d6c8`（M11-C-3 筛选/cursor） | type/step 筛选 + nextFromSeq 加载更多；app 全量 2108/278/3（9931 expect）；产品计划事件/Agent 选择器/重连/四视图/AT-09 未做 |
| 第二百七十批 | `3937d32fb`（M11-C-1 DAG） | 计划步骤依赖节点/边、blocked/lost/lastError、dependents、Agent 跳转与 DAG tab；app 全量 2110/278/3（9977 expect）；虚拟化/泳道/关键路径/AT-09 未做 |
| 第二百七十一批 | `4b766469c`（M11-C-5 交付验收） | 计划步骤 result/验收/evidence/approver 与 Deliverables tab；app 全量 2112/278/3（10012 expect）；文件交付物/自动 UI 验收/签收流程/合并入口/AT-10 未做 |
| 第二百七十二批 | `583871be7`（M11-C-6 用量） | 真实 token 用量 + turns/steps/LLM/工具/TTFT/decode + Usage tab；app 全量 2114/278/3（10101 expect）；Goal 汇总/成功重试验收/全局任务中心/AT-11 未做 |
| 第二百七十三批 | `e8d3ee8dc`（M11-C-6 修复） | usage/projection 读取使用 DSH session id；真实 usage 路由 0.3/0.2.2 各 1/0、gate 15/0；app 全量 2114/278/3（10102 expect） |
| 第二百七十四批 | `079acf850`（M11-C-6 聚合） | 按 Goal/Agent 聚合家族 token/耗时；缺成员时合计未知；app 全量 2115/278/3（10133 expect）；成功/重试/验收率/全局任务中心/AT-11 未做 |
| 第二百七十五批 | `2372442f4`（M11-C plan directory 修复 + C-7 部分走查） | 真实 DSH plan session DAG/Deliverables 显示；修复 `/agent-tasks` 缺 workspace directory；app 全量 2115/278/3（10133 expect）；AT-09/10/11 完整路径未做 |
| 第二百七十六批 | `7ca7e65e2`（M11-C-6 任务汇总） | 任务成功/失败、重试、验收通过率、步骤验证汇总；app 全量 2116/278/3（10172 expect）；启动/运行/等待拆分、全局任务中心/AT-11 未做 |
| 第二百七十七批 | `350e00ad5`（M11-C-6 项目任务中心） | titlebar 项目任务入口 + 搜索/acceptance 筛选/排序 + 失败/待验收/阻塞汇总；app 全量 2119/278/3（10248 expect）；全局 Goal 总览/历史/批量/GUI 走查/AT-11 未做 |
| 第二百七十八批 | `350e00ad5`（M11-C-6 项目任务中心 GUI 走查） | 真实 DSH 计划会话：Project tasks 显示计划/汇总，搜索 no-match 与 AT07 恢复；全局 Goal 总览/历史/批量/AT-11 未做 |
| 第二百七十九批 | `b88f99fc7`（M11-C DAG/交付联动） | DAG Inspect 切换 Inspector；Deliverables 列 result.files；app 全量 2119/278/3（10252 expect）；AT-09/AT-10 完整路径未做 |
| 第二百八十批 | `d1f1dddaa`（M11-C-6 模型请求追溯） | Inspector 列出真实 request/header 模型请求并标记相邻切换；app 全量 2119/278/3（10264 expect）；重试/恢复完整追溯、启动/运行/等待、AT-09/11 未做 |
| 第二百八十一批 | `7e1b7722d`（M11-C-6 历史范围） | 项目任务中心 all/active/history 范围与随范围汇总；app 全量 2119/278/3（10283 expect）；批量/全局 Goal 总览/AT-11 未做 |
| 第二百八十二批 | `b4f252058`（M11-C 完成计划 GUI + tab 滚动） | 完成计划 accepted 3/3、Deliverables 文件、Usage Tasks 100%；tab 50vh 滚动；app 全量 2119/278/3（10284 expect）；verify:false 无签收验证 |
| 第二百八十三批 | `99f2e1daa`（M11-C-5 人工签收） | 成功且无 verdict 的步骤提供签收按钮，POST approve 后刷新计划；app 全量 2119/278/3（10298 expect）；GUI 签收/版本交付/AT-10 未做 |
| 第二百八十四批 | `99f2e1daa`（M11-C-5 签收 GUI 走查） | 真实 DSH 完成计划：Research 签收后显示 manual/approver，按钮 3→2，无错误；版本交付/自动验收/AT-10 未做 |
| 第二百八十五批 | `3304f59c8`（M11-C-5 签收表单） | 内联签收表单 + 说明，Confirm 签收 / Reject 驳回；app 全量 2119/278/3（10314 expect）；表单 GUI/驳回/版本隔离/AT-10 未做 |
| 第二百八十六批 | `3304f59c8`（M11-C-5 签收表单 GUI 走查） | Build note Confirm passed，Review note Reject failed，按钮 2→1→0，无错误；版本隔离/自动验收/AT-10 未做 |
| 第二百八十七批 | `d319815e7`（M11-C-6 批量暂停/取消） | 项目任务中心勾选 + Pause/Cancel 真实 POST；执行中禁用/成功后刷新；app 全量 2120/278/3（10340 expect）；GUI 批量/全局 Goal/跨项目重启/AT-11 未做 |
| 第二百八十八批 | `d319815e7`（M11-C-6 批量操作 GUI 走查） | Pause -> phase=paused；Cancel -> acceptance=cancelled/phase=cancelled；无错误；全局 Goal/跨项目重启/AT-11 未做 |
| 第二百八十九批 | `6a970d7c1`（M11-C-6 耗时拆） | startup=实例→首事件、run=LLM+工具、wait=墙钟-startup-run；缺输入未知；app 全量 2121/278/3（10360 expect）；GUI/重试恢复/Cost/AT-11 未做 |
| 第二百九十批 | `52e2a557d`（M11-C-6 恢复证据） | Inspector 显示 phase/recoveryEpoch/autoContinue/waiting/blocked 与步骤 state/resumeBlocked/effectOutcome；app 全量 2121/278/3（10400 expect）；逐次 attempt/Cost/全局 Goal/AT-11 未做 |
| 第二百九十一批 | `f48fb6162`（M11-C-3 产品时间线） | 时间戳 milestone/checkpoint/claim 产品事件；app 全量 2122/278/3（10422 expect）；无时间戳事件/重连/完整四视图/AT-09 未做 |
| 第二百九十二批 | `d8302f245`（M11-C-3 轮询） | Timeline 可见时每 2s 从 nextFromSeq 轮询，成功推进/seq 去重/失败保持 cursor；app 全量 2123/278/3（10425 expect）；不是 SSE/Last-Event-ID |
| 第二百九十三批 | `8a4e99371`（M11-C-1 关键路径） | 按真实 dependsOn 标记最长依赖链；app 全量 2123/278/3（10438 expect）；泳道/虚拟化/失败影响/AT-09 未做 |
| 第二百九十四批 | `19fcafb4b`（M11-C-1 失败影响） | failed/blocked/lost 递归下游并标记 impacted；app 全量 2123/278/3（10449 expect）；泳道/虚拟化/AT-09 未做 |
| 第二百九十五批 | `01837dd9c`（M11-C-4 右侧工作台） | session 右侧 Workbench tab + embedded AgentInstancesEntry；app 全量 2125/278/3（10464 expect）；GUI/完整四视图/AT-09 未做 |
| 第二百九十六批 | `01837dd9c`（M11-C-4 可达性复验） | CDP 走查 `/make`：无 Workbench tab，legacy 侧栏未被 MakePage 挂载；新增 R-168；完整布局 BLOCKED（保护文件），本轮无代码 |
| 第二百九十七批 | `1855a1b57`（M11-C-1 分层视图） | 按依赖深度分组 Layers/List 切换；app 全量 2125/278/3（10482 expect）；虚拟化/泳道列/AT-09 未做 |
| 第二百九十八批 | `1855a1b57`（M11-C-1/C-6 GUI 走查） | 真实 DSH 完成计划：DAG 3 节点/3 层/critical path 3，List 切换；Usage Startup 1ms、Run/Wait/Total Unknown；Timeline 53 事件/0 产品事件；无代码改动 |
| 第二百九十九批 | `f8625e2f6`（M11-C-5 文件下载） | Deliverables 每个 result 文件可下载，认证 /file/content，错误可见；app 全量 2126/278/3（10497 expect）；版本/原型/自动验收/AT-10 未做 |
| 第三百批 | `f8625e2f6`（M11-C-5 下载 GUI 走查） | 3 个下载按钮；缺失文件 0 字节无错误，真实 31 字节文件下载一致；新增 R-169；无代码改动 |
| 第三百零一批 | `1855a1b57`（M11-C-1/C-2 失败路径 GUI） | 阻塞计划 task_mxw9ndj6_85530a28：research failed、build blocked；DAG 3 节点/3 层/2 impact；Inspector failed 1/1/state/lastError/autoContinue；AT-09 仍有缺口；无代码 |
| 第三百零二批 | `2c2e3ed39`（M11-C-3 Agent 选择器） | Timeline 真实实例选择器切换 Agent；app 全量 2127/278/3（10503 expect）；无时间戳事件/SSE/AT-09 未做 |
| 第三百零三批 | `3b8be9ef3`（M11-C-5 R-169） | 下载前文件存在校验；缺失显示错误且无 0 字节；app 全量 2127/278/3（10503 expect）；版本/原型/自动验收/AT-10 未做 |
| 第三百零四批 | `fe2433476`（M11-C-5 预览） | HTML 严格沙箱 iframe + 图片内联预览；app 全量 2128/278/3（10524 expect）；版本/源码/ZIP/自动验收/AT-10 未做 |
| 第三百零五批 | `fe2433476`（M11-C-5 预览 GUI） | 真实 DSH 预览计划：2 个预览按钮，HTML srcdoc 与 PNG data URL 内容为真；无代码 |
| 第三百零六批 | `49414bf51`（M11-C-1 分层列） | Layers 横向列布局；app 全量 2128/278/3（10525 expect）；虚拟化/图形化连线/AT-09 未做 |
| 第三百零七批 | `ee96ea4c4`（M11-C-6 Reasoning） | 真实 trace attempt reasoningTokens 汇总；app 全量 2130/278/3（10529 expect）；Cost/家族/逐次历史/AT-11 未做 |
| 第三百零八批 | `f4aa763c0`（M11-C-1 Agent 泳道） | Lanes 按 workerAgent/spec.agent 分泳道；app 全量 2130/278/3（10542 expect）；虚拟化/图形化连线/AT-09 未做 |
| 第三百零九批 | `f4ea44e6f`（M11-C-5 ZIP） | 全部结果文件打包 ZIP 下载；app 全量 2131/278/3（10548 expect）；版本/源码/自动验收/AT-10 未做 |
| 第三百一十批 | `a45e557e8`（M11-B-5 Goal） | AgentInstanceFacts 读取 session summary 持久 Goal；opencode typecheck 0、agent-instance 14/0（66 expect）；C-6 全局 Goal 总览 UI 仍未做 |
| 第三百一十一批 | `a45e557e8`（M11-C-6 重启） | 后端重启前后 6 计划 ID/状态完全一致；GUI 任务中心计数不变（无代码）；跨项目/全局 Goal 总览未完 |
| 第三百一十二批 | `87d485aa5`（M11-C-6 Goal 总览） | 项目任务中心按需读取真实 Agent goals，按 objective/phase 聚合；app 全量 2132/278/3（10581 expect）；跨项目/全局/AT-11 未做 |
| 第三百一十三批 | `f9d00ae10`（M11-C-6 家族 Reasoning） | 家族 usage 汇总真实 reasoning；缺少任一成员显示 Unknown；app 全量 2132/278/3（10583 expect）；Cost/逐次历史/跨项目/AT-11 未做 |
| 第三百一十四批 | `e59a8b96f`（M11-C-1 选中保留） | DAG Inspect 记录 stepId，返回 DAG 标记选中步骤；app 全量 2133/278/3（10585 expect）；虚拟化/连线/AT-09 完整路径未做 |
| 第三百一十五批 | `60aabbcd2`（M11-C-1/C-2 AT-09） | blocked build 可 Inspect failed research Agent；Inspector 显示失败/tool calls，返回 DAG 保留 build 选中；app 全量 2134/278/3（10587 expect）；C-4 四视图/滚动保留未做 |
| 第三百一十六批 | `d18b0da32`（M11-C-5 UI 检查） | 静态 HTML UI 检查按设计/功能/交互分类展示通过与未通过；app 全量 2137/278/3（10664 expect）；设计系统/浏览器验收/版本/AT-10 未做 |
| 第三百一十七批 | `33ed3bf7b`（M11-C-3 SSE 触发） | 以既有 runtime SSE 触发 durable cursor 刷新 Timeline，轮询 fallback；app 全量 2138/278/3（10672 expect）；Last-Event-ID 回放/跨 Agent/四视图未做 |
| 第三百一十八批 | `3012d4fa5`（M11-C-1 有界渲染） | DAG 默认 100 节点 + Show more；app 全量 2139/278/3（10679 expect）；真虚拟化/图形化连线/性能未做 |
| 第三百一十九批 | `0670b925e`（M11-C-1 边窗口） | 隐藏有界窗口外节点的边；app 全量 2139/278/3（10681 expect）；真虚拟化/图形化连线/性能未做 |
| 第三百二十批 | `0670b925e`（M11-C-5 UI 检查 GUI） | 真实预览计划：8 项静态检查、3 分类，2 项未通过 6 项通过；无代码；设计系统/浏览器验收/版本/AT-10 未做 |
| 第三百二十一批 | `9a4db0da0`（M11-C-6 全局 Goal） | 双栈 `/experimental/runtime/goals` 读取 mapped session summary 持久 goal；任务中心 Goals 改为全局集合；app 全量 2139/278/3（10681 expect）；跨项目/全局 GUI/AT-11 未做 |
| 第三百二十二批 | `d3428ded1`（M11-B-5 Goal 形状） | summary.projections.values.goal 读取修复；opencode agent-instance 15/0（67 expect）；真实 Goal 全局 GUI 显示 blocked/1 instances；跨项目切换/AT-11 未做 |
| 第三百二十三批 | `3b0a1864d`（M11-C-5 文件版本） | 签收时保存结果文件 SHA-256 前缀并显示；app 全量 2140/278/3（10689 expect）；当前版本比较/隔离/源码/AT-10 未做 |
| 第三百二十四批 | `b265cb40a`（M11-C-5 版本变化） | 已签收文件显示当前版本，变化标 Changed；app 全量 2141/278/3（10713 expect）；证据隔离/源码/AT-10 未做 |
| 第三百二十五批 | `b265cb40a`（M11-C-5 版本 GUI） | 真实预览计划签收版本 + 修改文件后 Changed 标记；无代码；证据隔离/源码/合并/AT-10 未做 |
| 第三百二十六批 | `e04b45a6b`（M11-C-5 历史验收） | 反复签收保留 verificationHistory（approver/detail/files）并在 Deliverables 显示；opencode task-plan 35/0；app 全量 2141/278/3（10719 expect）；拒绝处置/源码/合并/AT-10 未做 |
| 第三百二十七批 | `e04b45a6b`（M11-C-6 跨工作区 Goal） | 两个 workspace 的 Goal 聚合进入 Global Goal overview（2 instances）；无代码；项目切换/AT-11 完整路径未做 |
| 第三百二十八批 | `4dbc4796a`（M11-C-3 Last-Event-ID） | 双栈 SSE id + Last-Event-ID 回放，客户端重连携带；app 全量 2141/278/3（10719 expect）；原始 SSE/跨 Agent/四视图未做 |
| 第三百三十批 | `0f12270d5`（M11-C-2 尝试历史） | 计划 complete/fail 写 attemptHistory，Inspector 显示；opencode task-plan 35/0；app 全量 2141/278/3（10725 expect）；逐次 evidence/四视图/GUI 未做 |
| 第三百三十一批 | `9165e7472`（M11-C-2 尝试证据） | 已结算尝试附带 fence 的 evidence id/kind/command/exitCode，Inspector 显示；opencode task-plan 35/0；app 全量 2141/278/3（10730 expect）；逐次 checkpoint/四视图/GUI 未做 |
| 第三百三十二批 | `b26ffc6ad`（M11-C-2 尝试 checkpoint） | checkpoint 记录 fence，attemptHistory 关联该次 checkpoint，Inspector 显示数量；opencode task-plan 35/0；app 全量 2141/278/3（10731 expect）；四视图/GUI 未做 |
| 第三百三十三批 | `37d4e71b7`（M11-C-5 历史文件变化） | 历史验收文件显示当前版本，变化标 Changed；app 全量 2141/278/3（10733 expect）；拒绝处置/源码/合并/AT-10 未做 |
| 第三百三十四批 | `68724a086`（M11-C-5 重新签收） | 已有 verdict 的步骤显示 Re-sign；GUI 重签后当前版本更新、历史版本标 Changed；app 全量 2141/278/3（10738 expect）；拒绝处置/源码/合并/AT-10 未做 |
| 第三百三十五批 | `b26ffc6ad`（M11-C-2 尝试历史 GUI） | 真实新预览计划 Inspector 显示 `#1 · Succeeded` 尝试历史；无代码；四视图未做 |
| 第三百三十六批 | `542987eb2`（M11-C-3 跨 Agent 合并） | Timeline All agents 合并家族 trace、排序并标源 Agent；app 全量 2143/278/3（10750 expect）；原始 SSE/四视图/合并 GUI 未做 |
| 第三百三十七批 | `7ab613336`（M11-C-3 合并筛选） | 合并模式按源 Agent 过滤，与 step/type 叠加；app 全量 2143/278/3（10755 expect）；原始 SSE/四视图/合并 GUI 未做 |
| 第三百三十八批 | `3ce48a169`（M11-C-4 滚动保留） | workbench 按 tab 记忆并恢复滚动，选中项保留；app 全量 2144/278/3（10757 expect）；完整四视图仍 BLOCKED 于受保护 make/index |
| 第三百三十九批 | `7d716e577`（M11-C-3 计划事件扩展） | PlanStatus/Verification/evidence 带时间戳，Timeline 显示创建/尝试/证据/验收事件；app 全量 2145/278/3（10774 expect）；Goal/Agent/暂停等事件与四视图未做 |
| 第三百四十批 | `e4ab74ab5`（M11-C-3 生命周期事件） | plan 记录 paused/resumed/cancelled 并进入 Timeline；opencode task-plan 35/0；app 全量 2145/278/3（10786 expect）；Goal/Agent/委派/接收与四视图未做 |
| 第三百四十一批 | `9e300f3ad`（M11-C-5 交付归属） | 交付步骤显示 Agent 与尝试序号；app 全量 2145/278/3（10796 expect）；源码包/拒绝处置/合并/AT-10 未做 |
| 第三百四十二批 | `3ecc929fc`（M11-C-6 待处置聚合） | Project Task Center 汇总 awaiting_disposition 步骤数；app 全量 2145/278/3（10800 expect）；submit-receipt 聚合/完整 AT-11 未做 |
| 第三百四十三批 | `8dee7e46f`（M11-C-6 needs-operator 聚合） | Task Center 显示跨会话 needs-operator 回执数（动作仍在 dock）；app 全量 2146/278/3（10805 expect）；统一处置中心/完整 AT-11 未做 |
| 第三百四十四批 | `01768612e`（M11-C-6 回执动作） | Task Center 中重试（同幂等键）/放弃 needs-operator 回执；app 全量 2146/278/3（10816 expect）；计划侧副作用处置未集中、完整 AT-11 未做 |
| 第三百四十五批 | `01768612e`（M11-E-4 清单） | 更新 M11-E-4 未执行/BLOCKED 清单到当前 C-1…C-7 状态；无代码 |
| 第三百四十六批 | `41849e462`（M11-C-5 静态 UI 检查扩展） | 新增 lang/title/重复 id/button type/reduced-motion 检查；app 全量 2146/278/3（10816 expect）；浏览器渲染/设计系统自动验收未做 |
| 第三百四十七批 | `b52a08471`（M11-C-3 合并模式 SSE） | 合并模式订阅家族 SSE 触发快照 refetch，轮询保留 fallback；app 全量 2146/278/3（10817 expect）；原始 SSE/四视图/合并 GUI 未做 |
| 第三百四十九批 | `4f26f8d33`（M11-C-5 逐输入标签） | 修正静态检查中一个 label 覆盖全部 inputs 的误判；新增 mixed label 测试；app 全量 2148/278/3（10827 expect）；浏览器渲染/AT-10 未做 |
| 第三百五十批 | `16d1e5a65`（M11-C-5 沙箱渲染检查） | sandboxed srcdoc iframe 渲染 DOM，检查正文/h1/控件名称/横向溢出并与静态检查合并；app 全量 2149/278/3（10866 expect）；设计系统专项/AT-10 未做 |
| 第三百五十一批 | `16d1e5a65`（M11-C-5 UI 检查 GUI） | 真实预览原型 Check UI 的 17 项静态+渲染检查全部通过；无代码；设计系统专项/AT-10 未做 |
| 第三百五十二批 | `16d1e5a65`（M11-C-6 项目作用域 GUI） | 切到 workspace-b 后 Task Center 只显示其 1 个计划；无代码；项目选择器 UI 点击/完整 AT-11 未做 |
| 第三百五十三批 | `5e8d57dfe`（M11-C-6 Cost） | 按 model catalog 价格计算 selected/Goal/Agent Cost，缺价 Unknown；app 全量 2150/278/3（10871 expect）；provider 实际账单/完整 AT-11 未验证 |
| 第三百五十四批 | `e3ebc70d7`（M11-C-5 交付类型） | 结果文件标为 prototype/image/ZIP-source/source/file；app 全量 2150/278/3（10893 expect）；源码包语义/拒绝处置/合并/AT-10 未做 |
| 第三百五十五批 | `ac41b595a`（M11-C-5 ZIP manifest） | Download all ZIP 加入 manifest.json（plan/step/agent/attempt/文件类型/签收版本）；app 全量 2150/278/3（10893 expect）；真实源码包/拒绝处置/合并/AT-10 未做 |
| 第三百五十六批 | `8ce3d1a10`（M11-C-1 图形 DAG） | 新 Graph 视图按层绝对定位并用 SVG 画 dependsOn 边，仍有界；app 全量 2151/278/3（10902 expect）；真正虚拟化/增量/性能未做 |
| 第三百五十七批 | `b1e1c1f4b`（M11-C-5 源码包下载） | Download source 只打包非 zip 源码/原型/图片并过滤 manifest；app 全量 2152/278/3（10908 expect）；拒绝处置/AT-10 未做 |
| 第三百五十八批 | `42ba01b4d`（M11-C-5 签收时间） | 当前/历史验收显示真实时间戳，manifest 带 at；app 全量 2152/278/3（10914 expect）；拒绝处置/AT-10 未做 |
| 第三百五十九批 | `6e6e21f92`（M11-C-3 trace OpenAPI） | Hono trace 补 fromSeq/limit query validator；server in-tree 317/1/5（UI fallback 503 基线）、runtime 581/242/0（in-tree）、desktop 338/0；未重打包 |
| 第三百六十批 | `6e6e21f92`（M11-0-14 server DSH 复验） | server DSH 0.3 全量 317/1/5（剩余 UI fallback 503）；无 DSH 专属失败；未重打包 |
| 第三百六十一批 | `42ba01b4d`（M11-C-5 完成判定） | C-5 G-1…G-4 全部落地，AT-10 达成；无代码；C-4 仍 BLOCKED，其他阶段未宣完成 |
| 第三百六十二批 | `fedf25efa`（M11-C-3 trace 标签） | Goal/Agent/Subagent 真实 trace 类型加可读标签；timeline 8/0；app 全量 2153/278/3（10936 expect）；原始 SSE/四视图未做 |
| 第三百六十三批 | `6f23ee113`（M11-C-6 完成判定） | H-1/H-2/AT-11 完成判定；真实 token/Reasoning/Cost/耗时 GUI 与项目选择器点击；app 全量 2153/278/3（10937 expect） |
| 第三百六十四批 | `fedf25efa`（M11-C-2 完成判定） | Inspector 真实 trace/结构化 attempt/checkpoint/evidence 与 AT-09 达成；无代码；C-4 仍 BLOCKED |
| 第三百六十五批 | `fd093aebd`（M11-C-3 完成判定） | Agent 启动/完成真实事件 + 协作事件时间线；timeline 9/0；app 全量 2154/278/3（10949 expect）；C-3 标记 DONE；C-4 仍 BLOCKED |
| 第三百六十六批 | `3a9bac7af`（M11-C-1 列表虚拟化） | 列表 20 行滚动窗口；1000 步测试只渲染 20 节点；app 全量 2155/278/3（10953 expect）；层/图虚拟化与增量更新未做 |
| 第三百六十七批 | `2bc7e6021`（M11-C-1 增量测试） | 追加步骤后窗口/选中保持；DAG 8/0；app 全量 2156/278/3（10958 expect）；层/图虚拟化未做 |
| 第三百六十八批 | `2bc7e6021`（M11-0-14 runtime DSH 复验） | runtime DSH 0.3 全量 749/9/0（758 tests/102 files）；未重打包/最终 GUI 未做 |
| 第三百六十九批 | `d687d8924`（M11-C-7 长 trace 测试） | 2000 事件合成长 trace 全量渲染/筛选通过；timeline 10/0；app 全量 2157/278/3（10960 expect）；真实长会话/C-4 仍未做 |
| 第三百七十批 | `857cc8636`（M11-C-1 大计划虚拟化） | >500 步自动 20 行虚拟列表；DAG 9/0；app 全量 2158/278/3（10967 expect）；C-1 因受保护 Dock/Card 联动标记 BLOCKED |
| 第三百四十八批 | `10ef870c1`（M11-C-6 计划处置集中） | Task Center 直接对 awaiting_disposition 步骤 completed/terminated/retry，与 needs-operator 回执同处；app 全量 2147/278/3（10825 expect）；Cost/历史/AT-11 未做 |

## 提交说明索引（M11 实现类提交）

<!-- m11-commit-index:start -->
- `c26e95c27` — M11-0-1、M11-0-2、M11-0-10、M11-B-2
- `77f2e4781` — M11-0-3、M11-0-4
- `afc1590d6` — M11-0-6
- `c1c651b94` — M11-0-5
- `b53ab8a19` — M11-0-7（第一部分）
- `8b9bee76a` — M11-0-7（定时任务组件）
- `c5728fefc` — M11-0-9
- `90fdb918b` — M11-0-8
- `439285102` — M11-0-11
- `0c8eb6f4e` — M11-0-12
- `c53730e91` — M11-0-13（部分）
- `f7a2ca639` — M11-0-15
- `999899849` — M11-0-10 测试版本断言
- `0c0ad907e` — Hono projection/log-export OpenAPI 参数对齐
- `251a79e95` — M11-B-3 C-4 S2 写桥（WIP）
- `812ad34dd` — M11-B-3 goals 写桥
- `e2cd1ab2d` — M11-0-13 make 空态 gate
- `3e0b3cad0` — M11-0-13 忙时模型切换待生效提示（queued-route 路由 + 双会话面 composer）
- `cae401692` — M11-B-3 C-4 S2 写前启用 Team + CAS 冲突回读
- `ccc9e5c9c` — M11-0-7 insight 页 toast / 崩溃兜底 i18n
- `822dcb66e` — M11-0-15 settings-controller 运行期激活探针
- `0f1dfab83` — M11-B-5 M10-E Agent Instance 读取模型（E-1/E-2 首片）
- `b11e24c65` — M11-B-5 真实 DSH 父子实例 / 重启恢复测试
- `c1e4405f7` — M11-B-5 实例状态证据（事件桥活动跟踪）
- `3cab268e1` — M10-E-3 Agent 拓扑改造
- `fef68f6dd` — M11-0-7 本地文件操作/落盘失败提示 i18n
- `279e254f9` — M11-0-7 result-viewer action-bar i18n
- `eb95522fd` — M11-0-7 result-viewer 组件剩余文案 i18n
- `ecfe0ab5c` — M11-0-7 file-manager 组件 i18n
- `17eaf5d2f` — M11-0-7 上传校验错误文案 i18n
- `0cdfd8382` — M11-B-5 E-1 finishedAt 证据
- `64a1a317d` — M11-B-5 AT-07 原生嵌套委派与三层实例树
- `a3d9333fa` — M11-0-7 make 项目文件面板 i18n
- `153974861` — M11-B-5 E-3 拓扑接入真实 Agent Instance 数据
- `1ee462a36` — M11-B-5 TeamProjection.failure 透出到 Agent Instance/拓扑
- `65501bfb8` — M11-B-6 工具面快照与原生 multi-agent 工具可见性断言
- `5ff53f82c` — M11-0-5 R-165② DSH 会话持久化 workspaceID
- `4702a212d` — M11-0-5 R-165③ 未物化 DSH 会话生命周期
- `3994b59af` — M11-0-5 R-165④⑤ 全局会话列表与复合游标分页
- `7afd53e83` — M11-0-7 make 会话回合（insight-turn）i18n
- `2b493673e` — M11-0-7 主壳/侧栏/onboarding i18n
- `8ac535f37` — M11-0-7 studio 侧栏/列表 i18n
- `3d8e9df63` — M11-B-3 C-4 S2 Phase 0：任务板映射与开关
- `0c93c98b3` — M11-B-3 C-4 S2 Phase 1：board plan 写适配
- `962f2bc02` — M11-B-3 C-4 S2 board plan 真实 DSH 集成
- `e538dcd59` — M11-B-3 C-4 S2 fail 依赖回退与真实 DSH 验证
- `fc2ce898b` — M11-B-3 C-4 S2 board plan cancel 与单写守卫扩展
- `32fed472c` — M11-B-3 C-4 S2 board plan pause/resume 适配
- `b750172d8` — M11-B-3 C-4 S2 board plan dispose 适配
- `cf3a0d90f` — M11-B-3 C-4 S2 task-bridge 路由到 board plan
- `f7e798d32` — M11-B-3 C-4 S2 host recovery 跳过 board plan
- `e3c743585` — M11-B-3 C-4 S2 board-aware host recovery
- `b65f65910` — M11-B-3 C-4 S2 board read merge（status/ready）
- `ea2b60991` — M11-B-3 C-4 S2 产品 API detail/list read merge
- `f34ae459a` — M11-B-3 C-4 S2 board SSE 轮询（按 source）
- `cabe32575` — M11-B-3 C-4 S2 jobs read/kill bridge（ctx.jobs）
- `3b8be9ef3` — M11-C-5 R-169 下载前文件存在校验
- `a45e557e8` — M11-B-5 session summary 持久 Goal 读取
- `0670b925e` — M11-C-1 DAG 边窗口过滤
- `d3428ded1` — M11-B-5 Reading goal from session-list projections
<!-- m11-commit-index:end -->

## M11-0（合入前收口，G1 前置）

| 条目 | 状态 | 执行记录 | 备注 |
| --- | --- | --- | --- |
| M11-0-1 安全裁决包 | **DONE** | `m11/M11-0-1_security-decisions.md`、`m10/DECISIONS_PENDING.md` | 7 条均按任务书 §10 建议口径记录（未逐条答复，按纪律执行） |
| M11-0-2 R-166 修复 | **DONE** | `m11/M11-0-2_R166.md` | 8 个处理器改 `assertWorkspaceRoot`（只校验不落表）；`download-resource-to-temp` 走 `assertRemoteHttpUrl`（含回环/内网拒绝）；desktop harness 39 pass |
| M11-0-3 R-164 `local:` 收敛 | 实现完成（GUI 待验） | `m11/M11-0-3_R164.md` | 共享 `file-access-roots`；harness L1–L7 通过；GUI 预览回归待 M11-0-14 |
| M11-0-4 R-163 残留 + R-159 残留 | 实现完成（OWN_AI 待 GUI F） | `m11/M11-0-4_R163-residuals.md` | list-directory/export-zip/html-to-pdf/run-pixso-build 已修；7 处 iframe 严格沙箱；D-SEC-4-2 仍按决定延后 |
| M11-0-5 R-165 | 定向验证 6/6（①②③④⑤ 已修；⑥ 需 provider/model 配置） | `m11/M11-0-5_R165.md` | ① studio_mode/幂等键已修；② workspaceID 持久化已修；③ 未物化 DSH 会话 rename/fork/archive 已修；④⑤ 全局列表合并保留 `limit + 1`，复合游标分页已修；⑥ prompt streaming 在真实 DSH 0.3 + fake LLM provider 下 1 pass（需 `OPENCODE_RUNTIME_PROVIDER/MODEL`）；全量 server 待有效 provider fixture 重跑；D-R165-1 **用户指示不做** |
| M11-0-6 D12① 终端面板 | 实现完成；AT-25 GUI 通过（clean G2 app + DSH 0.3 / headless CDP）；打包后 Electron 复验待 M11-0-14 | `m11/M11-0-6_D12-terminal.md` | TerminalProvider + TerminalPanel + 可见入口 + 命令；terminal-wiring 5 pass；第二百四十一批发现终端空白；第二百四十三批定位 CORS 预检拒绝 `x-opencode-ticket`，两套 CORS 栈补头后终端可用：命令输出、新建/关闭、拖拽排序、尺寸拖拽、WebSocket 断线重连均通过；第二百四十五批 `/insight` 按钮与 shell 命令通过；Ctrl+Backquote 在 headless 未打开，桌面菜单/真实快捷键待复验；打包后复验待 M11-0-14 |
| M11-0-7 AT-23 英文/i18n | 部分（任务书点名面 + insight 页级 toast + 本地文件/落盘提示 + result-viewer/file-manager/上传校验 + make 项目文件面板 + make 会话回合 + 主壳/侧栏/onboarding + studio 侧栏/列表 + 第二百四十二批 make 标签/voice + 第二百四十五批 Insight 工具标题/占位/文件管理页签 + 第二百四十六批 UI 展开/收起 + 第二百四十七批 UI reasoning 标题已完成） | `m11/M11-0-7_AT23.md` | formatElapsed/文件任务/上下文用量/C-1/会话菜单/事件流/发送失败 toast/定时任务组件/insight 页级 toast+崩溃兜底/local-file-ops/materialize-notify/FileFallback/action-bar/result-viewer index/file-manager/上传校验文案/make design-files/make insight-turn/主壳/侧栏/onboarding/studio 侧栏/列表已 i18n（第一百八十五/一百八十六批新增 51+12 key）；**GUI 复走查确认主壳/侧栏/onboarding 英文（`/tmp/octo-gui-en-after.png`）**；第二百四十二批 make 文件管理页签/voice/insight/studio 标签 i18n（code `20e49ac19`；at23 9/0、voice 14/0、app 2102/278/3、typecheck 0），GUI `/make` 显示 `File manager` 与 `Dictation`；第二百四十五批 Insight 工具标题/占位/页签 i18n（code `0d30049f3`；at23 9/0、app 2102/278/3、typecheck 0），GUI 显示 `File manager` 与 `Describe your needs...`；第二百四十六批 UI 消息/代码展开收起 i18n（code `4cb77353a`；UI 37/0、markdown 13/0、at23 9/0、app full 2102/278/3、UI/app typecheck 0），GUI 显示 `Expand message`；第二百四十七批 UI reasoning 标题 i18n（code `48d556617`；UI 37/0、at23 9/0、app full 2102/278/3、UI/app typecheck 0），GUI 未出现 reasoning part；D-I18N-1 记录回落策略；**make 页 index.tsx 的副标题/占位仍中文（外部在飞）；AT-26 仍未达成；GUI 全路径待续** |
| M11-0-8 `/insight` 覆盖与 C-1 入口 | 实现完成；C-1 四入口 GUI 已走查 | `m11/M11-0-8_insight-coverage.md` | insight 挂 Dock+收据；make 加 C-1 入口；空态区分 unavailable/no changes + DSH 无工具说明；Session.Event.Diff 未接入已记录；GUI：`/make` 与 `/insight` 会话信息弹窗、三个页签、Markdown/ZIP 导出实际可用；Usage/Outline 因 DSH 不提供 projection 显示真实空态 |
| M11-0-9 D-AT08-1① plans 上界 | DONE | `m11/M11-0-9_D-AT08-1.md` | 上界改为作用于已加载窗口；两条 test.failing 转正；R-151 关闭；11 pass + 9 pass |
| M11-0-10 session-resolve header 形状 | **DONE** | `m11/M11-0-10_session-resolve.md` | 真实 DSH 集成断言通过（0.3） |
| M11-0-11 C-6 exposed / C-2 | 实现完成 | `m11/M11-0-11_C6-C2.md` | 宿主注入 OCTO_RUNTIME_EXPOSED（5 项开放集）+ 双栈 `/experimental/runtime/capabilities` 路由；真实 DSH 2 个测试 pass；C-2 shell/summarize/share 与 R-144 已记录 |
| M11-0-12 M10-D 收尾 | 部分完成（D-6/D-9 已实施） | `m11/M11-0-12_M10-D-closeout.md` | worker 立即写 session_id + 事件、hook 去前缀、sidebar/列表错误 UI；loadMore 防重、long-task/perf/reconciler dispose；D-10 保留 listProjections；D-5/D-2/D-4 未执行记录 |
| M11-0-13 M10-A-1 / M10-0-5 收尾 | 部分（推理档位映射 + 决策记录 + make 空态 gate + 忙时切换提示） | `m11/M11-0-13_M10-A-1-M10-0-5.md` | 推理档位错误码专用 toast；D05 纯前端/刷新即丢；R-122/R-123 记录；make 空态 gate 已接（第一百六十批）；忙时切换「待生效」提示已接（第一百六十一批，双栈 queued-route + 双 composer）；**排队仍仅内存** |
| M11-0-14 重跑与重打包 | WIP（最新 HEAD 全量已重跑；现有 0.3 包验证 + CDP GUI 部分走查/复走查；重打包/GUI 全路径/最终 SHA 待补） | `m11/M11-0-14_rerun.md` | code HEAD `dd6fcc542`（当前完整全量；server DSH 1 条 JSON parity 隔离 flake）；runtime 0.3/0.2.2 各 **742/9/0**（751 tests/101 files，第二百五十八批）；server DSH **311/1/11**（含 1 条 JSON parity 隔离 flake；隔离复跑 2/0）、in-tree **317/1/5**；app **2102/278/3**（主工作树含并发 app 改动；同 278 fail/3 errors）、desktop **338/0**；typecheck（opencode/app/ui/desktop）exit 0；现有 `Octo Agent Dev.app`（0.3.0-rc.2 / Node 24.22.3）`verify-packaged-runtime` **ok**；CDP GUI 部分走查完成，主壳/侧栏/onboarding 英文（`/tmp/octo-gui-en-after.png`）；`make/index.tsx` 的副标题/占位仍中文（外部在飞）；**studio 侧栏/列表已补 i18n（第一百八十六批）**；C-1 四入口 GUI 已走查（第二百四十批；Usage/Outline 真实空态）；D12 terminal AT-25 GUI 已通过（第二百四十三批；clean G2+DSH/headless）；D-SEC-2 server Basic auth 401/200 已验证（第二百四十九批；Desktop per-launch/D-SEC-1① 待打包后复验）；AT-13 模型切换 UI 已验证（第二百五十批；选择 `AT07 Model 2`）；第二百五十一批下一轮实际使用尝试出现 `Submission unconfirmed`，未证实（夹具/agent bridge 限制；soak 未执行）；**当前 HEAD 重打包/GUI 全路径/最终 SHA 重签待补** |
| M11-0-15 M10-B 遗留 | **DONE**（打包源固化 + settings-controller 证实激活） | `m11/M11-0-15_M10-B-leftovers.md` | OCTO_DSH_SOURCE 必填、EXPECTED_DSH=0.3.0-rc.2、Node ^24.22.3 \|\| >=26.13.1、supportsDshNode；`/session/composition` 探针显示 0.3 运行期 `settingsController=true`（旧 false 为启动早期假阴性），0.2.2 不挂载 |
| M11-0-16 账本收口 | WIP（重签已完成，最终复验待 M11-0-14） | 本文件 | 139 批补登；M11 台账/审计脚本（exit 0）；未跟踪 docs 入库、`.icons-cache.json` 忽略；DOD 第 8 行/#9/#10/R-115/R-153 更新；**RELEASE_CHECKLIST §15、FINAL_ACCEPTANCE、AT 主表/0.3 注、TEST_REPORT 指针、README 顶部均已刷新**；最终 SHA 全量复验待 M11-0-14 |

## M11-A（dev 集成）

| 条目 | 状态 | 备注 |
| --- | --- | --- |
| M11-A-1 重跑试合并 | DONE（仅试合并；2026-12-20 刷新） | `m11/M11-A-1_trial-merge.md`：HEAD `199aecf3d` vs dev `876429e37` → 37 文件 / 134 块；`src/runtime` 0 冲突；上一次 36/133，旧报告 30/100；第二百零三批只读快照（HEAD `e3fbb7f76`）为 39 冲突文件（块数未重算） |
| M11-A-2 集成决策包 | DONE（决策记录；实现待 A-3/A-4） | `m10/DECISIONS_PENDING.md` M11-A-2 节：D-TM-1…4 / D-I4-2…4 / D-I5-1/2 口径冻结 |
| M11-A-3 冲突解决与保护清单 | WIP（39/39 冲突已解决；本地 trial merge `0f9721858` + 修复 `e39a48aeb`/`844458da4`/`ae354b187`；定向/全量测试完成；A-4/A-5 DONE；A-6 WIP；A-7 未授权） | `m11/M11-A-3_conflicts.md` | 保护清单逐项定位到当前分支实现与测试；保护测试 app 159/0、desktop 46/0；工作树 `/tmp/octo-m11-a3` / 本地分支 `exp/m11-a3-trial`；39/39 冲突解决；`bun.lock` 重装、SDK 重生成；五包 typecheck exit 0（desktop 由 `ae354b187` 修复）；定向测试 schedule app 5/0、opencode worker/httpapi-bridge 39/0、SSE 30/0、perf-log 38/0；A-6 仍 WIP |
| M11-A-4 dev 独有功能与依赖 | **DONE**（依赖/功能/测试/DSH 路径/隐私默认处置已记录；A-6 实机另列） | `m11/M11-A-4_dev-features.md` | trial merge 引入 perf/event-replay/memory/model-status/fork/Studio 等；model-status 套件 190/0；dev 功能测试 187/0；mention/persist 70/0；renderer-media 13/0；递归索引由 server in-tree 345/1/5 覆盖；DSH 路径发出 `model.status.snapshot`；D-R165-1 不做；D-A4-1 个人助手默认关、get-mac-address 仅在启用时可达、perf 默认关；A-6 仍 WIP |
| M11-A-5 编译/测试/回归 | **DONE**（已知/豁免失败逐条说明；无新增未豁免失败） | `m11/M11-A-5_regression.md` | trial `ae354b187`：opencode/app/sdk/core/desktop typecheck **全 exit 0**；app 全量 2459/365/3 vs dev 2187/360/3（+5 为 main 既有失败，无合并新增）；server in-tree 345/1/5（无新增）；server DSH 337/1/13（5 UI fallback + 4 M10-C-3 main 既有 + Studio/D-R165-1 用户豁免）；desktop 350/1（与 dev 同一 `refreshSidecarSkills` 失败）；dev 功能测试 187/0；model-status 190/0；runtime 0.3 **732/9/0**、0.2.2 **732/9/0**；回归 child-session-restore/message-order/preview-sandbox **37/0**；A-4/A-6 另行 WIP |
| M11-A-6 UI_PARITY 实机回填 | WIP（部分执行；fork/接续自 UI 已通过；资产预览、Desktop 专项未执行） | `m11/M11-A-6_ui-walkthrough.md` | CDP 9222 + headless Chrome + trial app/backend（in-tree、隔离 XDG、mock provider）；模型状态圆点/Tooltip/刷新/SSE 通过；Memory 入口/弹窗/新增/搜索通过；Design 会话/分享部分通过；Design fork/接续自通过（make 页「在新对话中继续」调用 `session.fork`，新会话「分支·mock」+ 接续自引用）；本地斜杠 `/preview` 打开；通用命令面板 `session.fork`/DialogFork 在 trial app 无调用点；资产入口、定时任务手动创建、Insight、Studio 画布、个人助手默认关闭通过；未发现 P0；R-153 更新为部分缓解 |
| M11-A-7 正式集成（需授权） | 不执行（用户指示） | 不合入 dev；正式集成不再做 |

## M11-B（去重与 Agent Instance，G2）

| 条目 | 状态 | 执行记录 | 备注 |
| --- | --- | --- | --- |
| M11-B-1 裁决 D-C4-1…4 | DONE（按建议执行记录） | `m10/DECISIONS_PENDING.md` M11-B-1 节 | 全部落 overlay / octo_plan_* 薄包装 / 一个 Team / apply_patch 不恢复；S2 按此实施 |
| M11-B-2 C-4 S1 只读桥接 | **DONE** | `m11/M11-B-2_c4-s1.md` | 在飞实现已复核、补测试、提交；真实 DSH 0.3 通过 |
| M11-B-3 C-4 S2 写适配 | DONE（按 D-C4-7 口径；字面 no-step-row/物理 overlay 表拆分后置） | `m11/M11-B-3_write-bridge.md` | 控制面 task create/update/setEnabled + goal 写桥；冷会话 409 + CAS/Goal 错误码；写前自动 `setEnabled(root, true)`，CAS 失配回读 `current` 任务；`TeamProjection.failure` 透出到实例/拓扑；Phase 0 映射/开关；Phase 1 `plan-board.ts` create/claim/complete/fail + `octo_plan_*` 按 source 路由 + board plan 直接写单写守卫 + `boardSyncState/boardFailure`；Phase 2 `cancelBoardPlan`、`interruptBoardPlan`/`resumeBoardPlan`、`disposeBoardStep` + 产品 cancel/continue/pause/dispose 路由 + task-bridge create/claim/complete/fail 路由；Phase 3 `recoverInterruptedBoardPlans` + service sweep/onExit/start；`statusBoardPlan`/`readyBoardPlan` 只读合并；产品 API detail/list 走 read merge；board SSE 2s 轮询并发布 updated；`ctx.jobs` read/kill（第二百零二批）+ start/complete（第二百二十二批）+ get/wait（第二百二十三批）+ dispatch.job_id（第二百三十批）；plan-board 20 pass、真实 DSH 0.3/0.2.2 各 **5 pass**、映射 6 pass、legacy 76 pass、S1+S2 42 pass；第二百五十二批 TaskRegistry 状态写单写守卫（withBoardWrite 例外，plan-board+task-plan 55/0、runtime 全量 574/240/0、真实 DSH M11-B-3 5/5、typecheck 0）；**board 默认 write（DSH；in-tree off；OCTO_RUNTIME_TASK_BOARD=off 可回退；B06 legacy pin off，M2 6c board-aware）；混合 dispatch job 默认开启；S2 按 D-C4-7 收口（guarded overlay/cache；字面 no-step-row/物理 overlay 表拆分后置）；S3 按 D-C4-7 收口（见 M11-B-4）** |
| M11-B-4 C-4 S3 清理 | DONE（按 D-C4-7 口径） | `m11/M11-B-4_s3-cleanup.md` | code HEAD `62adaee40` / `dd6fcc542`；全仓 src/test 无 `pendingPlans` 调用方；导出扫描无其他死编排；bridge 包装/toContentBlocks 为保留 API；保留表 overlay/read-model；opencode typecheck exit 0；`task-plan.test.ts` 35/0；**按 D-C4-7 无需表迁移；字面 no-step-row 后置；M10-C-4_plan 已记录** |
| M11-B-5 M10-E Agent Instance | DONE（G2 已签署，第二百六十一批；plan Dock 残余 BLOCKED，starting 真实瞬态未观察） | `m11/M11-B-5_agent-instance.md` | 稳定 `dsh:<节点>` 实例、家族/父边、投影/实例富化、双栈 `agent-instances` 路由；事件证据状态映射与 finishedAt；真实 DSH 父子/三层/catalog/stopRuntime 重启；E-3 不再按 agent 名兜底、无步骤 owner/子实例可见、真实实例层级与状态、waiting/blocked/lost 非空闲；E-5 原生服务/路由（`ctx.jobs` list/read/kill）、agentTeams 启用与 `subagent.maxDepth=2` 已验；TeamProjection.failure 透出；标题栏入口视图组件测试 2/0；真实 DSH GUI 走查通过（mock provider，标题栏 `Agents 4`、四节点无 plan 实例树）；修复 SyncProvider 崩溃、入口不刷新、`id`/`instanceID` 契约；第二百四十八批 GUI 重启后 `Agents 4` 与四节点层级保持（冷状态 Unknown）；**E-1 starting/lost/recovering 映射已落地；G2 已签署（261批）；plan Dock hasDelegation 残余 BLOCKED（受保护文件）；starting 真实 DSH 瞬态未单独观察** |
| M11-B-6 C-4 S4 / G2 验证 | DONE（**G2 ACHIEVED**，第二百六十一批签署；工具面 + S2/S3 D-C4-7 收口 + 当前代码 `dd6fcc542` 完整全量；残余 plan Dock BLOCKED、R-167 open；M11-C 尚未开始） | `m11/M11-B-6_tool-surface.md`、`m11/STAGE_REPORT_G2.md` | 0.3 52 / 0.2.2 53 个工具；`team_task_*`/`goal_*`/`job_*`/`todo_write`/`subagent*` 模型可见；9 个 `octo_plan_*` 仍暴露；全量 runtime 0.3/0.2.2 各 **742/9/0**（751 tests/101 files，第二百五十八批）；server DSH 311/1/11（R-167 隔离 flake；隔离复跑 2/0）、in-tree 317/1/5、app 2102/278/3（主工作树；同 278 fail/3 errors）、desktop 338/0、typecheck（opencode/app/ui/desktop）exit 0；双写守卫/CAS/冷会话完成；jobs list/get/read/kill/start/complete/wait 完成；混合 dispatch job 路径默认开启（OCTO_DISPATCH_JOBS=0 可关）；**S2/S3 按 D-C4-7 收口；G2 已签署（261批）；残余 plan Dock BLOCKED（受保护文件）、R-167 open；M11-C 尚未开始** |

## M11-C（工作台，G2 后）

| 条目 | 状态 | 备注 |
| --- | --- | --- |
| M11-C-1 M10-F-1 Agent Tree/DAG | WIP（计划依赖图首片 + GUI 走查） | 计划步骤依赖节点/边、blocked/lost/lastError、dependents 与 Agent 跳转（第二百七十批）；DAG Inspect 联动 Inspector（第二百七十九批）；真实 DSH GUI 显示 research→build→review（第二百七十五批，修复 plan directory 缺口）；虚拟化、泳道、关键路径、失败影响可视化、AT-09 未做；见 `m11/M11-C-1_dag.md` |
| M11-C-2 M10-F-2 Inspector | WIP（后端 trace + 结构化 + Inspector UI + 计划步骤证据 + DSH 每次 attempt） | G2 已达成；cursor-paged trace（第二百六十二批）、Turn/Step/Tool Call 结构化（第二百六十三批）、titlebar Inspector UI 首片（第二百六十四批）、目标/任务/步骤/等待原因（第二百六十五批）、计划步骤 attempts/checkpoints/evidence（第二百六十六批）、DSH assistant attempt（第二百六十七批）、DAG Inspect 联动（第二百七十九批）、Inspector 模型请求/切换（第二百八十批）、计划/步骤恢复与状态证据（第二百九十批）已落地；产品计划逐次 attempt 历史、完整四视图与 AT-09 未做；见 `m11/M11-C-2_inspector.md` |
| M11-C-3 M10-F-3 协作时间线 | WIP（DSH 事件时间线 + type/step 筛选 + cursor） | 真实 DSH 事件时间线 + Inspector/Timeline 双 tab（第二百六十八批）+ type/step 筛选与 cursor 加载更多（第二百六十九批）；时间戳产品事件首片（第二百九十一批）；cursor 轮询首片（第二百九十二批）；显式 Agent 选择器（第三百零二批）；SSE 触发刷新（第三百一十七批）、Last-Event-ID 回放（第三百二十八批）、跨 Agent 合并（第三百三十六批）；无时间戳计划事件、SSE/Last-Event-ID 重连、完整四视图与 AT-09 未做；见 `m11/M11-C-3_timeline.md` |
| M11-C-4 M10-F-4 四视图布局 | WIP；完整布局 BLOCKED（受保护 `pages/make/index.tsx`） | Agent 拓扑 + Inspector/Timeline/DAG/Deliverables/Usage tab 与选中实例保留已落地（第二百六十八～二百七十二批）；legacy SessionSidePanel 的 Workbench 组件级首片（第二百九十五批），但当前 `/make` 路由不挂载该侧栏，CDP 确认不可达（第二百九十六批，R-168）；需 owner 解锁受保护 MakePage 后接线；完整四视图布局与 AT-09 未做；见 `m11/M11-C-4_fourview.md` |
| M11-C-5 M10-G 交付与验收中心 | WIP（计划步骤交付/验收首片 + GUI 走查） | 计划步骤 result、验收结论、evidence、approver 与 Deliverables tab（第二百七十一批）；result.files 文件列表（第二百七十九批）；成功步骤人工签收（第二百八十三批，第二百八十四批 GUI 走查）；签收表单 approve/reject + 说明（第二百八十五批，第二百八十六批 GUI 走查）；真实 DSH 计划会话显示步骤与「No deliverables」空态（第二百七十五批）；文件/原型/版本交付物、自动 UI 验收、签收流程、合并处置中心与 AT-10 未做；见 `m11/M11-C-5_deliverables.md` |
| M11-C-6 M10-H 用量/全局任务中心 | WIP（会话用量 + 家族 Goal/Agent 聚合 + 任务验收汇总 + 项目任务中心首片） | 真实 token 用量、turns/steps/LLM/工具/TTFT/decode 与 Usage tab（第二百七十二批）；usage 读取改用 DSH session id（第二百七十三批）；按 Goal/Agent 聚合（第二百七十四批）；任务成功/失败、重试、验收通过与步骤验证通过率（第二百七十六批）；项目任务中心搜索/筛选/排序/失败与待验收汇总（第二百七十七批，第二百七十八批 GUI 走查）；模型请求/切换追溯（第二百八十批）；计划/步骤恢复证据（第二百九十批）；Reasoning tokens（第三百零七批）；session summary 持久 Goal（第三百一十批）；Goal 总览首片（第三百一十二批）、全局 Goal 读取（第三百二十一批）；家族 Reasoning 汇总（第三百一十三批）；active/history 范围首片（第二百八十一批）；批量 Pause/Cancel 首片（第二百八十七批，第二百八十八批 GUI 走查）；启动/运行/等待耗时分拆首片（第二百八十九批）；重试/恢复完整追溯、Cost/Reasoning、全局 Goal 总览/跨项目重启与 AT-11 未做；见 `m11/M11-C-6_usage.md` |
| M11-C-7 工作台验收（AT-07/09/10/11） | WIP（真实 DSH GUI 部分走查） | AT-07 已有 M11-B 签收；本轮走查 Inspector/Timeline/DAG/Deliverables/Usage（第二百七十五批），发现并修复 `/agent-tasks` workspace directory 缺口；AT-09/AT-10/AT-11 完整路径、性能、跨项目/重启未完成；见 `m11/M11-C-7_acceptance.md` |

> 第二百六十二批：M11-C-2 后端 trace 查询首片已落地（WIP；Inspector UI、Turn/Tool/Attempt 结构化与 AT-09 未做）；C-1/C-3…C-7 未执行。

## M11-D（发布前收口，G4）

> **用户 2026-12-20 明确：M11-D 不需要做。以下全部标为「不执行（用户指示）」，不再计入剩余工作。**

| 条目 | 状态 | 备注 |
| --- | --- | --- |
| M11-D-1 R-94 soak DOWNGRADE | 不执行（用户指示） | |
| M11-D-2 R-58 DMG/签名/Windows | 不执行（用户指示） | |
| M11-D-3 CI 实跑 | 不执行（用户指示） | |
| M11-D-4 M10-J-3 / AT-12 脱敏副本 | 不执行（用户指示） | 不再需要脱敏副本 |
| M11-D-5 真实 provider / AT-24 | 不执行（用户指示） | 真实 provider 部分不做；AT-24 自动化覆盖保留 |
| M11-D-6 最终全量回归与重签 | 不执行（用户指示） | |
| M11-D-7 发布范围与授权 | 不执行（用户指示） | 不合入 dev、不推送、不打 tag、不发布、不签名 |

## M11-E（账本与治理）

| 条目 | 状态 | 备注 |
| --- | --- | --- |
| M11-E-1 四向核对 | WIP | 每批随做随清；M10 审计已恢复 exit 0（见下） |
| M11-E-2 每批记录 | WIP | 本文件 + 各执行记录 |
| M11-E-3 决策/风险同步 | WIP | DECISIONS_PENDING 已加 M11 安全裁决包；D-C4-7（S2/S3 收口）已登记；RISK R-166 已更新；R-167（server DSH JSON parity 隔离 flake）已登记 |
| M11-E-4 未执行/BLOCKED 清单 | DONE | 见下清单（随批更新） |
| M11-E-5 提交说明与批次索引 | WIP | 第一百四十批已登记 |

### M11-E-4 未执行 / BLOCKED 清单（第三百四十五批）

| 条目 | 状态 | 原因 / 解除条件 |
| --- | --- | --- |
| M11-B-5 E-1 `starting`（真实 DSH 瞬态） | **未执行（仅映射/单测）** | 映射已实现（第二百五十七批；live 非 seeded 有 parent catalog 且无 turn 证据的 subagent）；真实 DSH 启动瞬态未单独捕获。`lost`/`recovering` 已由产品计划运行步骤状态映射（第二百五十四/二百五十五批；仅计划 worker，DSH live/terminal 证据优先，无计划会话仍 unknown）。产品侧不伪造。 |
| M11-B-5 plan Dock `hasDelegation` | **BLOCKED** | 需编辑外部并发受保护文件 `session-task-plan.tsx`；标题栏独立实例入口已满足 AT-07「主 Agent 无直接步骤仍可见」的可见性证据。 |
| M11-0-7 AT-26 make 中文占位 | **BLOCKED** | `make/index.tsx` 属外部并发受保护文件；副标题/输入占位仍中文。 |
| M11-0-14 D-SEC-2 Desktop per-launch/renderer、D-SEC-1① B/C/F/H | **未执行** | 需打包后 Electron 复验；server 级 Basic auth 401/200 已验证（第二百四十九批）。 |
| M11-0-14 重打包 / GUI 全路径 / 最终 SHA 重签 | **未执行** | 待 S2/S3 与外部并发 app 文件收口后执行；用户已排除最终发布授权（M11-D），但 M11-0-14 的构建/走查验证仍需做。 |
| M11-0-14 AT-13 下一轮实际使用、soak | **未执行/未证实** | 临时第二模型 + 双模型 mock 发送出现 `Submission unconfirmed`（第二百五十一批；夹具/agent bridge 限制）；soak 未执行。 |
| M11-A-6 资产预览 | **BLOCKED** | 本地无产品资产/账号，资产库为空，平台资产页为占位；需产品资产数据或账号。 |
| M11-A-6 Desktop 专项 | **未执行** | 需 Electron 原生环境（目录授权/视频/窗口安全）；headless Web 不能覆盖。 |
| M11-B-6 G2 最终全量矩阵/签署 | **DONE** | G2 已签署（第二百六十一批）；当前代码 `dd6fcc542` 全量完成；残余 plan Dock BLOCKED、R-167 测试隔离 flake 开放；M11-C 尚未开始。 |
| M11-C-1 DAG | **WIP** | 真实节点/边/阻塞传播/关键路径/Layers/Lanes/List、100 节点有界与 Show more、选中保留、AT-09 核心路径已有；真正虚拟化、图形连线、增量更新、性能测试未完成。 |
| M11-C-2 Inspector | **WIP** | 真实 trace/工具/消息/模型请求、计划 attempts/checkpoints/evidence、attemptHistory（fence/outcome/evidence/checkpoints）与 GUI 尝试历史已有；完整四视图与逐次 checkpoint/evidence GUI 未完成。 |
| M11-C-3 Timeline | **WIP** | 真实 DSH trace、type/step/Agent 过滤、cursor、SSE 触发、Last-Event-ID 回放、跨 Agent 合并与源 Agent 过滤、计划创建/尝试/证据/verdict/lifecycle 产品事件已有；Goal/Agent 启动/委派/接收等产品事件、原始 SSE 流、合并模式 GUI、完整四视图未完成。 |
| M11-C-4 四视图布局 | **BLOCKED** | embedded Workbench 组件、按 tab 滚动保留与选中保留已有；当前 `/make` 由受保护 `pages/make/index.tsx` 渲染，未挂载四视图；R-168 开放，需 owner 解锁或确认替代挂载点。 |
| M11-C-5 交付验收 | **WIP** | 结果文件/预览/ZIP、签收记录 SHA-256 文件版本、Changed 标记、历史验收、重新签收、历史文件变化、Agent/尝试归属、静态 UI 检查已有；源码包语义、拒绝后处置/合并入口、设计系统/浏览器自动验收、AT-10 未完成。 |
| M11-C-6 用量与任务中心 | **WIP** | 真实 usage/goal 分组/耗时/Reasoning、项目任务中心搜索筛选排序批量、全局 Goal（含跨 workspace 2 instances）、待处置与 needs-operator 回执计数/动作已有；实际 Cost、历史归档细节、项目切换完整 GUI、跨项目/重启 AT-11 未完成。 |
| M11-C-7 验收 | **WIP** | AT-07/09 核心路径、AT-10/AT-11 部分 GUI 证据；AT-10/AT-11 完整路径、长会话性能、真实 DSH 数据全路径未完成；真实 provider 按用户范围排除。 |
| M11-D / M11-D-4 / D-R165-1 | **不执行（用户指示）** | 2026-12-20 用户明确排除，不再计入剩余工作。 |

> 结论（第三百四十五批）：G2 已签署；M11-C 已从首片推进到 C-1…C-6 的核心路径与多轮 GUI/单测证据，但 C-1/C-2/C-3/C-5/C-6/C-7 仍为 WIP，C-4 完整布局 BLOCKED 于受保护 `pages/make/index.tsx`（R-168）；M11-D、M11-D-4 与 D-R165-1 按用户指示不执行。D-C4-7 已收口 S2/S3；plan Dock 与 R-167 仍开放。未满足 DoD 不得宣称 DONE。

## 测试证据（第一百四十批）

| 套件 | 命令 | 结果 |
| --- | --- | --- |
| M11-A-3 保护集合 app | `./octoapp` 保护相关测试集合 | 159 pass / 0 fail（20 files） |
| M11-A-3 保护集合 desktop | `src/main` window-cors/list-directory/workspace-roots/ipc guards | 46 pass / 0 fail（5 files） |
| C-4 S1 单元 | `bunx --bun bun@1.3.13 test test/runtime/m10-c4-s1-read-bridge.test.ts`（packages/opencode） | 24 pass / 0 fail |
| C-4 S1 真实 DSH 0.3 | `OCTO_DSH_BIN=.tmp/dsh03/.../dsh/lib/bin.js OCTO_NODE_BIN=.tmp/node24 OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime/service.integration.test.ts test/runtime/m10-experimental-runtime-gate.test.ts -t "M10-C-4 S1"` | 2 pass / 0 fail（exit 0） |
| M11-0-10 单元 | `bunx --bun bun@1.3.13 test test/runtime/m9-preset-rules.test.ts`（packages/opencode） | 13 pass / 0 fail |
| M11-0-10 真实 DSH 0.3 | `... test test/runtime/service.integration.test.ts -t "M11-0-10"` | 1 pass / 0 fail |
| R-166 安全 harness | `bunx --bun bun@1.3.13 test src/main/ipc-file-security.test.ts`（packages/desktop） | 39 pass / 0 fail（含 R1–R4；修复前红 3 fail） |
| R-164 / R-163 残留 / R-159 iframe | 同上（新增 L1–L7、D1、Z1–Z3、H1、X1–X2） | 53 pass / 0 fail（修复前 D1/Z1/Z2/H1/X1/X2 红）；app `preview-sandbox.test.ts` 6 pass |
| desktop 全量 | `bunx --bun bun@1.3.13 test --timeout 300000` | 338 pass / 0 fail |
| D12 终端接线 | app `terminal-wiring.test.ts` + `terminal-panel.test.ts` | 5 pass + 3 pass；pty ticket/httpapi-pty 9 pass |
| D12 终端 CORS 预检 | `httpapi-cors.test.ts` + `httpapi-listen.test.ts` + `pty/ticket.test.ts` | 15 pass / 0 fail；opencode typecheck 0；GUI AT-25 六项手势通过 |
| M11-0-14 server 复验（CORS 后） | server DSH 0.3 + in-tree 全量 | 312/1/10 + 317/1/5（同已知）；CORS 定向 15/0；opencode typecheck 0 |
| R-165① | `httpapi-bridge.test.ts -t "Studio mode and creation key"`（DSH 0.3） | 1 pass / 0 fail（修复前红：studio_mode undefined）；typecheck exit 0 |
| AT-23 第一部分 | app `at23-i18n.test.ts` + task-center a11y/i18n + agent-task + global-sdk | 3 pass + 39 pass / 0 fail |
| AT-23 定时任务 | `at23-i18n` 5 pass；`schedule-create-dialog` 2 pass；`schedule-sidebar-section` 2 pass | 105 个 schedule.* key 的 en/zh 检查 |
| D-AT08-1① | `plan-runtime.at08.test.ts` + `plan-runtime.m10.test.ts` | 11 pass / 0 fail（两条 test.failing 转正）；session-task-plan.m8 9 pass |
| M11-0-8 | `m11-0-8-coverage.test.ts` + `at23-i18n.test.ts` | 3 pass + 5 pass；app typecheck exit 0 |
| M11-0-11 | `service.integration` + `m10-experimental-runtime-gate`（真实 DSH 0.3） | 2 pass / 0 fail；opencode typecheck exit 0 |
| M11-0-12 | schedule worker 6 pass；D-9 相关 28 pass；long-task 1 pass | app/opencode typecheck exit 0 |
| M11-0-13 | `runtime-capability.test.ts` + `at23-i18n.test.ts` | 21 pass / 0 fail；app typecheck exit 0 |
| M11-0-13 忙时切换提示 | app `queued-model-switch.test.ts`；真实 DSH 0.3 `m10-a1-route-intent.test.ts` + `m10-experimental-runtime-gate.test.ts` | 5 pass；4 pass；12 pass（双栈 queued-route 200/404/503）；opencode/app typecheck exit 0 |
| M11-B-3 写前启用 / CAS 回读 | `m10-c4-s2-write-bridge.test.ts`；真实 DSH 0.3/0.2.2 `service.integration.test.ts -t "M11-B-3"` | 7 pass；各 2 pass（enabled false→true、stale current）；typecheck exit 0 |
| M11-B-3 Phase 0 映射/开关 | `task-board-mapping.test.ts`；`task-plan.test.ts` + `task-registry.test.ts` + `m10-c4-s1-read-bridge.test.ts` + `m10-c4-s2-write-bridge.test.ts` | 6 pass；70 pass；opencode typecheck exit 0 |
| M11-B-3 Phase 1 board plan | `m11-b3-plan-board.test.ts`；`task-plan` + `task-registry` + `m10-c4-s1/s2` + `task-board-mapping` | 8 pass；76 pass；opencode typecheck exit 0 |
| M11-B-3 board plan 真实 DSH | 真实 DSH 0.3/0.2.2 `service.integration.test.ts -t "M11-B-3"` | 各 5 pass（create/claim/complete + 依赖 blockedBy + fail→release→终态 fail + cancel + interrupt/resume + dispose completed + task-bridge create/claim/complete/fail）；opencode typecheck exit 0 |
| M11-B-3 host recovery skip | `m11-b3-plan-board.test.ts`；`task-plan.test.ts` | 14 pass；35 pass；opencode typecheck exit 0 |
| M11-B-3 board-aware host recovery | `m11-b3-plan-board.test.ts`；`task-plan.test.ts` + `repro-recovery.test.ts`；真实 DSH 0.3 `M11-B-3` | 16 pass；45 pass/5 skip；5 pass；opencode typecheck exit 0 |
| M11-B-3 read merge | `m11-b3-plan-board.test.ts`；真实 DSH 0.3/0.2.2 `M11-B-3` | 19 pass；各 5 pass（含原生 board 写后的 read merge）；opencode typecheck exit 0 |
| M11-B-3 产品 API read merge | agent-tasks 服务端；plan-board；read-bridge | 24 pass；19 pass；24 pass；opencode typecheck exit 0 |
| M11-B-3 board SSE 轮询 | plan-board；agent-tasks 服务端 | 20 pass；24 pass；opencode typecheck exit 0 |
| M11-B-3 TaskRegistry 单写守卫 | `m11-b3-plan-board.test.ts` + `task-plan.test.ts`；in-tree runtime 全量；真实 DSH 0.3/0.2.2 `M11-B-3` | 55 pass；574 pass/240 skip/0 fail；各 5 pass；typecheck exit 0 |
| M11-B-3 jobs read/kill | `m10-c4-s2-write-bridge.test.ts`；S1+S2 | 11 pass；35 pass；opencode typecheck exit 0 |
| M11-B-3 jobs start/complete | `m10-c4-s2-write-bridge.test.ts`；S1+S2 | 14 pass；38 pass；opencode typecheck exit 0 |
| M11-B-3 jobs get/wait | `m10-c4-s1-read-bridge.test.ts`；S1+S2 | 新增 get/wait；42 pass；opencode typecheck exit 0 |
| M11-B-6 runtime 0.3 全量（当前 HEAD） | `test/runtime` 0.3，HEAD `653ad9346` | 728 pass / 9 skip / 0 fail（737 tests / 101 files，718.19s），exit 0 |
| M11-B-6 runtime 0.2.2 全量（当前 HEAD） | `test/runtime` 0.2.2，HEAD `653ad9346` | 728 pass / 9 skip / 0 fail（737 tests / 101 files，545.90s），exit 0 |
| M11-B-6 server DSH 0.3 全量（当前 HEAD） | `test/server` DSH 0.3，docs HEAD `8e93357e9` | 312 pass / 1 todo / 10 fail（323 tests / 54 files，92.55s），exit 1；失败为已知类别 |
| M11-B-6 server in-tree 全量（当前 HEAD） | `test/server` in-tree，docs HEAD `8e93357e9` | 317 pass / 1 todo / 5 fail（323 tests / 54 files，91.85s），exit 1；5 UI fallback |
| M11-B-6 当前 HEAD 全量（258） | code HEAD `dd6fcc542`：runtime 0.3/0.2.2、server DSH/in-tree、app、desktop、typecheck | runtime 各 742/9/0；server DSH 311/1/11（1 条 JSON parity 隔离 flake；隔离复跑 2/0）、in-tree 317/1/5；app 2102/278/3；desktop 338/0；typecheck 全 0；证据 `evidence/m11-b6/full-matrix-dd6fcc542.txt` |
| M11-B-6 packages/app 全量（当前 HEAD） | `packages/app`，docs HEAD `8e93357e9` | 2098 pass / 278 fail / 3 errors（2376 tests / 225 files，45.80s），exit 1；工作区含并发未提交 app 改动 |
| M11-B-6 packages/desktop 全量（当前 HEAD） | `packages/desktop`，docs HEAD `8e93357e9` | 338 pass / 0 fail（338 tests / 31 files，48.76s），exit 0 |
| M11-0-7 insight 页 toast | `at23-i18n.test.ts` | 6 pass（新增 31 个 key 与源级无中文断言）；app typecheck exit 0 |
| M11-0-7 本地文件/落盘提示 | `local-file-ops.test.ts`、`materialize-notify.test.ts`、`at23-i18n.test.ts`；insight 目录全量 | 8 + 2 + 6 pass；insight 519 pass / 0 fail；app typecheck exit 0 |
| M11-0-7 action-bar | `at23-i18n.test.ts`；insight 目录全量 | 6 pass；insight 519 pass / 0 fail；app typecheck exit 0 |
| M11-0-7 result-viewer index | `at23-i18n.test.ts`；insight 目录全量 | 6 pass；insight 519 pass / 0 fail；app typecheck exit 0 |
| M11-0-7 file-manager | `file-manager` 目录 + `at23-i18n.test.ts`；insight 目录全量 | 65 pass；insight 519 pass / 0 fail；app typecheck exit 0 |
| M11-0-7 上传校验文案 | `upload.test.ts` + file-manager + `at23-i18n.test.ts`；insight 目录全量 | 84 pass；insight 521 pass / 0 fail；app typecheck exit 0 |
| M11-0-15 settings-controller 探针 | 真实 DSH 0.3/0.2.2 `service.integration.test.ts -t "M10-C-1: the four composition plugins"` | 各 1 pass（`settingsController === isDsh03`）；opencode typecheck exit 0 |
| M11-B-5 Agent Instance 首片 | `m11-b5-agent-instance.test.ts`；真实 DSH 0.3/0.2.2 `service.integration.test.ts -t "M11-B-5"`；`m10-experimental-runtime-gate.test.ts -t "M11-B-5"` | 单元 6 pass；各 1 pass；双栈 1 pass + switch-off 2 pass；opencode typecheck exit 0 |
| M11-B-5 父子 / 重启 | 真实 DSH 0.3/0.2.2 `m11-b5-agent-instance.integration.test.ts` | 各 1 pass（`subagent` 真实委派；父子身份/catalog/stopRuntime 后身份与父边保留） |
| M11-B-5 状态证据 | `m11-b5-agent-instance.test.ts`、`m11-b5-agent-instance-activity.test.ts`、`event-bridge.test.ts`；真实 DSH 0.3/0.2.2 父子集成 | 单元 9 + 活动 1 + event-bridge 8 pass；真实 DSH root idle/子 succeeded，各 1 pass |
| M11-B-5 E-3 拓扑 | app `agent-topology.test.tsx`、`task-center-a11y-i18n.m10.test.tsx`、`at23-i18n.test.ts` | 拓扑 7 pass（含 DOM）；i18n 17 pass；app typecheck exit 0 |
| M11-B-5 E-5 原生底座 | `m10-c4-s1-read-bridge.test.ts`；真实 DSH 0.3 C-4 S1 双栈 + M11-B-3 | 单元 24 pass；真实 DSH C-4 S1 2 pass；M11-B-3 2 pass（任务板写入/首次写前启用 Team） |
| M11-B-5 E-1 finishedAt | `m11-b5-agent-instance.test.ts` + activity + events + event-bridge；真实 DSH 0.3/0.2.2 集成 | 单元 26 pass；真实 DSH 各 1 pass；opencode typecheck exit 0 |
| M11-B-5 AT-07 后端 | 真实 DSH 0.3/0.2.2 `m11-b5-agent-instance.integration.test.ts`；`profile.test.ts`；`m10-a2-a5-dynamic-scope.integration.test.ts`；`service.integration.test.ts -t "M10-C-1"` | 真实 DSH 各 2 pass；profile 4 pass；dynamic scope 5 pass；composition 1 pass；opencode typecheck exit 0 |
| M11-B-5 E-3 实例接线 | app `agent-topology.test.tsx`、`task-center-a11y-i18n.m10.test.tsx` | 拓扑 10 pass（真实层级/无步骤子实例/状态）；a11y+i18n 11 pass；app typecheck exit 0 |
| M11-B-5 TeamProjection.failure | `m11-b5-agent-instance.test.ts`；真实 DSH 0.3 `service.integration.test.ts -t "M11-B-5"`；app 拓扑/a11y | 单元 11 pass；真实 DSH 1 pass；拓扑 11 pass；a11y 11 pass；app/opencode typecheck exit 0 |
| M11-B-5 AT-07 标题栏入口组件 | app `agent-instances-entry.test.tsx`、`agent-topology.test.tsx` | 入口 2 pass（有实例显示计数与无 plan 实例树、无实例隐藏）；拓扑 12 pass；定向 14/0；app typecheck exit 0；app 全量 2101/278/3（同已知失败） |
| M11-B-5 AT-07 GUI 重启层级 | clean G2 app + DSH 0.3 backend | backend stop/start 后重载 app：`Agents 4`、四节点父子层级保留；冷状态 `Unknown`；证据 `at07-restart.png` |
| M11-B-5 E-1 starting/lost/recovering | `m11-b5-agent-instance.test.ts` + activity；in-tree runtime 全量；真实 DSH 0.3/0.2.2 B-5 集成 | 14/0；576/240/0；各 2/0（含计划 lost/recovering worker）；typecheck 0 |
| M11-0-14 D-SEC-2 auth | clean G2 backend + DSH 0.3；`OPENCODE_SERVER_PASSWORD` | `/config`/`/session`：无/错凭据 401、正确 Basic 200；Desktop per-launch 待复验 |
| M11-0-14 AT-13 模型切换 | clean G2 app + DSH 0.3；临时第二模型 config | 模型菜单选择 `AT07 Model 2` 成功；未发新 turn；soak 未执行；证据 `at13-model-switch.png` |
| M11-0-14 AT-13 下一轮 | clean G2 app + DSH 0.3；临时第二模型 + 双模型 mock | 发送后 `Submission unconfirmed`，无新回复；UI 切换不等于端到端使用；证据 `at13-model-turn-unconfirmed.png` |
| M11-B-6 工具面 | 真实 DSH 0.3/0.2.2 `service.integration.test.ts -t "exposes the essential DSH tool surface"` | 0.3 52 tools / 0.2.2 53 tools；各 1 pass / 19 expect |
| M11-0-5 R-165② workspaceID | `httpapi-session.test.ts -t "persists selected workspace id"`（in-tree + DSH 0.3）；`session-map.test.ts` | 各 1 pass；session-map 6 pass；opencode typecheck exit 0 |
| M11-0-5 R-165③ lifecycle | `httpapi-session.test.ts -t "serves lifecycle mutation routes through Hono bridge"`（in-tree + DSH 0.3）；真实 DSH `service.integration.test.ts -t "archives, pins, lists children/todos and deletes a DSH session"` | 各 1 pass；真实 DSH archive service 1 pass；opencode typecheck exit 0 |
| M11-0-5 R-165④⑤ global list | `httpapi-experimental.test.ts -t "serves global session list through Hono bridge\|paginates with composite cursor"`（in-tree + DSH 0.3） | 各 2 pass；opencode typecheck exit 0 |
| M11-0-5 R-165⑥ prompt streaming | 真实 DSH 0.3 `httpapi-sdk.test.ts -t "matches generated SDK prompt streaming through fake LLM across backends"`（test provider） | 1 pass；需 `OPENCODE_RUNTIME_PROVIDER/MODEL` |
| app 全量（2026-12-20 刷新） | `bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts ./octoapp --timeout 300000` | 2095 pass / 278 fail / 3 errors（2373 用例 / 225 文件，45.35s）；fail/errors 与上一次相同 |
| M11-0-7 make design-files | `at23-i18n.test.ts`（新增 18 key + 源级接线断言） | 6 pass；app typecheck exit 0 |
| M11-0-7 make insight-turn | `at23-i18n.test.ts`（新增 53 个 `insightTurn.*` key、源级接线与硬编码回归） | 7 pass；app typecheck exit 0 |
| M11-0-7 主壳/侧栏/onboarding | `at23-i18n.test.ts`（新增 51 个 key、源级接线与硬编码回归）；`schedule-sidebar-section`；`studio-session-sections`；`agent-sidebar` + `make/sidebar` | at23 8 pass；schedule 2 pass；studio 13 pass；source 18 pass；app typecheck exit 0 |
| M11-0-7 studio 侧栏/列表 | `at23-i18n.test.ts`（新增 12 个 `studio.*` key、源级接线与硬编码回归）；`studio-session-sections` | at23 9 pass；studio 13 pass；app typecheck exit 0 |
| M11-0-7 make 标签/voice | `at23-i18n.test.ts` + `voice-input.test.ts`；app 全量 | at23 9 pass + voice 14 pass；app full 2102/278/3；typecheck exit 0；GUI `/make` File manager + Dictation |
| M11-0-7 Insight 标签/占位 | `at23-i18n.test.ts`；app 全量 | at23 9 pass；app full 2102/278/3；typecheck exit 0；GUI `/insight` File manager + Describe your needs... |
| M11-0-7 UI 展开/收起 | `packages/ui` `markdown.test.ts` + UI 全量；`at23-i18n.test.ts` | UI 37 pass + markdown 13 pass；at23 9 pass；app full 2102/278/3；UI/app typecheck 0；GUI `/insight` Expand message |
| M11-0-7 UI reasoning 标题 | `packages/ui` 全量；`at23-i18n.test.ts` | UI 37 pass；at23 9 pass；app full 2102/278/3；UI/app typecheck 0；GUI 未出现 reasoning part |
| M11-0-15 | opencode `process.test.ts`（Node 版本矩阵 + 进程）+ 打包脚本默认/显式源 | 5 pass；desktop/opencode typecheck exit 0 |
| typecheck | `bun typecheck`（packages/desktop、packages/opencode） | desktop exit 0；opencode 修测试类型后 exit 0（见下轮记录） |

## 四向核对（M10 审计）

- `python3 docs/goal/deepseek-harness-migration/scripts/m10-fourway-check.py`：本批前仅 139 批未落账；本批补登后目标 exit 0（见 `m10/README.md` 批次索引）。
- M11 四向审计脚本：待建（M11-0-16 后续）。
