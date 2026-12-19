# D12 终端面板「接通」实施计划（用户裁决 ①，2026-12-19）

- 裁决：**D12 = ① 接通**（不删自有产品面）
- 本批（第一百三十批）完成**现状复核**，未改代码（避免与正在进行的 M10-C-1 app 改动冲突）

## 1. 现状复核（实读）

| 层 | 现状 | 结论 |
| --- | --- | --- |
| **宿主 PTY** | `packages/opencode/src/pty/*`（`index` / `input` / `pty.bun` / `pty.node` / `pty` / `schema`）齐全；`PtyRoutes` **已挂载**于 `/pty`（`server/routes/instance/index.ts:229`） | ✅ 后端就绪（含 ticket + origin 校验） |
| **前端面板** | `packages/app/octoapp/pages/session/terminal-panel.tsx` 的 `TerminalPanel` **完整实现**（标签页、拖拽排序、尺寸、快捷键 `terminal.toggle` / `terminal.new`、`useTerminal` / `useLayout` 的 `terminal` 条目） | ✅ 前端就位 |
| **接线** | **`TerminalPanel` 没有被任何文件引用**（`grep` 除自身外 0 命中） | ❌ **未接通——这就是 D12① 要做的** |
| **DSH 侧** | 0.3 的 `dsh-base` / `dsh-sdk-app` **都没有 terminal 行**；0.3 提供 `dsh-terminal` / `dsh-terminal-panel` / `dsh-api-terminal-controller` / `dsh-tool-terminal` / `dsh-terminal-bash` / `dsh-client-ui-sidebar-terminal` / `dsh-experimental-terminal-bundle` | **我们不需要它们**（见 §3） |

## 2. 「接通」需要做什么

1. 在会话布局中**挂载 `TerminalPanel`**（`pages/session/` 的布局容器），并确保：
   - `useTerminal` 上下文、`terminalWebSocketURL`、`/pty` 路由的 **ticket + origin** 校验链路可用；
   - 快捷键 `terminal.toggle` / `terminal.new` 与 `context/layout.tsx` 的 `terminal` 条目生效；
2. 验证**不回归**：会话页其余功能、提交收据终局（M10-0-5）等不受影响；
3. **实机验证 BLOCKED**（本环境无 GUI）：面板打开/新建/关闭/拖拽/尺寸/断线重连均需实机确认。

## 3. 新决策点 **D12-1**：是否额外挂 DSH 的终端包

**事实**：接通我们自己的面板**不需要**任何 DSH 终端包（宿主 `/pty` + 前端面板都是自有实现）。
DSH 侧可选包中，**`dsh-tool-terminal` 是模型可见的终端工具**（0.3 另有 `node-pty`）。

| 选项 | 说明 | 建议 |
| --- | --- | --- |
| **① 不挂任何 DSH 终端包**（只用自有 `/pty` + 面板） | 模型侧不变（已有 `bash`）；不新增模型可见的持久终端工具 | **①（建议）** |
| ② 挂 `dsh-api-terminal-controller` + `dsh-terminal`（不含 `tool-terminal`） | 引入 DSH 的终端宿主，与自有 `/pty` **功能重叠**（有双实现风险） | 不建议 |
| ③ 全部挂载（含 `dsh-tool-terminal`） | **模型获得持久终端工具**——扩大攻击面，与 M10-B-6 关掉 `tool-cordis`（模型可见 `cordis_inspect`）的**口径相反** | **不建议** |

**建议 ①**：接通自有面板即可；不引入 DSH 终端包，尤其**不挂模型可见的 `dsh-tool-terminal`**。

## 4. 未执行 / 顺序

- **本批未改代码**：`packages/app` 当前有 M10-C-1 的并行改动，**D12① 实施需等其落地后进行**，避免冲突；
- **实机 GUI 验收 BLOCKED**（本环境无 GUI）；
- 实施时按纪律：**先写复现测试确认红**（例如「会话页应渲染终端面板入口」当前为红）→ 修 → 跑 `packages/app` 全量
  （基线 **2044 pass / 278 fail / 3 errors**，失败数不得增加）。
