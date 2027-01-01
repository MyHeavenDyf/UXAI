# OctoAgent DSH 本机 `test/runtime` 基线失败归因（2026-12-31）

- 分支：`exp/harness-base-switch`
- 环境：macOS 26.5 / arm64 / Bun 1.3.13（`bunx --bun bun@1.3.13`）/ **Node 24.23.0**（`.tmp/node24`）/ **DSH 0.4.0-rc.2**（`.tmp/dsh04`，npm 安装）
- 首次基线（修复前）：**887 pass / 34 skip / 27 fail**（948 用例 / 146 文件 / 814 秒）
- 第二次全量（修复后，但**运行期间我并发发起了一次 bunx 调用**，其缓存被写坏）：791 pass / 34 skip / 33 fail（858 用例）——**不可信**，见 §5
- **干净全量（修复后、无并发，npm 安装）：906 pass / 34 skip / 8 fail**（948 用例 / 752 秒）——比修复前少 19 个失败
- 修复过程实测：914 pass / 34 skip / 8 fail（956 用例 / 785 秒）
- **最终实测（pnpm 安装 + 全部修复 + `OCTO_TEST_DSH_PATH`）：920 pass / 34 skip / 2 fail**（956 用例 / 146 文件 / 820 秒）
- 修复轨迹：887 / 27 → 906 / 8 → 914 / 8 → 918 / 4 → **920 / 2**
- 与本轮改动的关系：对全部含失败的文件在**改动前**（`bc58036e6` 服务端源码）与 HEAD 各跑一次，**没有任何"仅 HEAD 失败"的用例** → 27 项均非本轮功能改动引入。

## 1. 本轮修复（两项，均已验证）

### 1.1 假 ctx 缺 `ctx.inject` —— 19 项同源

- **现象**：`TypeError: ctx.inject is not a function`，栈顶 `packages/octo-runtime/index.js:1055`。
- **根因**：`octo-runtime` 插件在 `apply(ctx)` 里调用 cordis 的动态注入 `ctx.inject(['systemPrompt'], …)`（M14 T1 的会话上下文），而 `m9-control-plane` / `m10-a7` / `m10-c6` / `m9-recovery` / `routes` 等套件用**只实现声明服务的假 ctx** 启动插件。
- **影响面**：19 条断言此前**根本没有被执行**——控制面 token 常量时间比较、请求体上限、能力暴露维度（`exposed`）、队列动作转发、10 万事件后的附件分页、`session/search` 转发、B17 桥凭据隔离、旧会话拒绝原生写入（该项另需 1.2）。
- **修复**：插件侧加能力判断（`typeof ctx.inject === 'function'` 才注入）；真实宿主 ctx 一定有 `inject`，产品行为不变。
- **验证**：受影响套件由 21 失败降为 **1 失败**（35 pass），`boundary-services` 守卫仍通过。

### 1.2 双栈"旧会话拒绝"顺序不一致 —— 4 项（+ 1.1 里"旧会话拒绝"那项的最终修复）

- **现象**：`routes` 的"M13 legacy sessions refuse native Goal/Team writes on both stacks"期望 409、实际 404；`m13-goal-lifecycle` 也有 `expect(create.status).toBe(409)` 失败。
- **根因**：Hono 路由**先判旧引擎再判归属**，httpapi handler **先判归属再判旧引擎**（4 处：teamTaskCreate / teamTaskUpdate / teamTaskEnabled / goalAction）。同一条旧会话写入在两边给出不同状态。
- **修复**：httpapi 4 处改为与 Hono 一致（旧引擎拒绝优先）。`engineForSession` 对未映射会话返回 `undefined`，不会把未知会话误判为旧引擎。
- **验证**：`routes` + `m13-goal-lifecycle` **13 pass / 0 fail**（`routes` 那项需要 1.1 与 1.2 两处修复才通过）。

## 2. 归因表

