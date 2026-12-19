# GUI 自测（用户授权「本机环境自测就行」，第一百三十四批）

- 日期：2026-12-19　方式：**Chrome DevTools Protocol**（`http://127.0.0.1:9222`），绕过系统截图权限
- 被测对象：`packages/desktop/dist/mac-arm64/Octo Agent Dev.app`（**dev 渠道**：主进程来自打包产物，
  **renderer 来自 `http://localhost:5173`（electron-vite dev server，实时反映工作树）**）
- 截图留档：`/tmp/octo-gui.png`（733 KB，4060×1902）

## 1. 可行性结论：**GUI 验证不再是 BLOCKED**

- `open -a` 启动成功，Electron 主进程监听 `127.0.0.1:9222`（CDP）与 `127.0.0.1:51856`；
- 系统级 `screencapture` **失败**（`could not create image from display`，无屏幕录制权限），
  但 **CDP `Page.captureScreenshot` 成功** → 截图、DOM 读取、交互驱动都可行；
- CDP 目标：`page | Octo Agent | http://localhost:5173/index.html#/make/ses_…` 与
  `iframe | local://users/…/index.html?v=4`（**预览 iframe**）。

## 2. 观察结果

| 项 | 观察 | 结论 |
| --- | --- | --- |
| **首次启动 / 渲染** | 完整渲染：左侧项目与会话列表、中间会话、右侧预览、底部输入框（模型 **MiniMax-M4**） | ✅ **AT-13 首次启动达成**（实机） |
| **真实会话与工具面** | 会话内可见 **工具调用 / 执行命令 `ls -la && find . -maxdepth 3 …` / 写入 ×4 / 编辑 ×2 / 写入 charts.js / 文件操作** | ✅ 工具面与文件操作链路在工作 |
| **预览 iframe 沙箱** | `sandbox="allow-same-origin allow-scripts"` | ✅ **符合 D-SEC-4② 过渡口径**（自家 AI 未分享产物保留宽松）；严格分支（导入/外链）本次未触发 |
| **终端面板** | `hasTerminalPanel=false` | ✅ 与「D12① 未接通」一致 |
| **主进程安全改动** | **本包是 04:04Z 打包的旧产物**，**不含** D-SEC-1① / D-SEC-5① / D-SEC-6④ | ⚠️ **这三项的主进程改动必须重新打包后才能 GUI 验证** |
| **renderer 改动** | renderer 走 dev server，**实时反映工作树** | ✅ D-SEC-4①+② 与 M10-C-1 的前端改动可即时验证 |

## 3. 未做（避免改动用户数据）

- 未发送任何消息、未修改会话/项目、未打开导入/外链预览（严格沙箱分支未触发）；
- 未验证登录 token 写回（D-SEC-1① 面 H）、埋点（B）、S3 上传（C）、严格沙箱下 `local://` fetch（F）——
  **这四项需要重新打包（主进程改动）后用 CDP 回归**；
- 自测结束后**只关闭了我启动的 Electron 进程**；`bun run --cwd packages/desktop dev`（pid 56941，10:55 启动）
  是**用户自己的 dev 会话，未动**。

## 4. 对账本的影响

- 「GUI 环境 BLOCKED」**部分解除**：AT-13 首次启动已实机达成；UI_PARITY、D-SEC-2 端到端、
  D-SEC-1① 受影响面（B/C/F/H）**可在重新打包后用 CDP 回归**；
- **仍 BLOCKED**：需要**真实 provider** 的路径（AT-24 的真实 provider 部分）、Windows/WSL（`wslPath`、ZIP PowerShell）。
