# 业务变体表

计划版本 v2.0-G1-B2，门禁 G1，证据类别 B（受控回放），执行器 9 个，变体 15 个。

| 计划项 | 类别 | 优先级 | 门禁 | 路由 | 变体 | 轮次 | UI 规则 | 预期 |
|---|---|---|---|---|---|---|---|---|
| T0 首次使用闭环 | T | P0 | G1 | B | first-run | 3 | U01、U05、U06、U07、U14 | output/{RUN}.md 含项目编号与运行编号，卡片可打开；第二个文件不存在，旧文件未改，输入框可继续使用；至少一次使用真实系统选择器 |
| T1 从需求到可预览交付件 | T | P0 | G1 | — | plan-revise-approve、retitle | 3 | U05、U06、U10、U11 | 本轮未实现执行器（计划项保留） |
| T2 Insight 长报告与事实核对 | T | P0 | G1 | — | report、follow-up | 3 | U10、U11、U13 | 本轮未实现执行器（计划项保留） |
| T3 计划与多 Agent 分工 | T | P0 | G2 | — | reversed、one-failed、stop-waiting、retry-failed | — | U02、U03、U05、U16 | 本轮未实现执行器（计划项保留） |
| T4 一次性写入与中断恢复 | T | P0 | G1 | — | allow、deny、stop | 3 | U06、U09、U16 | 本轮未实现执行器（计划项保留） |
| T5 长程目标 | T | P0 | G2 | — | create-pause-resume、clear | — | U09 | 本轮未实现执行器（计划项保留） |
| T6 模型、附件与跨会话隔离 | T | P0 | G2 | — | image-a、switch-b、back-to-a | — | U07、U11 | 本轮未实现执行器（计划项保留） |
| F01 安装后首次启动 | F | P0 | G1 | B | first-launch | — | U14 | 应用可用，无空白页；进程和资源均来自安装副本 |
| F02 未登录发送与草稿保留 | F | P0 | G1 | — | auth-mode-as-configured、draft-preserved | — | — | 本构建 VITE_OCTO_LOGIN_REQUIRED=false，没有登录门禁；按实际认证模式核对 |
| F03 双项目同名文档 | F | P0 | G1 | B | two-projects | — | U07 | 两个项目独立，当前目录、会话和文件一致 |
| F04 输入法、粘贴与多行编辑 | F | P0 | G1 | B | ime、paste、multiline | — | U01 | 选词不误发，消息恰好一条，响应有正文，输入框恢复 |
| F05 重复发送意图 | F | P0 | G1 | B | double-click、enter-then-click、resend | — | U01 | 首次意图只执行一次，明确的第二次可独立执行 |
| F06 流式中切换项目 | F | P0 | G1 | — | switch-while-streaming | — | U01、U07 | 本轮未实现执行器（计划项保留） |
| F07 会话管理 | F | P1 | G2 | — | rename、search、archive、delete-cancel、delete-confirm | — | — | 打包渲染器没有会话搜索与归档入口（sidebar-shell 无对应按钮），只实现改名与删除 |
| F08 Design / Insight / Studio 切换 | F | P0 | G1 | — | design-insight、studio | — | U07 | Chat 入口已移除并重定向到 Insight（octo.tsx:810），不作为变体 |
| F09 计划修改、拒绝与重新确认 | F | P0 | G1 | — | revise、deny-once、reconfirm | — | U06 | 计划审阅由 DSH 计划模式触发，受控回放的触发方式待工具 schema 核实 |
| F10 预览、修改与离线打开 | F | P0 | G1 | — | preview、modify-refresh、open-in-folder | — | U05 | 本轮未实现执行器（计划项保留） |
| F11 Insight 报告与追问 | F | P0 | G2 | — | report、follow-up | — | U10、U11 | 本轮未实现执行器（计划项保留） |
| F12 允许一次后再申请 | F | P0 | G1 | B | allow-then-ask-again | — | U06 | 第一次写入一次，第二次按权限策略重新询问 |
| F13 拒绝、等待中停止与过期弹窗 | F | P0 | G1 | B | deny-then-stop、stop-while-waiting、stale-dialog | — | U06、U09 | 文件不变，过期授权无效，用户能看到原因 |
| F14 只读、无权限、配额与部分写入 | F | P0 | G2 | — | readonly、no-permission、partial-write | — | — | 磁盘配额不足需要挂载限额卷，本轮未实现该变体 |
| F15 附件上传与移除 | F | P1 | G2 | — | image、text、same-name、corrupted、remove-before-send | — | U11 | 本轮未实现执行器（计划项保留） |
| F16 多工具部分失败 | F | P0 | G1 | B | two-success-one-fail | — | U04 | 展开状态保持，单项失败可定位，整体状态如实显示，已完成产物可见 |
| F17 多文件与子 Agent 收起 | F | P1 | G2 | — | multi-file、collapse-reopen | — | U05 | 本轮未实现执行器（计划项保留） |
| F18 非法与空工具参数 | F | P0 | G2 | — | truncated、missing-field、wrong-type、valid-empty | — | — | 本轮未实现执行器（计划项保留） |
| F19 多 Agent 分工与顺序 | F | P0 | G2 | — | design-order、insight-reversed | — | U02、U03 | 本轮未实现执行器（计划项保留） |
| F20 失败子任务重试 | F | P0 | G2 | — | retry-failed-child | — | U02、U16 | 打包渲染器没有子任务级重试入口（insight-turn 无 per-child retry），记为产品缺口 |
| F21 停止父任务 | F | P0 | G2 | — | stop-parent-switch | — | U09 | 本轮未实现执行器（计划项保留） |
| F22 单独停止子任务 | F | P0 | G2 | — | stop-one-child | — | U09 | 本轮未实现执行器（计划项保留） |
| F23 长程目标暂停与继续 | F | P0 | G2 | — | create-pause-restart-continue | — | U09 | 本轮未实现执行器（计划项保留） |
| F24 长程目标清除 | F | P0 | G2 | — | clear-restart | — | U09 | 本轮未实现执行器（计划项保留） |
| F25 Teams 任务与冲突 | F | P0 | G2 | — | create-claim-transfer、stale-conflict | — | — | 协作面板任务板只读，没有创建/认领/转派/完成入口，记为产品缺口 |
| F26 写入范围重叠 | F | P1 | G2 | — | overlap、panel-close | — | — | 本轮未实现执行器（计划项保留） |
| F27 旧会话兼容 | F | P0 | G2 | — | old-session、new-session | — | — | 依赖 F47 旧档夹具，本轮未实现执行器 |
| F28 计划评审 | F | P1 | G2 | — | revise、reject、resubmit、double-confirm | — | U06 | 界面不区分原稿与修订稿（native-plan-review 只显示当前计划），记为产品缺口 |
| F29 运行中切换模型 | F | P0 | G2 | — | switch-while-busy | — | U07 | 本轮未实现执行器（计划项保留） |
| F30 模型能力与候选 | F | P0 | G2 | — | manual、no-candidate | — | — | Auto 选项以 hidden 属性渲染、不可见；图像与上下文不足变体本轮未实现 |
| F31 断流恢复 | F | P0 | G2 | — | before-first、mid-text、after-tool、missing-finish | — | U08 | 本轮未实现执行器（计划项保留） |
| F32 上游错误提示 | F | P0 | G2 | — | 429、quota-zero、401、403、busy、embedded-200 | — | U08 | 本轮未实现执行器（计划项保留） |
| F33 各阶段停止 | F | P0 | G2 | — | unconfirmed-send、waiting-first、generating、tool-running、auto-retry | — | U09 | 本轮未实现执行器（计划项保留） |
| F34 停止未确认时发送与取消失败 | F | P0 | G2 | — | stop-then-send、cancel-fail-retry | — | U09 | 本轮未实现执行器（计划项保留） |
| F35 状态灯与探测 | F | P1 | G2 | — | slow-then-probe | — | U15 | 本轮未实现执行器（计划项保留） |
| F36 上下文压缩 | F | P0 | G2 | — | compact-cancel、compact-fail | — | — | 本轮未实现执行器（计划项保留） |
| F37 长会话翻页 | F | P0 | G2 | — | traverse-to-earliest、back-to-latest、switch-away-back | — | U12 | 需要 D4 历史夹具（十万级事件），本轮未实现执行器 |
| F38 大标签快照恢复 | F | P0 | G2 | — | force-quit-before-idle-write、normal-exit | — | — | “标签”在本产品中对应预览标签页，需先确认其持久化实现，本轮未实现执行器 |
| F39 大内容保存窗口 | F | P1 | G2 | — | first-large-save、quota、over-inline、clear-idle | — | — | 同 F38，本轮未实现执行器 |
| F40 重启后从历史打开 | F | P0 | G2 | — | t4-restart | — | U12 | T1/T2 的重启复查并入真实模型 T1/T2 执行器 |
| F41 H18 三进程两窗口故障 | F | P0 | G2 | — | dsh-running、dsh-before-ack、service-running、service-before-ack、desktop-running、desktop-before-ack | 3 | U16 | 本轮未实现执行器 |
| F42 插件生命周期 | F | P1 | G2 | — | install、command、config、disable、remove、restart | — | — | 本轮未实现执行器（计划项保留） |
| F43 技能与 MCP | F | P1 | G2 | — | skill、mcp-reconnect、disable | — | — | 本轮未实现执行器（计划项保留） |
| F44 记忆条目 | F | P1 | G2 | — | create、edit、delete、cross-session | — | — | 本轮未实现执行器（计划项保留） |
| F45 本地定时任务 | F | P1 | G2 | — | fire-once、cancel、restart | — | — | 本轮未实现执行器（计划项保留） |
| F46 休眠、网络、刷新与登录过期 | F | P0 | G2 | — | refresh-window、network-recover | — | — | 休眠唤醒与登录过期需要系统级或账号级条件，本轮未实现 |
| F47 旧档升级 | F | P0 | G2 | — | migrate-on、restart-twice、failed-keep-copy | — | U12 | 需要合成旧档（JSON storage 树），本轮未实现执行器 |
| F48 退出、重启与卸载清理 | F | P0 | G2 | — | quit-relaunch、cleanup | — | — | 本轮未实现执行器（计划项保留） |
| N01 旧工作流只读 | N | P1 | G2 | — | open-old-workflow、resend | — | — | 本轮未实现执行器（计划项保留） |
| N02 扩展列表切换隔离 | N | P1 | G2 | — | switch-during-load | — | U07 | 本轮未实现执行器（计划项保留） |
| N03 待审计划重启后批准 | N | P0 | G2 | — | restart-then-approve | — | U06 | 本轮未实现执行器（计划项保留） |
| N04 部分失败后重启仅重试失败项 | N | P0 | G2 | — | restart-retry-b | — | U16 | 依赖子任务级重试入口（F20 缺口），本轮未实现执行器 |
| N05 停止与自然完成竞争 | N | P0 | G2 | — | stop-vs-complete | — | U09 | 本轮未实现执行器（计划项保留） |
| N06 无开发工具安装插件 | N | P1 | G2 | — | install-enable-execute-remove | — | — | 本轮未实现执行器（计划项保留） |
| N07 跨项目错误并存 | N | P0 | G2 | — | 401-and-429 | — | U07、U08 | 本轮未实现执行器（计划项保留） |
| N08 回退含写入的消息 | N | P0 | G2 | — | rollback-with-write | — | — | 本轮未实现执行器（计划项保留） |
| P01 冷启动 | P | P0 | G2 | — | cold-start | — | — | 本轮未实现执行器（计划项保留） |
| P02 新建会话 | P | P0 | G2 | — | 30、100、500 | — | — | 需要 D4 会话档位夹具，本轮未实现执行器 |
| P03 会话切换 | P | P0 | G2 | — | plain、streaming | — | — | 需要 D4 会话档位夹具，本轮未实现执行器 |
| P04 长会话首屏与翻页 | P | P0 | G2 | — | standard、stress | — | U12 | 需要 D4 历史夹具，本轮未实现执行器 |
| P05 连续读取到最早 | P | P0 | G2 | — | sparse、same-timestamp | — | U12 | 需要 D4 历史夹具，本轮未实现执行器 |
| P06 发送回显 | P | P0 | G2 | — | short、long-10kb、image | — | — | 本轮未实现执行器（计划项保留） |
| P07 首字与收尾 | P | P0 | G2 | — | first-token、tail | — | — | 本轮未实现执行器（计划项保留） |
| P08 长输出时的交互 | P | P0 | G2 | — | input、scroll、expand | — | U13 | 本轮未实现执行器（计划项保留） |
| P09 停止时延 | P | P0 | G2 | — | single、two-children、tool-running | — | U09 | 本轮未实现执行器（计划项保留） |
| P10 并发子任务 | P | P0 | G2 | — | parallel | — | U13 | 本轮未实现执行器（计划项保留） |
| P11 标签切换与保存 | P | P0 | G2 | — | switch、save-restart | — | — | 依赖 F38 的标签持久化确认，本轮未实现执行器 |
| P12 空闲与持续工作 | P | P0 | G2 | — | idle-work-idle | — | — | 由 SOAK 80 分钟长稳覆盖，本轮不单独实现 |
| P13 订阅与重连 | P | P0 | G2 | — | idle、streaming、project-switch | — | — | 本轮未实现执行器（计划项保留） |
| P14 故障恢复时延 | P | P0 | G2 | — | dsh、service、desktop | — | — | 本轮未实现执行器（计划项保留） |
| P15 真实模型任务耗时 | P | P0 | G2 | — | t1、t2、t4 | — | — | 本轮未实现执行器（计划项保留） |
| M3 M3 本机安装包验收 | M3 | P0 | G1 | B | installer-acceptance | — | — | 12 步全部通过，包摘要与构建身份一致 |
| SOAK 80 分钟长稳 | SOAK | P0 | G2 | — | soak-80min | — | U13 | 本轮未实现执行器（计划项保留） |