| 失败项（修复前） | 类别 | 用户影响 | 对应任务 | 处置 |
|---|---|---|---|---|
| M10-A-7 控制面 token 常量时间比较 / 请求体上限（3） | 测试基础设施（假 ctx） | 无（产品路径由真实 DSH 集成覆盖） | C22 诊断、C04 权限 | **已修**（1.1），断言恢复执行 |
| M10-C-6 能力暴露维度（5） | 测试基础设施（假 ctx） | 无；但正是 C01 依赖的 `exposed` 语义 | C01 | **已修**（1.1） |
| M10-C-3 `session/search` 转发（2） | 测试基础设施（假 ctx） | 无（该能力按既有决策不接线） | — | **已修**（1.1） |
| M13 队列动作转发 / 拒绝未知动作（2） | 测试基础设施（假 ctx） | 无 | C03 | **已修**（1.1） |
| M9-02 队列项移除（2） | 测试基础设施（假 ctx） | 无 | C03 | **已修**（1.1） |
| M9-16 畸形请求不崩宿主（2） | 测试基础设施（假 ctx） | 无 | C13 | **已修**（1.1） |
| M9-39 10 万事件后附件仍列出（1） | 测试基础设施（假 ctx） | 无 | C19 | **已修**（1.1） |
| B17 模型侧不得拿到 task-bridge 凭据（1） | 测试基础设施（假 ctx） | 无（安全断言恢复执行） | C22 | **已修**（1.1） |
| M13 旧会话拒绝原生写入（1） | **产品路径（双栈不一致）** | 旧会话写入在两栈状态不同（409/404） | C01、C13（引擎互斥） | **已修**（1.1 + 1.2） |
| M13 Goal 暂停 / 清除 / 普通 prompt 请求数 / 分叉（4） | 同上（409 断言） | 同上 | C06、C13 | **已修**（1.2） |
| M9-05 已受理 dispatch 的恢复与新世代（2） | **未归因** | 可能影响中断后恢复 | C13、C03 | 待排查 |
| plugin control plane vs 真实 DSH（1） | **未归因**（幂等 pending / verdict unconfirmed） | 可能影响提交收据对账 | C03 | 待排查 |
| M13 原生团队 H05（1） | **不稳定**（改动前后各失败一次） | 失败子任务与父停止后保留成功文件 | C11 | 需复跑确认 |

## 3. 最终实测的 2 项失败与下一步

**A. 稳定失败（单独运行也失败）—— 需排查**

1. ~~**M9-05（2 项，`m9-stop-and-route.test.ts`）**~~ **已修（用例过期）**：`continueRecoveredPlan` 对 **native 会话直接返回**（A09：原生会话有自己的 Goal 驱动，旧 TaskPlan 补偿不得为它入队续跑），而这两个用例用 `createRuntimeSession` 建的是 native 会话，期望"恢复/开新世代"与产品决策冲突。用例改为在恢复前把映射绑定为 **legacy 引擎**（`RuntimeSessionMap.upsert({ …, engine: "legacy" })`）后 **11 pass / 0 fail**——产品行为正确，是用例没跟上 A09。
2. **plugin control plane（`plugin-manager.integration.test.ts`）——环境依赖，已定位**：
   - 首轮失败是整套 `beforeAll` 崩：用例假定 DSH 是 **pnpm 安装**（从 `<dsh>/lib/bin.js` 往上找 `.pnpm` store），我最初用 npm 安装 → `ENOENT …/node_modules/.pnpm`。**改用 pnpm 重装**（`.tmp/dsh04p`，Node 24 驱动 pnpm）后套件可运行，`boundary-manifest` 仍 2 pass。
   - 剩余 4 项（安装本地 bundle 及其后续）失败在 `application: "failed"`：DSH 的插件管理器调用的 pnpm 跑在 **Node v20.20.2** 上（"This version of pnpm requires at least Node.js v22.13"），而它**不随我的 PATH 变化**（真实 Node 24 排在 PATH 最前、无 bunx 垫片时仍是 v20）。桌面端会把自己的 pnpm 路径作为参数传给 DSH 宿主，这个测试的 `AgentRuntime.start` 没有传。
   - 进一步定位：DSH 的插件路径是 `runPlugin(profile, args, packageManager)`——**包管理器由调用方（安装）提供**；桌面宿主会把自己内置的 pnpm 路径作为参数传给 DSH，而本测试用 `AgentRuntime.start({ dshBin, nodeBin, … })` 直接起 CLI，没有"安装自带包管理器"，于是落到本机 Node 20 的全局 pnpm。子进程 env 里的 `PATH` 确实继承自宿主（`process.ts` `baseEnv`），但仍解析到 v20，说明 DSH 侧解析不只看 PATH。
   - **最终根因**：该测试把 DSH 子进程的 `PATH` 写死为 `"/usr/local/bin:/usr/bin:/bin"`（为避开 `bunx --bun` 的 Bun node 垫片），所以插件管理器只能用系统 pnpm + 系统 Node；本机系统 Node 是 v20.20.2，而全局 pnpm 要求 ≥22.13。另一台机器的系统 Node 是 24，所以那边能过。
   - **修复（默认不变）**：该行改为 `process.env.OCTO_TEST_DSH_PATH ?? "/usr/local/bin:/usr/bin:/bin"`；本机用 `OCTO_TEST_DSH_PATH=<repo>/.tmp/bin:/usr/local/bin:/usr/bin:/bin`（`.tmp/bin/pnpm` 是用 Node 24 驱动 pnpm 的垫片）后 **9 pass / 0 fail**。
   - 结论：属**环境依赖**（与 V1.1 的"pnpm 寻址"已知依赖同源），不是产品缺陷；产品侧同样的依赖仍然存在（见记录 §24 的 C17 说明）。

