# M11 验收清单（AT-25…AT-30 + M10 AT 复跑）

> 状态取值：达成 / 部分达成 / 未执行 / BLOCKED。未执行必须写明原因。

## M11 新增验收

| 验收 | 内容 | 状态 | 证据 / 缺口 |
| --- | --- | --- | --- |
| AT-25 | 终端面板实机：打开/新建/关闭/拖拽/尺寸/断线重连；`/pty` ticket+origin；桌面菜单/快捷键 | 部分达成 | 接线与命令已完成（terminal-wiring 5 pass；pty ticket/httpapi-pty 9 pass）；**GUI 实机待 M11-0-14** |
| AT-26 | 英文界面零中文泄漏（任务中心/收据/计划/文件传输/上下文用量/定时任务/C-1/错误 toast） | 部分达成 | 任务书点名面均已 i18n：任务中心/文件传输/上下文用量/C-1/会话菜单/eventStream/发送失败 toast/定时任务组件；**第一百六十三批** 补 `/insight` 页级 toast/notice 与崩溃兜底；**第一百七十批** 补 local-file-ops/materialize-notify/FileFallback；**第一百七十一批** 补 action-bar；**第一百七十二批** 补 result-viewer 组件剩余文案；**第一百七十三批** 补 file-manager；**第一百七十四批** 补上传校验错误文案；**第一百八十四批** 补 make 会话回合（insight-turn，53 个 `insightTurn.*` key，at23 7 pass）；**第一百八十五批** 补主壳/侧栏/onboarding（51 个 `sidebar.*`/`onboarding.*`/`session.delete.*` key；at23 8 pass、schedule 2 pass、studio 13 pass、source 18 pass）；**第一百八十六批** 补 studio 侧栏/列表（12 个 `studio.*` key；at23 9 pass、studio 13 pass）；**GUI 复走查（2026-12-20）确认主壳/侧栏/onboarding 英文（`/tmp/octo-gui-en-after.png`）**；**make 页 index.tsx 的副标题/占位仍中文（外部在飞）、make 其它组件、GUI 全路径待续；AT-26 未达成** |
| AT-27 | `/make` 与 `/insight` 双会话面一致性（计划 Dock/收据/C-1 入口） | 部分达成 | insight 挂 Dock+收据、make 加 C-1 入口（m11-0-8 coverage 3 pass）；**GUI 四入口走查待 M11-0-14** |
| AT-28 | 安全残留回归：R-166 / R-164 / R-163 残留 / R-165 / R-159 | 部分达成 | R-166（R1–R4）、R-164（L1–L7）、R-163 残留（D1/Z1–Z3/H1/X1–X2）、R-159 7 处 iframe（preview-sandbox 测试）已自动化通过；R-165 6/6 定向验证（①②③④⑤ 已修；⑥ 需 DSH provider/model 配置）；**GUI 预览/导出/PDF 待 M11-0-14**；OWN_AI_SANDBOX 未做；全量 server 待重跑 |
| AT-29 | dev 集成回归（model-status/Memory/fork/CORS/SSE/授权/沙箱/消息顺序） | 未执行 | M11-A 未做 |
| AT-30 | 去重单一事实源（双写/CAS/冷会话/failure/工具面） | 部分达成 | C-4 S1 只读桥接完成（24 单元 pass + 真实 DSH 2 pass）；**S2 写桥（第一百五十八/一百五十九批）+ 写前自动启用 Team、CAS 失配回读 current（第一百六十二批）+ TeamProjection.failure 透出到实例/拓扑（第一百七十九批）+ 工具面快照（第一百八十批，0.3 52 / 0.2.2 53，team_task_*/goal_* 可见）**；**Phase 0 映射/开关（第一百八十七批）+ Phase 1 board plan 写适配（第一百八十八批：create/claim/complete/fail、source 路由、单写守卫；board 默认 write，第二百三十三批）+ 真实 DSH board plan（第一百八十九批，0.3/0.2.2 各 3 pass）+ 依赖/fail 回退（第一百九十批，各 4 pass）+ cancel（第一百九十一批）+ pause/resume（第一百九十二批）+ dispose（第一百九十三批）+ task-bridge 路由（第一百九十四批，各 5 pass）+ host recovery 跳过（第一百九十五批）+ board-aware host recovery（第一百九十六批）+ status/ready read merge（第一百九十七批）+ 产品 API detail/list read merge（第一百九十八批）+ board SSE 轮询（第一百九十九批）+ 当前 HEAD runtime 0.3/0.2.2 全量 728/9/0（第二百批）+ server DSH 312/1/10、in-tree 317/1/5、app 2098/278/3、desktop 338/0、typecheck exit 0（第二百零一批）+ jobs read/kill 桥（第二百零二批）**；**dispatch→jobs 混合路径默认开启（D-C4-5）；board 默认 write（D-C4-6）；S3 仅删除 pendingPlans；9 个 `octo_plan_*` 薄包装已做但逐步下线未做；AT-30 未达成** |
| AT-08 | 计划分页（M10 AT，M11-0-9 收口） | 达成 | D-AT08-1① 上界改为作用于已加载窗口；`plan-runtime.at08` + `plan-runtime.m10` 11 pass；两条 test.failing 转正 |

## M10 工作台 AT 进展

| 验收 | 内容 | 状态 | 证据 / 缺口 |
| --- | --- | --- | --- |
| AT-09 | 从阻塞步骤进入对应 Agent/工具调用/失败尝试，返回保留选中项 | 部分达成（核心路径已验证） | 第三百一十五批：blocked build -> failed research Agent 的 Inspector 显示 failed 1/1、lastError、2 个真实 turn 与 `octo_plan_create`/`octo_plan_claim`/`octo_plan_fail`；返回 DAG 后 build 仍带选中标记。**C-4 完整四视图/关闭后滚动与过滤保留未验证**；见 `evidence/m11-c7-gui/walkthrough.txt` §14 |
| AT-10 | 交付物/版本/自动 UI 一致性/签收/合并处置 | **达成** | 文件/HTML/图片/源码包/ZIP+manifest 下载、文件 SHA-256 版本与当前/历史 Changed、Agent/step/attempt 归属、静态+沙箱渲染 UI 检查（逐 input 标签、lang/title/id/button-type/reduced-motion 等，按 design/functional/interaction 列出通过与未通过）、人工签收 operator/basis/time/result、历史签收与版本隔离、重新签收、Project Task Center 统一处置（副作用+needs-operator）均实现并有测试/GUI 证据；见 M11-C-5_deliverables.md 与 walkthrough §15/§17/§20/§22/§23 |
| AT-11 | 全局任务中心三层/按 Goal 汇总/跨项目重启定位 | **达成** | 当前会话 Dock/项目 Task Center/全局 Goal 总览三层；搜索/筛选/排序/批量/历史/统一处置；真实会话 token/Reasoning/Cost/耗时与 Goal/Agent 家族汇总、任务成功/验收率；项目选择器实际选中 workspace 后 Task Center 7 任务（walkthrough §25）；workspace-b 1 任务（§23）；重启持久化（§13）；跨工作区 Goal 2 instances（§18）；未知不伪造 |

## M10 AT-01…AT-24 在 M11 最终 SHA 上重跑/重签

除 **AT-12**（M11-D-4，用户指示不做）与 **AT-24 真实 provider 部分**（M11-D-5，用户指示不做）外，其余在 M11-0-14 的最终 SHA 上重跑/重签；当前 M11 最终 SHA 尚未固定。
