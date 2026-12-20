# M11-0-6 D12① 终端面板接通

- 日期：2026-12-19（第一百四十二批）；2026-12-20 刷新（第二百四十一、二百四十三、二百四十四、二百四十五批）
- 依据：D12①（接通）/ D12-1①（不挂任何 DSH 终端包）；`m10/M10-D12_plan.md`
- 代码：
  - `packages/app/octoapp/context/terminal.tsx`
  - `packages/app/octoapp/pages/session/terminal-panel.tsx`
  - `packages/app/octoapp/pages/session/use-terminal-commands.tsx`（新）
  - `packages/app/octoapp/components/terminal-toggle-button.tsx`（新）
  - `packages/app/octoapp/pages/make/index.tsx`
  - `packages/app/octoapp/pages/insight/index.tsx`
  - `packages/app/octoapp/pages/insight/components/conversation-header.tsx`
  - `packages/opencode/src/server/routes/instance/index.ts`（第二百四十三批 CORS）
  - `packages/opencode/src/server/routes/instance/httpapi/server.ts`（第二百四十三批 CORS）
  - `packages/opencode/test/server/httpapi-cors.test.ts`（第二百四十三批）

## 实现

1. **Provider**：`TerminalProvider` 挂在 `/make` 与 `/insight` 页面级 `SDKProvider` 内（`TerminalProvider` 依赖 `useSDK`，故不能直接挂到 `octo.tsx` 的全局链；已记录为任务书措辞的实现适配）。
2. **目录来源**：`/make/:id` 与 `/insight/:id` 没有 `:dir` 路由参数，`TerminalProvider` 与 `TerminalPanel` 改用 `params.dir || sdk.directory`，保证终端按当前项目目录工作、handoff 生效。
3. **面板**：两个会话页的会话列底部渲染 `<TerminalPanel />`（高度 0 收起，不占布局）。
4. **入口**：`/make` header 与 `/insight` `ConversationHeader` 各加一个可见的终端按钮（`TerminalToggleButton`）。
5. **命令**：`useTerminalCommands` 注册 `terminal.toggle`（Ctrl+Backquote）与 `terminal.new`（Ctrl+Alt+T）；桌面菜单 `terminal.toggle` 通过 `command.trigger` 命中。
6. **不挂 DSH 终端包**：未引入 `dsh-terminal*` / `dsh-tool-terminal`（D12-1①）。
7. `/pty` ticket + origin 链路：`connectToken` → `x-opencode-ticket` → WebSocket；断线重连沿用 `retry`。**第二百四十三批**修复跨源预检：两套 CORS 栈的静态 `allowHeaders` 补上 `x-opencode-ticket`（未放宽 origin 白名单、未使用 `*`）；否则 dev/跨源渲染器的 `connect-token` 请求被预检拒绝，终端空白。

## 测试

- `packages/app`：`terminal-wiring.test.ts` **5 pass / 0 fail**；`terminal-panel.test.ts` **3 pass / 0 fail**。
- `packages/opencode`：`test/pty/ticket.test.ts` + `test/server/httpapi-pty.test.ts` **9 pass / 0 fail**。
- `packages/opencode`（第二百四十三批）：`httpapi-cors.test.ts` + `httpapi-listen.test.ts` + `test/pty/ticket.test.ts` **15 pass / 0 fail**；`httpapi-cors` 的静态 allowHeaders 精确断言已包含 `x-opencode-ticket`，且仍拒绝未白名单头/不使用 `*`。
- server 全量复验（第二百四十四批，code `409c02a2d`）：DSH 0.3 **312/1/10**、in-tree **317/1/5**；失败仍为已知类别，无新增；细节见 `M11-0-14_rerun.md` §7。
- `bun typecheck`（packages/app）→ exit 0。
- `bun typecheck`（packages/opencode，第二百四十三批）→ exit 0。

## 遗留

- **AT-25 GUI**：第二百四十三批已在 clean G2 app + DSH 0.3 backend + headless CDP 验证打开/新建/关闭/拖拽/尺寸/断线重连；打包后的 Electron 复验仍归 M11-0-14。
- 主进程无改动，但渲染进程改动仍需打包后验证。

## GUI 走查（第二百四十一批，进行中）

- 环境：clean G2 app + 真实 DSH 0.3 backend；会话 `ses_d6c3076b3ffeFICRFFkTPVqOmG`。
- 点击 `/make` header 的 `Toggle terminal` 后，`Terminal 1` 面板打开，存在终端输入 `textarea[aria-label="Terminal input"]`；截图 `evidence/m11-0-14/terminal-panel.png`。
- 面板内聚焦输入 `echo d12-terminal-ok` 并回车后，无可见 shell 提示/输出；面板保持空白，`xterm` 节点未出现。
- 当时不能判定 AT-25 通过；第二百四十三批已定位为 CORS 预检拒绝 `x-opencode-ticket`，修复后见下节。

## GUI 走查（第二百四十三批，AT-25 通过）

- **根因**：`connect-token` 请求携带 `x-opencode-ticket`，预检响应未允许该头；浏览器报 `Request header field x-opencode-ticket is not allowed by Access-Control-Allow-Headers in preflight response`，终端因此无 shell 输出。证据 `evidence/m11-0-6/cors-error-before-fix.txt`、`terminal-before-fix.png`。
- **修复**：Hono 与 Effect HttpApi 两套 CORS 静态 allowHeaders 都加入 `x-opencode-ticket`；origin 白名单不变；`httpapi-cors` 测试的精确静态列表与请求头断言同步更新。
- **GUI（clean G2 app + DSH 0.3 backend + headless CDP）**：
  - 打开：`Toggle terminal` 后 `Terminal 1` 出现并显示 shell 提示；`echo d12-terminal-ok` 输出 `d12-terminal-ok`（`terminal-live-command.png`）。
  - 新建/关闭：`New terminal` 创建新 tab；`Close terminal` 关闭当前 tab（`terminal-new-close.png`）。
  - 拖拽：两个终端 tab 从 `[Terminal 2, Terminal 1]` 拖拽后变为 `[Terminal 1, Terminal 2]`（`terminal-dragged.png`）。
  - 尺寸：拖拽 terminal resize handle，手柄 y 从 529 变为 429，面板增加 100px（`terminal-resized.png`）。
  - 断线重连：对 `/pty/.../connect` WebSocket 执行 `close(4001)` 后，客户端用新 ticket 重连同一 PTY（新 socket，cursor 231）；`echo d12-reconnect-ok` 输出 `d12-reconnect-ok`（`terminal-reconnect.png`）。
- 主机 `~/.zshrc` 第 18 行有既有 parse error（非产品问题），不影响 shell 提示与命令执行。
- **AT-25 结论**：clean G2 app + DSH 0.3 下通过；打包后 Electron 复验仍待 M11-0-14。

## Insight 终端复验（第二百四十五批）

- `/insight/ses_d6c3076b3ffeFICRFFkTPVqOmG` 头部的可见 `Toggle terminal` 按钮打开 `Terminal 1`；`echo d12-insight-open-ok` 输出 `d12-insight-open-ok`（`evidence/m11-0-6/terminal-insight.png`）。D12 在两个目标会话页均可打开并有 shell。
- headless 下用 CDP 发送 Ctrl+Backquote 未打开终端（面板保持收起）；随后按钮可打开。`terminal.toggle` / `terminal.new` 的注册仍由 `terminal-wiring.test.ts` 覆盖；桌面菜单/真实键盘快捷键仍需 Electron 实机复验。