**B. 全量运行才失败、单独运行通过 —— 顺序/时序敏感（最终实测的全部 4 项）**

3. **B17（1 项）**：模型侧不得拿到 task-bridge 凭据；首次基线里是 12.7 秒超时型失败，单独跑 `m9-recovery.test.ts` 时通过。
4. **M13 Goal 生命周期（3 项）**：暂停中生效 / 清除后不再自动续轮 / 普通 prompt 不多发请求；断言依赖模型请求计数与时序，单独跑 `m13-goal-lifecycle.integration.test.ts` 时 13 pass 全绿。
5. **H05（`m13-native-teams.integration.test.ts`）**：真实双子任务 + 父停止 + 文件保留；**最终实测通过**，前两次全量各失败一次——不稳定，不计入稳定失败。

**处置（用户裁决 2027-01-01）**：以上 2 项**记录在案为已知不稳定项，不再追查**；不调整测试运行顺序或进程隔离。理由与边界：

- B17 是安全性质断言，全量运行 5 次均失败、与相邻套件同跑通过；H05 多次运行结果不一致。两者都**未判定为产品缺陷**，也**未判定为通过**。
- 若后续在 CI 或其他机器上复现为稳定失败，应重新立项排查；本轮不以放宽断言或加超时掩盖。

排查方式（若将来重启）：保留完整日志、在同一提交上多次运行区分稳定与不稳定；必要时固定运行顺序或按文件隔离进程。

排查方式：单独复跑并保留完整日志；必要时在**同一条提交**上多次运行区分不稳定与稳定失败；涉及真实 DSH 的用例先确认是否受 Node 版本或 stub 模型时序影响。

## 4. 2027-01-01 最终基线（HEAD `6615b6b91`）

- **929 pass / 34 skip / 5 fail / 1 error**（968 用例 / 147 文件 / 1222 秒）。
- 5 项 = **B17**（记录在案）+ **4 项原生写入门禁回归**（`m13-a32-e2e`、`m13-a32-pause-edit`、`service.integration` 的 background entry 与 octo_insight；根因见实施记录 §37，属另一会话提交 `4b9c2dd11`）。
- 此前一次基线（922 / 11）多出的 6 项 `ConnectionRefused` 连环失败**本次未复现** → 属整文件运行时的间歇性连环失败，非稳定回归。
- 轨迹：887 / 27 → 906 / 8 → 914 / 8 → 918 / 4 → 920 / 2 → 925 / 5 → 922 / 11（间歇）→ **929 / 5**。

## 4. 口径

- 本文件只登记**本机**基线；历史 31 项（18 测试桩 + 13 产品路径）按 V1.1 附录 A 另行处置，两者不混用。
- 已修项不计入"遗留失败"；未归因项**既不算通过、也不算产品缺陷**，在结论里必须如实标注。

## 5. 第二次全量为何不可信（并发干扰）

- 我在第二次全量基线运行**期间**发起了另一条 `bunx` 命令（parity/守卫），两条 `bunx` 争用同一缓存目录，导致 `bun` 包安装失败（`Your package manager doesn't seem to support bun` → 之后 `could not determine executable to run for package bun`）。
- 该次运行因此少跑 90 个用例、并新增 25 项失败——**全部集中在需要派生子进程的套件**（崩溃窗口、多进程恢复、迁移 CLI、MCP stdio）。
- **验证**：清理 bunx 缓存后，在**无并发**条件下单独复跑这些套件——`fix-b18-mcp-bridge` + `m13-a09-a31-restart` + `migrate-cli` + `migrate-remigrate` + `m10-a7` 共 **19 pass / 0 fail**；`m10-receipt-crash` + `m8-dispatch-crash` + `h07-recovery` + `m3-recovery` + `m9-recovery` 共 **25 pass / 0 fail**。→ 新增失败是并发干扰，不是代码改动。
- 教训：全量基线运行期间**不得**再发起其他 `bunx`/测试命令。
