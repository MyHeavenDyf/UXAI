# M13 候选版本发布说明（草稿）

- 分支：`exp/harness-base-switch`；基线 `62b8f57dd`；未合并、未发布、未对外发送文件。
- 适用范围：Electron 桌面端 macOS/Windows；Make 与 Insight 会话；DSH 0.3.0-rc.2 运行时。

## 用户可见变化

- 新根会话可用 `/goal <目标>` 创建原生目标；目标栏支持编辑、暂停、继续、清除；重启后冷会话显示持久目标与“等待连接”，不会误标运行中。
- 模型/推理菜单在根会话提供“使用 Agent Teams”；开启前提示额外模型用量与共享工作目录；关闭后保留任务和子会话，后续步骤收回团队工具。
- 会话提供按需展开的协作面板：共享任务板只读展示、子 Agent 列表/进入/返回/中断、Jobs 输出/停止、交付件预览/导出。
- 旧计划继续可用；旧会话默认走 legacy 路径，不自动转换为 Goal。

## 开关与限制

- 回退：`OPENCODE_RUNTIME_NATIVE_AGENT=0`（只影响新根）；`OPENCODE_RUNTIME=in-tree`（整体回退，需先确认 native 会话）。
- 分享：当前宿主无 share 服务，交付件分享按钮按能力禁用并说明。
- 写入范围：DSH `writeScopes` 是 advisory，不提供强制文件隔离。
- 桌面打包：候选仓库的 `packages/desktop/runtime` 构建产物仍为 0.2.2-rc.5；正式打包需用 `stage-runtime-resources.ts` 显式提供 DSH 0.3.0-rc.2 与 Node 24.23.0。
- 未验证：Windows 实机、真实模型 Teams/Jobs、完整 A01–A32、性能对照、重启恢复与回退演练。
