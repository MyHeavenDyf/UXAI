# M10 阶段报告：G1（底座合入闸门）相关阶段

- 日期：2026-12-18（第二十一批）　分支：`exp/harness-base-switch`
- SHA：**最新实现类提交 `036b42c11`**（第六批，CORS/preset 漂移/SDK/AT-05·08）；其后至本报告为止均为 `docs(M10)` / `ci(M10)` 提交
  （产品代码零改动，最新为 `57ba8432b`）——**以 `git log -1` 为准**
- 基线：`02bd77c9c`（M9 第十四轮）　远端：`origin/exp/harness-base-switch` **仍指向基线**（24 个 M10 提交全部未推送）
- 范围：M10-0、M10-A、M10-D、M10-C（非去重条目）、M10-I（I-1…I-3）——即任务书 §2 中与 **G1** 相关的阶段
- 结论：**G1 的代码与自动化侧已达成；G1 尚不能宣布通过**，缺口是 ① `UI_PARITY.md` 实机验收（环境 BLOCKED）② 两条待裁决的测试口径（UI fallback ×5、CORS 两栈）③ 8h soak 进行中。

## 1. 逐项完成情况

### M10-0（8 条）— 全部完成

| 条目 | 状态 | 报告 |
| --- | --- | --- |
| 0-1 删除保护四态 | ✅（跨宿主真租约 BLOCKED，AT-21 真实双宿主未跑） | `M10-0-1_M10-0-2.md` |
| 0-2 重叠停止闸门令牌 | ✅ | 同上 |
| 0-3 推理档位（+ 0-3b 集成） | ✅ | `M10-0-3.md`、`M10-0-3b.md` |
| 0-4 `/experimental/runtime` 守卫（两后端） | ✅ | `M10-0-4.md` |
| 0-5 提交收据终局 | ✅（`needs-operator` 纯前端） | `M10-0-5.md` |
| 0-6 会话加载失败可见 | ✅（insight 侧；`pages/make` 未接入） | `M10-0-6.md` |
| 0-7 历史迁移产品化（CLI） | ✅（+ `--remigrate`） | `M10-0-7.md`、`M10-migrate-restart.md`、`M10-migrate-remigrate.md` |
| 0-8 M9-38 补做与补登 | ✅ | `M10-0-8.md` |

### M10-A（10 条）— 全部完成（A-9 部分）

A-1…A-8、A-10 ✅；**A-9 部分**（R-103 关闭；R-101 有真实崩溃证据但 `exec.callId` 未转发 → 无幂等键，R-119 / D-13）。
报告：`M10-A-1_M10-A-3.md`、`M10-A-2_M10-A-5.md`、`M10-A-4_M10-A-8.md`、`M10-A-6_M10-A-7.md`、`M10-A-9.md`、`M10-A-10.md`。

### M10-D（10 条）— 9 条完成，1 条待裁决

D-1…D-7、D-9（含服务端 `Last-Event-ID`）、D-10 ✅；**D-8 终端面板待裁决（D12）**。
报告：`M10-D-1_D-2_D-4.md`、`M10-D-3_D-5_D-7.md`、`M10-D-6_D-8_D-10.md`、`M10-D-9.md`、`M10-D-9-server.md`。

### M10-C（6 条）— 非去重条目完成

C-2 ✅、C-5 ✅、C-6 ✅（`exposed` 宿主声明未接线，R-143）、C-3 部分（preset 漂移已接线；MCP OAuth / cwd 切换 / 会话搜索**明确不做**）；
**C-1 推迟到 G3 之后**、**C-4 去重受 G3 约束**。报告：`M10-C-1.md`、`M10-C-2.md`、`M10-C-3_C-6.md`、`M10-C-3-drift.md`、`M10-C-5.md`、`M10-CORS.md`。

### M10-I（5 条）— 3 条完成，2 条预案

I-1 ✅（283/195 → 轮内 dev 前进后重算 284/209，脚本 + 台账）、I-2 ✅（`UI_PARITY.md`，**实机验收 BLOCKED**）、I-3 ✅（R-88 五点建议）；
**I-4 / I-5 仅预案**（`M10-I-4_M10-I-5.md`，未集成任何 dev 代码）。

### M10-J（6 条）— 部分

J-4 ✅、J-5 ✅、J-6 ✅；J-2 分项复测 ✅、**8h soak 进行中**；J-1 部分（`--dir` 打包通过，DMG 方案已备）；J-3 BLOCKED（需授权脱敏副本）。

