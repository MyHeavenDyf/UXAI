# M11-0-6 D12① 终端面板接通

- 日期：2026-12-19（第一百四十二批）；2026-12-20 刷新（第二百四十一批）
- 依据：D12①（接通）/ D12-1①（不挂任何 DSH 终端包）；`m10/M10-D12_plan.md`
- 代码：
  - `packages/app/octoapp/context/terminal.tsx`
  - `packages/app/octoapp/pages/session/terminal-panel.tsx`
  - `packages/app/octoapp/pages/session/use-terminal-commands.tsx`（新）
  - `packages/app/octoapp/components/terminal-toggle-button.tsx`（新）
  - `packages/app/octoapp/pages/make/index.tsx`
  - `packages/app/octoapp/pages/insight/index.tsx`
  - `packages/app/octoapp/pages/insight/components/conversation-header.tsx`

## 实现

1. **Provider**：`TerminalProvider` 挂在 `/make` 与 `/insight` 页面级 `SDKProvider` 内（`TerminalProvider` 依赖 `useSDK`，故不能直接挂到 `octo.tsx` 的全局链；已记录为任务书措辞的实现适配）。
2. **目录来源**：`/make/:id` 与 `/insight/:id` 没有 `:dir` 路由参数，`TerminalProvider` 与 `TerminalPanel` 改用 `params.dir || sdk.directory`，保证终端按当前项目目录工作、handoff 生效。
3. **面板**：两个会话页的会话列底部渲染 `<TerminalPanel />`（高度 0 收起，不占布局）。
4. **入口**：`/make` header 与 `/insight` `ConversationHeader` 各加一个可见的终端按钮（`TerminalToggleButton`）。
5. **命令**：`useTerminalCommands` 注册 `terminal.toggle`（ctrl+`）与 `terminal.new`（ctrl+alt+t）；桌面菜单 `terminal.toggle` 通过 `command.trigger` 命中。
6. **不挂 DSH 终端包**：未引入 `dsh-terminal*` / `dsh-tool-terminal`（D12-1①）。
7. `/pty` ticket + origin 链路沿用现有实现（`connectToken` → `x-opencode-ticket` → WebSocket）；断线重连沿用 `retry`。

## 测试

- `packages/app`：`terminal-wiring.test.ts` **5 pass / 0 fail**；`terminal-panel.test.ts` **3 pass / 0 fail**。
- `packages/opencode`：`test/pty/ticket.test.ts` + `test/server/httpapi-pty.test.ts` **9 pass / 0 fail**。
- `bun typecheck`（packages/app）→ exit 0。

## 遗留

- **GUI 实机（AT-25）未执行**：打开/新建/关闭/拖拽/尺寸/断线重连需重打包后验证（M11-0-14）。
- 主进程无改动，但渲染进程改动仍需打包后验证。

## GUI 走查（第二百四十一批，进行中）

- 环境：clean G2 app + 真实 DSH 0.3 backend；会话 `ses_d6c3076b3ffeFICRFFkTPVqOmG`。
- 点击 `/make` header 的 `Toggle terminal` 后，`Terminal 1` 面板打开，存在终端输入 `textarea[aria-label="Terminal input"]`；截图 `evidence/m11-0-14/terminal-panel.png`。
- 面板内聚焦输入 `echo d12-terminal-ok` 并回车后，无可见 shell 提示/输出；面板保持空白，`xterm` 节点未出现。
- 当前不能判定 AT-25 通过：可能为 DSH/headless 环境下的 PTY 渲染/连接问题，也可能为终端服务缺口；需在 in-tree/打包后或 Electron 实机复验打开/新建/关闭/拖拽/尺寸/断线重连。
- **AT-25 仍未通过；D12 GUI 打开路径仅部分执行。**
