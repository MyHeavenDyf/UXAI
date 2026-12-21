# M11-A-6 UI_PARITY 实机走查（WIP）

- 日期：2026-12-20（第二百一十九、二百三十七批）
- 状态：**PAUSED（用户指示，2026-12-21）** — 已用 CDP 实机走查模型状态 / Memory / Design 会话与分享 / Design fork·「接续自」/ 斜杠 `/preview` / 资产入口 / 定时任务 / Insight / Studio / 个人助手默认关闭；资产预览、Desktop 专项未执行；通用命令面板 `session.fork`/DialogFork 路径在 trial app 中没有挂载调用点。
- 分支：`exp/m11-a3-trial`（trial merge `0f9721858` + `844458da4`）；工作树 `/tmp/octo-m11-a3`。
- 方法：headless Chrome 159 + CDP `127.0.0.1:9222`；trial app dev `http://localhost:4444`；trial backend `http://127.0.0.1:4096`（`OPENCODE_RUNTIME=in-tree`）；隔离 `XDG_*` 到 `/tmp/octo-a6/*`；本地 mock provider `mock/mock-model`（9999）用于模型状态与一次成功对话。
- 截图目录：`docs/goal/deepseek-harness-migration/m11/evidence/a6/`。

## 1. 实测结果

| 模块 | 走查步骤 | 结果 | 证据 |
| --- | --- | --- | --- |
| 模型状态 | 打开模型选择器 → 展开模型列表 → hover 状态圆点 → 点「刷新」 | **通过**：`data-slot="model-status-dot"` 为 `data-availability="available"`，title「可用 · 最近检测成功 · 暂无性能样本」；Tooltip 显示 provider/model、支持文本、不支持推理、上下文 128,000；刷新按钮 `aria-label="刷新模型状态"` 点击后 model-status sequence/checkedAt 更新；SSE 捕获 `model.status.check.started` ×4、`model.status.check.completed` ×4、`model.status.snapshot` ×4 | `evidence/a6/model-status-tooltip.png`；`/tmp/octo-a6/sse.log` |
| Memory | 侧栏「记忆」→ 新增记忆 → 保存 → 搜索 | **通过**：弹窗「记忆全景」打开；新增表单标题/内容/类型/范围/关联对话可用；保存「A6 UI 记忆测试」后表格出现「用户上传 / 已保存」；搜索「不存在」显示「没有匹配的记忆」 | `evidence/a6/memory-saved.png`、`evidence/a6/memory-search.png` |
| Design 会话/分享 | 新建对话 → 发送 `hello again`（mock 流式）→ 右键会话 | **部分通过**：会话创建成功；mock 回复 `mock` 完成（无错误）；会话右键菜单含「重命名 / 置顶 / 分享 / 删除 / 移动到分组」；**fork/接续自 UI 通过**（见下一行；make 页「在新对话中继续」调用 `session.fork` 创建分支）；通用命令面板 `mod+shift+p`/`mod+k` 在 headless 仍未打开，`/fork` 不在本地斜杠菜单；`fork.test.ts` 10/0 为单测证据 | `evidence/a6/session-context-menu.png` |
| Design fork / 「接续自」 | 点击消息操作「在新对话中继续」（aria-label） | **通过**：make 页 `handleBranchToMessage` 调 `sdk.client.session.fork`，创建新会话 `ses_d6c3e470effeMbdaGfl6AKdc9h`（标题「分支·mock」），页面显示「接续自」并引用原会话；原会话消息可见 | `evidence/a6/continue-in-new-chat.png` |
| Design 命令/斜杠 | 在 Design 组合器输入 `/` | **部分通过**：本地斜杠菜单打开，显示「命令 / Esc 关闭 / `/preview`（预览本地 HTML 文件或 URL）」；全局命令面板快捷键在 headless 仍未打开，`/fork` 未出现在本地斜杠菜单 | `evidence/a6/slash-preview.png` |
| 资产 | 侧栏「资产库」 | **入口通过**：显示「平台资产 / 产品资产」「该分类下暂无资产」；无资产可做预览 | `evidence/a6/assets.png` |
| 定时任务 | 侧栏「定时任务」→ 手动创建 | **通过**：页面含「手动创建 / 在对话中创建 / 已配置 / 执行历史」；手动创建弹窗含任务名称、计划时间（周一至周日）、结果发送至、执行会话、模型选择、提示词、取消/保存；模板两条 | `evidence/a6/schedule-create.png` |
| Insight | 模块切换 → Insight | **通过**：显示「Octo Insight / AI辅助用户洞察研究」与需求输入框 | `evidence/a6/insight.png` |
| Studio | 模块切换 → Studio → 画布 → 新建画布 → 退出 | **通过**：Studio 加载；对话/画布切换；新建画布显示「未命名画布 / 双击画布开启创作 / 100%」；退出画布正常。DSH board FK 属 D-R165-1（用户明确不做） | `evidence/a6/studio-board.png` |
| 个人助手/云同步 | 设置 → 云同步&推送 | **通过（默认关闭）**：`云同步&Welink推送` 开关 `role=switch aria-checked="false"`；隐私/合规结论待单独确认 | `evidence/a6/settings-cloud.png` |
| Desktop 专项 | 视频 / 目录授权 / 窗口安全 | **未执行**：本次为 headless Web（非 Electron）；原生目录选择器与 `get-mac-address` 不可用；Web 下通过 server project 预填目录 | 见 §3 |