## 2. 实际测试命令与结果（最新全量，第六批；此后各批均为零产品代码改动）

```bash
# packages/opencode（真实 DSH 0.2.2-rc.5 + .tmp/node24，固定二进制 bun 1.3.13）
OCTO_DSH_BIN=$PWD/../../.tmp/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js \
OCTO_NODE_BIN=$PWD/../../.tmp/node24 OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 \
  <bun 1.3.13> test test/runtime --timeout 300000
```

| 套件 | 本分支 | 干净基线 `02bd77c9c` | 退出码 |
| --- | --- | --- | --- |
| `test/runtime`（真实 DSH） | **636 pass / 9 skip / 0 fail**（645 / 93 文件） | 504 / 9 / 0 | 0 |
| `test/server` | **314 pass / 1 todo / 5 fail**（仅 UI fallback ×5） | 288 / 1 / 10 | 1 |
| `packages/app` 全量 `./octoapp` | **2041 pass / 278 fail / 3 errors**（2319 / 216） | 1913 / 278 / 3 | 1 |
| `packages/desktop` | **241 pass / 0 fail** | 241 / 0 | 0 |
| `bun typecheck`（opencode / app / desktop / sdk-js） | 全通过 | — | 0 |
| 打包 `--dir` + `verify-packaged-runtime` | `PACKAGED_RUNTIME {node 24.22.3, dsh 0.2.2-rc.5, healthOk true, ok true}` | — | 0 |
| 四向核对 `scripts/m10-fourway-check.py`（10 类检查） | 全绿 | — | 0 |

**口径提醒**：两组 runtime 套件覆盖重叠，数字不得相加；真实 DSH（stub provider）**不能替代**真实 provider 与桌面端用户路径验收；`test/server` 的 5 条与 app 的 278 条为**既有基线失败**（逐条失败名比对无新增）。

## 3. G1 判据逐条核对（任务书 §2）

| G1 组成 | 状态 | 说明 |
| --- | --- | --- |
| M10-0 完成 | ✅ | 8 条全部先红后绿并单独签收 |
| M10-A 完成 | ✅（A-9 部分） | P1 全部有修复或可复查反证；R-101/R-103 有真实崩溃证据 |
| M10-C / M10-D 中**标记为合入相关**的条目完成 | ⚠️ 部分 | C-1 推迟（组合增强，非错误行为）、C-4 受 G3、D-8 待裁决 |
| M10-I 的 `UI_PARITY.md` 完成且**无 P0 回归** | ⚠️ 部分 | 文档完成；**实机验收环境 BLOCKED**（无 GUI / 无浏览器自动化）→ 目前只有静态 + 自动化证据（R-153） |

## 4. 遗留风险（摘要，详见 `RISK_REGISTER.md` R-101…R-153）

- **R-115（高）**：DSH 0.3 每会话挂 agent preset → 升级阻断项（**D-12 待裁决**）。
- R-119：`exec.callId` 未转发 → 副作用工具无幂等键。
- R-137 / R-146：已迁移旧会话不自愈（需 `--remigrate`）；重迁有损、需应用关闭后运行。
- R-142 / R-150：CORS 两栈预检口径不一致（legacy Hono 栈回显任意头）。
- R-143：`/capabilities` 的 `exposed` 宿主未声明（恒 false，fail-closed）。
- R-151：`plans` 1000 上界与 AT-08（>10000）冲突。
- R-153：`UI_PARITY` 实机验收环境 BLOCKED。

## 5. 下一步

1. **等 8h soak 结束**（**UTC 20:47Z**；本地次日 04:47——第九十批更正，原写 04:47Z 为本地时间误标）→ `soak-acceptance.mjs --footprint /tmp/soak-m10-r7c-footprint.tsv --log /tmp/soak-m10-r7.log --required-hours 7` → 更新 R-56 / R-94；
2. 清理打包验证遗留的桌面 app 进程；按 `M10-J-1_dmg-plan.md` 重试 DMG；
3. **D-12 裁决后**立即执行 `M10-B-2_plan.md`（14 个调用点已盘清）→ AT-24 spike → **M10-0/M10-A 的 AT 在 0.3 上重跑** → G3 → M10-C-1 / C-4 → M10-E…H；
4. 若用户接受「静态 + 自动化」的 UI_PARITY 证据，G1 可在 soak 结束后收口；否则需具备 GUI 的环境补实机走查。
