# D-SEC-6④ 落地报告与**遗留面**（第一百三十三批）

来源：子代理 `sec-ipc`（未 commit / 未 push）。desktop 全量 **320 pass / 0 fail / 798 expect / 31 文件**，typecheck exit 0
（其基线为 **285/0/706/28**，即已含 `sec-win` 的改动）。

## 1. D-SEC-6-4①：当前工作区根（已落地）

**来源**：主进程**自己向本机 sidecar 查询** `GET {sidecarUrl}/project`（Basic 鉴权；server 端 DB「已打开项目」的 `worktree`），
由 `index.ts` 在 sidecar ready / 重启 / 退出时注入（与 `FastuiExport.setServerInfo` / `SkillRefresh` 同一模式）。
**不是**渲染进程每次调用传入的路径 ⇒ **渲染进程无法用一次 IPC 把任意目录变成允许根**。

⚠️ **关键调研结论**：主进程 cwd 在 macOS 被 `index.ts` chdir 到**家目录** ⇒ **不能用 cwd 当工作区根**（那等于放开 `~/.ssh`）。

**实现**：
- 新模块 `src/main/workspace-roots.ts`：`currentWorkspaceRoots()`（TTL 5s 缓存、3s 超时、**失败一律空表 = fail closed**）
  + `isPlausibleWorkspaceRoot`（必须绝对路径；**拒绝文件系统根、家目录本身及其祖先、常见系统目录**；必须真实存在且是目录）；
- `ipc.ts` 的 `fileAccessRoots()` 增加这一类根；`authorizeIpcPath()` 把工作区根作为**相对路径解析基址**传入;
- `ipc-file-guard.ts` 的 `assertPathUnderRoot(path, roots, relativeBases=[])`：绝对路径口径不变；相对路径**按工作区根逐个解析**，
  解析结果**仍必须**通过同一套 `authorize`（字面根 + realpath 根），第一个通过者胜出，全不通过即拒绝。
- **动态纳入，不写入 `authorized-list-roots.json`**（避免把「曾经打开过的目录」永久写盘、避免重启残留）。

**仍然拒绝（证明没有放宽 6-1）**：W4 相对路径逃逸 `../../outside/victim.txt` → 拒；W5 工作区根之外的绝对路径 → 拒；
W6 sidecar 不可达 → 不新增任何根；W7 sidecar 报告家目录 / `/` / `/etc` 为工作区 → **不登记**（`~/.ssh/id_rsa`、`/etc/passwd` 仍拒）；
原 21 个场景（A1–A11 / B1–B3 / C1–C3 / D1–D3 / E1）**全部保持绿**，符号链接逃逸口径未动。

## 2. D-SEC-5①（已落地）

红：把 `ipc.ts` / `ipc-file-guard.ts` / `apps.ts` 临时还原到 HEAD 后跑同一套测试 → `ipc-file-security.test.ts` **28 pass / 7 fail**
（W1–W3、P1、P3、P4、P6）→ 绿：**35 pass / 0 fail**。

| 处理器 | 处置 | 未验证 |
| --- | --- | --- |
| `open-link`（R-161） | 协议白名单 `http:`/`https:`/`mailto:`；其余一律拒且**不调用 `shell.openExternal`** | ⚠️ **产品行为变化**：终端里的非 http(s)/mailto 链接（如本地路径）**不再打开** → **D-SEC-5-1** |
| `open-path`（R-161） | `app` 改**白名单**（18 项）；非白名单抛 `IpcProcessDenied` 且**不执行任何程序**；目标须绝对路径 | GUI 交互未验 |
| `wslPath`（R-160） | 去 shell 插值；用户输入只作**单个 argv 元素**；`-` 开头直接拒；纯函数 `wslpathArgs` | ⚠️ **Windows+WSL 实机 BLOCKED** |
| ZIP 导入 PowerShell（R-162） | **常量命令串 + 环境变量传参** + `-LiteralPath` | ⚠️ **Windows 分支 BLOCKED** |

## 3. **遗留面（未修，需单独立项）**

### 3.1 ⚠️ 7 个处理器把渲染进程可控目录**持久写入**已授权根登记表（→ **R-166**）

`copy-file-to-worktree` / `write-file-to-worktree` / `move-pending-upload-to-session` / `copy-file-to-session-uploads` /
`copy-file-to-project-dir` / `write-file-to-project-dir` / `git-command` 都调用
`authorizeWorkspaceRoot(<渲染进程给的 baseDir>)` ⇒ **渲染进程可控的目录会被持久写进 `authorized-list-roots.json`**。

这与 D-SEC-6① 的前提「登记表只由主进程原生对话框写入」**不符**，等于给渲染进程一条**持久提权**通道：
一次授权之后，后续任意文件读/写（`readFileBuffer` / `writeFileBuffer` 等）对该目录都被放行。

### 3.2 `list-directory` 未纳入「当前工作区根」

本次范围只针对 110 处 read/write 调用点；`list-directory` 仍是旧口径 ⇒ **文件 IPC 与目录列举口径不一致**。

## 4. 新决策点

| 编号 | 问题 | 建议 |
| --- | --- | --- |
| **D-SEC-5-1** | `open-link` 收紧后，**终端输出里的非 http(s)/mailto 链接（如本地路径）不再打开**——是否可接受？ | ① 接受（安全优先）；② 对**本地路径**单独放行 `file:`（**风险高**，等于恢复任意路径打开）；③ 改为「本地路径走 `open-path` 白名单」 |
| **D-SEC-6-5** | **R-166**：7 个处理器把渲染进程可控目录持久写入已授权根登记表 | **① 改为仅主进程原生对话框可登记**（与 D-SEC-6① 前提一致）；② 登记前校验目录确为当前工作区/会话工作区；③ 维持现状并登记风险 |
| **D-SEC-6-6** | `list-directory` 是否一并纳入「当前工作区根」（统一口径） | **① 一并纳入**（口径一致） |
