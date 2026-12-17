# 合入 dev 的建议（**用户已明确：不合入**）

> **2026-12-17 用户决定：不要合入 dev。** 本轮**不执行任何合入与推送**，改动保留在本地分支
> `exp/harness-base-switch` 与 `exp/harness-integration`。
>
> 以下内容仅作为**质量状态记录**（说明改动已具备可合入的质量），保留供将来需要时参考；其中的
> 合入命令**不执行**。

## 1. 候选分支：`exp/harness-integration`

`exp/harness-integration` = `origin/dev`（合并于 `e1b9dbfeb`，双父 `442c8650c` + `e0b2600b4`）
+ 本轮全部改动。`exp/harness-base-switch` 是同一批改动但**不含 dev**，不适合直接合入 dev。

## 2. 已核实的事实（2026-12-17）

| 事实 | 证据 |
|---|---|
| `origin/dev` 的 tip 仍是 `e0b2600b4`（合并父之一），自集成以来未前进 | `git log --oneline -1 origin/dev` |
| `origin/dev` 是 `exp/harness-integration` 的祖先 | `git merge-base --is-ancestor origin/dev exp/harness-integration` → YES |
| 集成分支相对 dev 有 **224** 个提交 | `git rev-list --count origin/dev..exp/harness-integration` |
| **合并树无冲突** | `git merge-tree --write-tree origin/dev exp/harness-integration` → 退出 0，无 CONFLICT |
| 本轮改动在两个分支**逐字节一致**（`src/runtime` 仅 `model-bridge.ts` 不同，且该差异是 D-115 的集成决策：dev 的 model-status 采集点迁入模型桥） | `diff -rq packages/opencode/src/runtime …` |
| 两分支 `test/runtime` 均 332 pass / 0 fail | 本轮回归 |
| 两分支**仓库级 `bun typecheck` 12/12 通过**（opencode / app / desktop / sdk / console-function 等） | 合并前门禁 |

## 3. 若将来合入，需要先决定的事项

1. **性能代价**（`RELEASE_CHECKLIST.md` §12.3）：
   - 50k turns 恢复 RSS 582 MB，超旧基线（≤480 MB）约 21%；
   - 每 turn 固定开销 ~200 ms；新目录首条 ~1.8 s（冷启动 DSH 进程）；
   - 本地请求相对 in-tree 不满足「p95 不高于 dev 基线 20%」，绝对值每次 ≤165 ms。
2. **8 小时 soak 尚未完成**（AT06）：本轮只有 60 分钟证据（43,053 turn / 0 失败 / 287 次重启），
   8 小时 soak 正在运行。
3. **未验证项**：真实 provider 模型矩阵与 AT15（无凭据）、Windows 打包（无环境）、
   签名与公证、electron-builder 自带 DMG 步骤（已用 hdiutil 变通产出）。

## 4. 合入命令（**本轮不执行**）

```bash
git switch dev && git pull --ff-only origin dev
git merge --no-ff exp/harness-integration -m "merge: DSH 底座生产级替换（M0–M6）"
bun install && bun typecheck            # 根目录 turbo
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime --timeout 300000
```

CI 的 `dsh-runtime` job 会始终运行（缺省安装固定版本 DSH），不再因缺环境报绿。

## 5. 回滚

```bash
git revert -m 1 <merge-commit>          # 保留历史，撤销合入
```

运行期回滚见 `GRAY_RELEASE_ROLLBACK.md`：`OPENCODE_RUNTIME=in-tree` 即可切回旧循环，
DSH 会话数据与映射不被清理，切回 DSH 即恢复（本机已演练）。

## 6. 风险清单

| 风险 | 状态 |
|---|---|
| 合并冲突 | 已核实无冲突 |
| 性能代价 | 已知，需用户接受 |
| 内存代价 | DSH 子进程 460–808 MB |
| 安装包体积 | `.app` 1.8 GB（DSH 闭包 1.0 GB） |
| DMG 产物 | electron-builder 自带步骤失败，已用 hdiutil 变通 |
| 未覆盖场景 | 真实 provider、Windows、8h soak |
| 全量套件 | 本环境不稳定（并发负载），以 `test/runtime` 与定向套件为门禁 |
