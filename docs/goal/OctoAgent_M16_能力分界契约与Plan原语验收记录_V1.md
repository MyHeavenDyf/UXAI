# OctoAgent M16 能力分界契约与 Plan 原语验收记录(V1)

- 日期:2026-12-28 起
- 分支:`exp/m16-boundary-plan`(自 `exp/harness-base-switch` @ `0a5bd3334` 分叉)
- 任务书:[OctoAgent_M16_能力分界契约与Plan原语任务书_V1.1.md](./OctoAgent_M16_能力分界契约与Plan原语任务书_V1.1.md)(V1.1;V1.0 已入库,被 V1.1 替代)
- 上一版记录:无(M16 起步)

> **当前状态:T0 已完成(第一批);T1–T4 未开始。** 未执行的用例如实标「未测」,不以推断代替。

## 1. 环境与约定

- macOS(x64),Bun 1.3.13(`bunx --bun bun@1.3.13`),PATH Node v26.13.1
- DSH:0.3.0-rc.2,pristine npm 安装于 `~/octo-dsh-runtime`;`OCTO_DSH_BIN` 指向其 `lib/bin.js`
- 边界约束(用户裁决 2026-12-28):**不改 DSH 任何代码,只修改隔离层**;契约 `CONTRACTS/boundary-charter.md` v1.0
- 边界审计基线:`0a5bd3334`——octo-*/host 侧 `@deepseek-ai/*` 静态 import 为 0;「cordis patch」为官方配置机制;DSH 安装 pristine

## 2. 执行记录

### 第一批(T0:边界契约与守护)

- 任务书入库:V1.0/V1.1(`7d8fd46d3`)。
- 契约两份:`CONTRACTS/boundary-charter.md` v1.0(四个公开面、禁止清单、注入服务清单、manifest 与升级流程、守护机制)、`CONTRACTS/capability-ownership.md` v1.0(分界表 + D1 显式化 + 引擎互斥);`CONTRACTS/README.md` 索引登记。
- 守护三件套(`packages/opencode/test/runtime/`):
  - `boundary-imports.test.ts`:octo-*(≥7 包)与 `src/runtime`(≥50 文件)对 `@deepseek-ai/*` 的 import 类引用为 0(cordis JSDoc 类型白名单);octo-* package.json 无 `@deepseek-ai/*` 依赖;
  - `boundary-yaml-js.test.ts`:profile 生成器 `!!js` 行的 `@deepseek-ai/*` 引用命中白名单(仅 `dsh-agent-preset`),含非空转断言;
  - `boundary-manifest.test.ts`:DSH 安装与 `dsh-manifest.json`(837 文件,聚合 `72572de5b2dd236b…`)一致;`OCTO_BOUNDARY_MANIFEST_UPDATE=1` 重签;无 `OCTO_DSH_BIN` 整组 skip(与真实 DSH 测试同惯例;扫描在 `beforeAll`,skip 套件不触碰安装)。
- 指针注释:五个桥(`model-bridge`/`tool-bridge`/`mcp-bridge`/`agent-bridge`/`task-bridge`)与 `octo-runtime/index.js` 头部指向 boundary-charter。
- 决策:D-122(边界宪章 + D1 显式化)、D-123(注入服务清单基线);`PROGRESS.md` 加 M16 头部指针。
- 验证:boundary-imports 5 pass、boundary-yaml-js 3 pass、boundary-manifest 签名 2 pass / 验证 2 pass / skip 模式 0 fail(3 skip);opencode `bun typecheck` exit 0。

### 第二批(T1 · S1 spike:Plan 批准公开面探测)

- 新增 `test/runtime/m16-t1-s1-plan-approval.integration.test.ts`(真实 DSH + mock provider,组合跑 2 pass / 0 fail):批准路径与反馈修改路径全链路。
- 结论(SPIKES.md S-M16-1,**Pass,首选形态成立**):`exit_plan_mode` 触发的审阅问题经 `user-question/ask` 到达,载荷结构化(id `plan-review`、`detail` 携带计划全文、选项 Approve/Keep planning、`intent.kind="plan-review"` + `callId`);批准→"Plan approved — plan mode exited";custom 文本→`PLAN_REVISION_REQUESTED` 含用户反馈回流模型;驳回→dismissed。**D2 形态修正:无需新增控制面路由,走 question 通道 + intent 透传**。
- 隔离层缺口定位:`Questions.request` 产品 Info 映射丢弃 `id`/`intent`(T1 桥要保留);adapter 裸 submit 不落 session 映射(测试脚手架问题,显式 upsert 规避)。
- 排障过程三次根因定位(记录供复现):①计划参数须 `#` 标题开头(DSH 校验);②`capabilities.userQuestions` 已声明但映射 MISS→自动驳回;③跨会话干扰用 m15-t7 冷重启模式解决。
- 边界复跑:boundary 三件套 10 pass / 0 fail(DSH 安装零改动,manifest 一致);instrumentation 已全部撤销,`git status` 仅新增测试文件。

## 3. 未完成项(如实标注)

- T1 实现层:**S1 spike 已完成**(见第二批与 SPIKES.md S-M16-1);剩余:intent 透传桥(questions.ts 产品 Info 保留 `id`/`intent`)→ `NativePlanReview` 消费层
- T2(legacy 冻结):未开始
- T3(事件面):未开始;board 变更 hook 探测列 T3 批次
- T4:升级演练批(npm `0.4.0-rc.1` 矩阵)未执行;守护测试 CI 挂载未做;注入服务形状 schema 契约测试未写
- 每个后续实现批次验收时须复跑守护三件套(任务书 §4)
