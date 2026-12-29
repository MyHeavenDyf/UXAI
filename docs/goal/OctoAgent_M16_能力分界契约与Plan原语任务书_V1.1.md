# OctoAgent M16 能力分界契约与 Plan 原语任务书

**V1.1 · 2026-12-28 · DSH 零改动约束下的能力分界收口(边界宪章 + Plan 原语 + legacy 冻结 + 事件面原生化)**

| 项目 | 约定 |
|---|---|
| 分支 | MyHeavenDyf/UXAI · `exp/harness-base-switch` |
| 评审基线 | [0a5bd3334](https://github.com/MyHeavenDyf/UXAI/commit/0a5bd3334) · DSH 0.3.0-rc.2(pristine npm 安装) |
| 适用范围 | `packages/opencode/src/runtime/`(host 侧隔离层)、`packages/octo-*`(DSH 侧隔离层插件)、Make/Insight 的计划审阅消费层、`docs/goal/deepseek-harness-migration/CONTRACTS/` |
| 使用方式 | 替代 V1.0。V1.1 织入用户裁决:**不改 DSH 任何代码,只修改隔离层**;其余 T 编号沿用 |
| 明确排除 | 修改 `@deepseek-ai/*` 安装目录任何文件;fork/源码级 patch DSH;对 `@deepseek-ai/dsh` 的静态 import;迁移模型调用进 DSH(D1);删除 legacy 引擎(T2 只冻结);为 Workflow 面板加启停控件 |

**验收目标**　七项核心能力在代码与文档中呈现同一分界;**隔离层成为 DSH 的唯一接触面且可审计**;Plan Mode 具备原生审阅/修改/批准路径;legacy 路径冻结后不再增长;任务板事件从轮询改为事件驱动。DSH 升级 = 换包 + 跑矩阵,不出现任何"先改 DSH 再说"的路径。

## 0.5 边界宪章(本版新增,所有任务的前置约束)

### 定义

- **DSH**:`@deepseek-ai/dsh` pristine npm 安装(独立目录,如 `~/octo-dsh-runtime`),黑盒,升级即换包。
- **隔离层**:全部为我们自己的代码,分两侧——
  - host 侧:`packages/opencode/src/runtime/`(61 模块;spawn 子进程 + 协议 + 投影 + 状态机);
  - DSH 侧:`packages/octo-*`(7 个插件包,经 profile symlink 挂进 DSH 进程)。

### 允许的四个公开面(隔离层接触 DSH 的全部方式)

| # | 公开面 | 现有使用 |
|---|---|---|
| ① | stdio JSON-RPC(SDK 协议,8 个 client→server 方法) | `transport.ts` |
| ② | Profile 组合:`profile.yaml` + `cordis.patch.yml` 行(DSH 官方配置机制,patch 的是**插件配置**,不是源码) | `profile.ts` / `profile-merge.ts` |
| ③ | 插件注入:cordis `inject`/`ctx.get(...)` 声明的服务(插件 API 是公开扩展机制) | `octo-runtime` 的 `inject = ['sessionController','sessions','sessionPersistence']` + `ctx.get('agentTeams'/'goals'/'jobs'/'subagents'/'agents'/'pluginManager'/'pluginMarket')` |
| ④ | 自有回环控制面:`octo-runtime` 在 DSH 进程内提供的 loopback HTTP + SSE(D-025) | `control.ts` |

### 禁止清单(违规即整改,无豁免)

1. 修改 DSH 安装目录(`node_modules/@deepseek-ai/**`、其 storages/profiles 的数据文件除外——数据经其 API 产生)任何文件;
2. fork DSH、patch-package、源码级替换;
3. 隔离层(host 侧与 octo-*)对 `@deepseek-ai/dsh` 的**静态 import**;JSDoc 类型引用仅允许 `@deepseek-ai/cordis` 的公开 `Context` 类型;
4. 绕过 DSH API 直写其 storages/session 日志;
5. 依赖 DSH 内部文件布局——profile YAML 中的 `!!js` 路径解析(如 `profile.ts:88` 对 `dsh-agent-preset/package.json` 的 resolve)必须收敛到白名单清单并纳入版本矩阵。

### 边界审计结论(2026-12-28,基线 0a5bd3334)

四项全绿:octo-* 静态 import = 0;host 侧静态 import = 0;"cordis patch"为官方配置机制;DSH 安装 pristine。**耦合风险集中于公开面③的注入服务形状**(服务名 + 返回结构),由契约测试与版本矩阵锁定(见 T0/T4)。

## 0. 能力分界表(修订版,沿用 V1.0)

| 能力 | DSH 职责 | Octo 职责(全部经隔离层) | 现状 |
|---|---|---|---|
| Agent Loop | 循环控制与 turn 语义 | Provider 栈/ToolRegistry/MCP 经回环桥执行;发起、展示 | ✅(D1) |
| Goal | 持续推进、轮次、暂停与恢复 | 目标栏、操作入口 | ✅ |
| Plan Mode | 计划模式、计划生成与退出 | 审阅、修改、批准界面 | ❌ **T1** |
| Subagent | 创建、执行、控制 | 展示、跳转、停止、persona 注入 | ✅ |
| Agent Teams | 成员协作、消息及共享任务 | 团队开关、协作面板 | ✅(T2 冻结 legacy) |
| Workflow | 并行、串行、阶段编排 | 发起入口、只读展示 | ✅ |
| Jobs | 后台任务执行、日志、取消 | 列表、kill 请求+确认、去重 | ✅ |
| (跨切面)权限与审批/队列/会话权限 | 原生语义 | dock、steer、权限控件 | ✅,入契约 |

已核实的代码事实:native 已是新会话默认(`engineForNewRoot`);任务板 flag 默认 `write`(`task-board.ts:34`);`/plan` 走 M13 命令面;历史 `exit_plan_mode` 只读复审、无批准按钮;board SSE 为 2 秒轮询。

## 1. 决策点

### D1　模型调用归属:保留回环桥(不变,且被边界约束强化)

回环桥(`model-bridge`/`tool-bridge`/`mcp-bridge`)就是防腐层的核心构件:DSH 只见接口,Provider 权威留在 Octo。迁移进 DSH 反而要把凭据塞进黑盒,违反隔离方向。**不迁移。**

### D2　Plan 批准形态:只从公开面组合,不假设 DSH 配合

Plan 批准的全部素材必须来自四个公开面:question 通道(公开)、`/plan` 命令面(公开)、plan projection 事件(公开)。**不要求 DSH 新增任何字段或接口**;结构化 revision 由隔离层自维护(对 question requestID + plan projection 指纹计数),而非要求 DSH 提供 CAS。若 S1 发现公开面组合不出结构化批准,降级为隔离层合成审阅视图(question 文本 + projection 组装),依然零 DSH 改动。

## 2. 开发任务

### T0　边界契约与守护(文档 + 可执行守护,2 批次)

**风险**　边界停留在约定层面,后续批次或 DSH 升级时被无声突破。

- [ ] `CONTRACTS/capability-ownership`(V1.0 内容)+ `CONTRACTS/boundary-charter`(§0.5 全文,含注入服务清单:`sessionController`/`sessions`/`sessionPersistence`/`agentTeams`/`goals`/`jobs`/`subagents`/`agents`/`pluginManager`/`pluginMarket`)。
- [ ] **可执行守护**(进 `packages/opencode/test/runtime/`,命名 `boundary-*.test.ts`):
  - `boundary-imports`:扫描 `packages/octo-*/index.js` 与 `src/runtime/**/*.ts`,断言对 `@deepseek-ai/dsh` 的静态 import 为 0;JSDoc 类型引用白名单仅 `@deepseek-ai/cordis` Context;
  - `boundary-manifest`:对 DSH 安装目录生成文件哈希清单(`dsh-manifest.json` 入 `docs/goal/deepseek-harness-migration/`),测试断言当前安装与清单一致(数据目录排除);升级时以新清单重签;
  - `boundary-yaml-js`:收集 profile 生成器中所有 `!!js` 片段,断言其 resolve 目标在白名单内(`dsh-agent-preset` 等),新增目标必须先改契约。
- [ ] `DECISIONS.md` 登记:边界宪章(D-1xx)、D1、注入服务清单基线。
- [ ] `src/runtime/` 桥模块与 `octo-runtime` 头部注释指向 boundary-charter(只加指针)。

**DoD**　三个守护测试进 CI 并当前全绿;`DECISIONS.md`/`CONTRACTS/` 更新;无代码行为变更。

### T1　Plan Mode 原语与批准界面(核心缺口,4–6 批次)

**风险**　批准界面缺失;若实现中不自觉地要求 DSH 配合(新增路由字段),即突破边界。

- [ ] **S1 spike(公开面探测)**:真实 DSH 0.3.0-rc.2 验证——`exit_plan_mode` 触发的 question 载荷结构(是否含计划正文、可否结构化识别)、`/plan` 命令面可承载的修改语义、plan projection 事件流形状。结论写入 `SPIKES.md`,据此定 D2 形态(首选/降级)。
- [ ] **隔离层原语(octo-runtime,我们的插件)**:新增 `GET /session/plan`(projection 读,冷会话回读)与 `POST /session/plan`(approve/reject)。**实现约束**:数据来源仅限公开面③(注入服务/事件)与①②;**revision 由本插件维护**(对 requestID + 计划正文指纹),批准动作的落点 = 公开通道应答(question answer)或命令面消息;不调用任何 DSH 内部写接口之外的东西,不改 DSH 文件。
- [ ] **host 侧投影**:`control.ts` 加方法(仿 `goalAction` 形态,`control.ts:463`);`session-view.ts` 加 `getRuntimePlan` 与批准操作。
- [ ] **Octo 消费层**:`NativePlanReview`——审阅(展开正文)、修改(命令面注入 `/plan` 消息)、批准/拒绝(走新原语);question dock 保留为降级路径。
- [ ] 陈旧 revision 的批准被拒并提示重读(隔离层自维护的 CAS)。

**DoD**　真实 DSH 集成测试全链路:进入 plan → 提交计划 → 拒绝 → 修改意见 → 再提交 → 批准 → 执行;陈旧 revision 拒绝;冷会话回读;**DSH 安装目录哈希前后一致(boundary-manifest 复跑)**;两侧 typecheck 通过。

### T2　Legacy 引擎冻结(不变,3 批次)

与边界正交。`hasActiveLegacyPlan` 统计存量 → 回滚路径 `OPENCODE_RUNTIME_NATIVE_AGENT=0` 保留 → "只修不增" + `LEGACY_DENY`/`NATIVE_DENY` 互斥表收敛单一权威 → 冻结声明入 `DECISIONS.md`;`task-plan.ts` 行数不增长作回归断言。

### T3　事件面原生化(边界内重设计,2 批次)

- [ ] 探测公开面③是否提供 board/task 变更 hook(注入服务的事件订阅能力);S1 spike 一并确认。
- [ ] **有 hook**:`octo-runtime` 订阅,经自有 SSE(公开面④)转发,`agent-task-events.ts` 切订阅、轮询降级为冷启动兜底。
- [ ] **无 hook**:轮询搬进 `octo-runtime` 插件内(隔离层代码,合规;读注入服务),变更经自有 SSE 发出——2s→亚秒级;**轮询实现不触碰 DSH 文件**。
- [ ] 订阅的服务形状进契约测试(T0 的注入服务清单),版本矩阵锁定。

**DoD**　board 变更延迟事件级;事件顺序与 `boardPlanSignature` 一致;冷启动兜底有测试;boundary-manifest 复跑一致。

### T4　版本矩阵与升级演练 = 边界的可执行验证(持续 + 1 批次演练)

- [ ] 版本矩阵列为边界主战场:0.3.0-rc.2 / 0.2.2-rc.5 基线扩 DSH 正式版;升级流程固化为「换包 → 重签 manifest → 跑矩阵」,不出现"改 DSH"分支。
- [ ] **升级演练批(边界价值的实证)**:拉 npm `0.4.0-rc.1`(当前 latest)装到独立目录,跑 `test/runtime` 矩阵与 boundary 守护,记录隔离层兼容性报告(过/需适配的公开面清单)——证明零改动约束下升级是换包级成本。
- [ ] 定期 merge-tree 试合并演练(不真合并),冲突文件数超 45 报警。

## 3. 顺序与依赖

```
T0(边界契约+守护)─→ T1(Plan 原语,S1 含 T3 的 hook 探测)─→ T2(legacy 冻结)
                          │                                      │
                          └──────→ T3(事件面)←─────────────────┘
T4 与所有阶段并行;T4 升级演练批放在 T0 守护就绪后尽早执行
```

优先级:T1 > T2 > T3;T0 先行(2 批次,含可执行守护);升级演练批在 T0 后即可插队——它同时验证边界守护的有效性。

## 4. 验收记录

另建 `OctoAgent_M16_能力分界契约与Plan原语验收记录_V1.md`;未执行用例如实标「未测」;每批次更新 `PROGRESS.md`。**每个实现批次验收时复跑 boundary 守护三件套**(imports/manifest/yaml-js),作为边界零突破的持续证据。