## 2. 走查中的非产品问题

- 首轮 mock provider 返回非流式 JSON，应用报 `Response stream ended without a finish reason.`；把 mock 改为 OpenAI 兼容 SSE 后同一会话消息正常完成。属测试替身问题，不是产品回归。
- Web 模式没有 `platform.openDirectoryPickerDialog`，因此首次 onboarding 的「选择文件夹」无法点选；本次通过隔离后端 project + 本地 `server.lastProject` 预填目录完成 onboarding。**原生目录选择器仍需 Desktop 实测**。
- 首次以 `/tmp/octo-a6/workspace` 预填 project 时，后端把目录解析为 `/private/tmp/octo-a6/workspace`，会话列表为空；改用 realpath 后会话与消息正常加载。属走查环境路径口径，不是产品回归。
- make 页的「在新对话中继续」不是独立于 fork 的第二套实现：源码注释与 `handleBranchToMessage` 都指向 `session.fork` 分支；新建会话标题「分支·mock」与「接续自」引用一致。通用 `useSessionCommands` 的 `DialogFork` 是另一条未挂载的命令面板路径。

## 3. 未执行 / 待补

- Design 通用命令面板 `session.fork`/`DialogFork` 路径：`useSessionCommands` 在 trial app 中没有调用点（`/make/:id` 不消费），命令面板 `mod+shift+p`/`mod+k` 在 headless 也未打开；可触达的 make 页 fork/接续自已通过（第二百三十七批）。本地斜杠 `/preview` 已打开；`/fork` 未出现在本地斜杠菜单。
- 资产**预览**：当前资产库为空，未走预览链路。
- **Desktop 专项**：视频、目录授权、窗口安全（`webSecurity:true`/无 `webviewTag`/IPC 守卫）需 Electron 实机；本次 Web 走查不覆盖。
- 真实 provider 下的模型状态（本次为 mock provider）；`model.status.*` 的 DSH 真实采集由 A-5 runtime 全量与 B-10 观察覆盖，UI 真实 provider 仍待补。

## 4. 回归结论

- 已走查模块未发现 P0 回归；未发现需要登记的新 P0。
- 未完成项按上节标注「未执行」，不宣称 A-6 完成；可触达的 fork/接续自 UI 已通过，资产预览与 Desktop 专项仍待。
