# R-163 的修复设计（13 个无/弱校验 IPC 处理器）——**设计稿，未实施**

- 日期：2026-12-18（第七十五批）　状态：**等 D-SEC-6 裁决**（是否修、修到什么程度）
- 依据：`m10/M10-SEC-6_ipc-file-primitives.md`（§1–§12 三轮筛查结论）、`m10/M10-SEC_sweep-summary.md` §6 处置顺序
- 目标：把「裁决后要做的事」变成可机械执行的清单，**本轮不改任何产品代码**

## 1. 现有可复用守卫

`packages/desktop/src/main/ipc-path-guards.ts`（第四十九批新增）已提供：

- `sanitizeSessionSegment(sessionId)` —— 会话段净化（拒绝 `..` / 分隔符 / 绝对路径）；
- `isSafePathSegment(segment)` —— 单段合法性（`theme` / `category` 之类）。

**缺一个通用能力**：`assertPathUnderRoot(resolved, roots)` —— 解析后路径必须落在**允许根**内（含 `realpath` 兜底，拒绝符号链接逃逸）。

## 2. 允许根的建议定义（与 `write-file` 现有白名单对齐）

| 根 | 来源 |
| --- | --- |
| 会话工作区 | `<worktree>/.octo/<sessionId>/{uploads,outputs,downloads}`（`sessionId` 走 `sanitizeSessionSegment`） |
| 应用临时区 | `<app temp>/octo` |
| 用户显式选择 | 由 `dialog.showOpenDialog` 返回、**并被记录为「本次会话允许根」**的目录（不落盘） |

## 3. 逐类修法

| 类别 | 处理器 | 建议修法 | 风险 |
| --- | --- | --- | --- |
| **A：无校验读写/复制/删除（9 个）** | `download-resource`、`copy-file-to`、`write-file-buffer`、`set-uploads-dir`、`read-file-buffer`、`stat-file`、`delete-file`、`rename-file`、`import-zip` | 入参路径 → `resolvePath` → `assertPathUnderRoot(resolved, 允许根)`；不通过即 `throw new Error("拒绝访问白名单外路径")` | 渲染侧现有调用可能依赖「任意路径」语义 → 需跑 `packages/desktop` 全量 + GUI 冒烟确认无回归 |
| **B：`write-file`（部分守卫）** | `write-file`（1044-1063） | 把「白名单外只要求目标已存在且为普通文件」改为**白名单外一律拒绝**（保留符号链接拒绝） | 最高危（任意已存在文件覆盖）；但改动可能打断「覆盖旧产物」的产品路径 → 需确认渲染侧是否依赖 |
| **C：存在性探测（2 个）** | `file-exists`（1135）、`dir-exists`（1144） | 二选一：① 改为只回答允许根内的路径；② 保留但**仅返回布尔**且要求根内（信息泄露最低） | 低（但会被用来做路径枚举） |
| **D：`add-skill`（1 个）** | `add-skill`（1457-1480） | `sourcePath` 必须来自 `dialog.showOpenDialog({ properties: ["openDirectory"] })`（主进程发起，不由渲染传路径）；目标名走 `isSafePathSegment(basename)`；复制后仍 `regenerateSkillConfig()` | 提示注入向量；需产品确认「安装 skill」的交互是否接受改为主进程选目录 |
| **E：进程调用类（R-160/161/162）** | `wsl-path`、`open-link`/`open-path`、ZIP 导入的 PowerShell 分支 | 属 D-SEC-5，单独处理（参数化调用 / 协议白名单） | 与本设计解耦 |

## 4. 建议分批与验证

1. **第一批（高危）**：B（`write-file`）+ A 的 9 个 → 每条**先写复现测试确认红**（构造白名单外路径，断言当前会成功、修复后拒绝）→ 修 → 跑 `packages/desktop` 全量（当前基线 **248 pass / 0 fail**）→ 一轮 GUI 冒烟；
2. **第二批**：C（探测）+ D（`add-skill`）→ 同样先红后绿；
3. **第三批**：E（R-160/161/162）按 D-SEC-5 处理。

## 5. 未决问题（需裁决）

- **D-SEC-6-1**：A/B 类是否接受「白名单外一律拒绝」（可能打断依赖任意路径的既有产品路径）？
- **D-SEC-6-2**：`add-skill` 是否接受把「渲染进程传路径」改为「主进程弹窗选目录」？
- **D-SEC-6-3**：是否需要保留一个**显式授权**通道（例如用户手动选择任意目录后本会话放行）？

## 6. 状态

**本设计未实施**；本轮未改任何产品代码。四向核对 exit 0。
