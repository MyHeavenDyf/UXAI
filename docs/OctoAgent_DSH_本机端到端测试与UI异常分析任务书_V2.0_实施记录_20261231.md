# OctoAgent DSH 本机端到端测试与 UI 异常分析任务书 V2.0 实施记录

- 日期：2026-12-31
- 分支：`exp/harness-base-switch`
- 证据提交：`fcd13e7c1`（安装包与全部执行结果绑定该提交；本记录及其后的摘要合并修正只改测试与文档，不改产品代码）
- 执行机：macOS 26.6.2 / darwin-x64 / Intel i7-10700K / 16 核 / 32 GiB / Bun 1.3.13 / Node 24.23.0 / DSH 0.4.0-rc.2 / Playwright 1.59.1
- 安装包：`packages/desktop/dist/octo-desktop-mac-x64-fcd13e7c1.dmg`，472,988,565 字节，SHA-256 `710dfdcecaaba0d0b7935902689d3f0b81eafcf48898e4d6267579e28eafeb1c`；包内 `build-info.json` 为 commit `fcd13e7c1`、`dirty=false`；安装副本 `/tmp/octo-formal/Octo Agent Dev.app`（仓库外）
- 真实模型：huoshan / MiniMax-M4（用户授权的本机提供商凭据，经环境变量注入隔离 profile；证据不含密钥）
- 运行目录：`packages/app/e2e/test-results/octo-e059ab29-cd4c-41ae-8885-1c677d1c7363`（G1-A）、`octo-a2727b72-fb2e-4cf6-8c30-57e8acb6aaef`（G2-B）、`octo-merged-20261231/summary.md`（合并）

## 1. 结论

**G1 未通过，G2 未通过。本机不具备试用放行条件。**

| 指标 | 值 |
|---|---|
| 唯一计划项 | 80；有结论 3（覆盖率 3.75%）；首次通过率 33.3%，最终通过率 33.3% |
| 计划项状态 | M3 通过；T0 失败；F41（H18）失败；其余 77 项未跑（未实现执行器） |
| 变体计数（合并） | passed 16 · failed 6 · pending_review 1 · not_run 213 · not_applicable 242 |
| 证据类别 | A：T0 真实模型 3 轮均失败；B：M3 12/12、T0 回放待复核、H18 15/18 |
| 完整性 | 1 项违规：T0 真实模型第 3 轮证据文件缺失（该轮本身已失败） |

## 2. 本轮实施内容

| 位置（packages/app/e2e/octo） | 内容 |
|---|---|
| catalog.ts | 全部计划项（T0–T6、F01–F48、N01–N08、P01–P15、H18、M3、SOAK）的优先级、门禁、触发、预期、UI 规则与旧 H/U 关联；未实现项写明原因 |
| plan.ts、freeze/ | plan.json（G1-B、G1-A、G2-B）、capabilities.csv、variants.md、environment.json |
| environment.ts | 执行机事实采集（系统、原生/进程架构、CPU、内存、磁盘、显示、电源、网络代理、仓库与工具版本） |
| datasets.ts、datasets.test.ts | D1 双项目、D2 经营分析（含自绘标记图）、D3 文件操作、D5 并发与故障；基准独立重算 |
| ui-checks.ts、ui-selfcheck.ts、ui-selfcheck.test.ts | U01–U16 与副作用规则 S01/S02；植入正例 44 个全部命中，反例 24 个无误报 |
| ui-capture.ts | 安装副本 DOM → 观测帧（消息树、控件、弹窗、滚动、渲染、状态灯） |
| business-fixture.ts | 隔离 profile、D1–D5 与受控回放模型（脚本化 DSH 工具调用、故障、流式、屏障） |
| real-model.ts | 授权真实模型解析、`{env:}` 注入、证据脱敏 |
| business.ts | T0 首次使用闭环（B/A）：文件核对、允许一次、拒绝、重启复查、输入框可用、检测器自证 |
| variants.ts、run.ts、report.ts、summary.ts | 业务执行器与轮次、真实/回放路由互斥、五项结果、待复核、计划项唯一计数、分层门禁、H18 六组合×三轮、跨运行合并 |
| h18.desktop.ts | 按 repeatId 独立轮次记录，绑定安装包摘要与模型 |

工具自检：`summary.test.ts` 7/7、`datasets.test.ts` 9/9、`ui-selfcheck.test.ts` 3/3，`summary.ts --self-check` 30/30，`bun typecheck e2e/octo/tsconfig.json` 通过。

## 3. 执行结果

### 3.1 M3 本机安装包验收（G1/B/P0）

两次独立运行均 12/12 步通过：包身份与包内资源、三类进程、鉴权、界面建会话、受控写入与权限弹窗、拒绝生效、历史重开、退出重启、服务故障恢复、日志定位、清理。

### 3.2 T0 首次使用闭环 · 受控回放（G1/B/P0）

五项结果全部通过：功能、内容、可操作性、视觉时序、实际副作用。U01/U05/U06/U07/U14 无发现。关键结果：

- `output/{RUN}.md` 含 `ALPHA-71` 与运行编号；交付件卡片可点击打开并看到内容；重启后从侧栏重开，卡片与文件摘要不变。
- 第二次写入出现权限弹窗并拒绝，第二个文件不存在；输入框可继续发送，第三轮得到答复。
- 原始资料 5 个文件摘要不变；关闭后无残留进程。
- 检测器自证：隐藏“涉及文件”卡片后 U05 判失败；模型声称已写但未写时 U05 判失败。
- **待复核**：本轮使用替换选择器，未满足“至少一次真实系统选择器”（辅助功能权限未对运行中的客户端生效）。

### 3.3 T0 首次使用闭环 · 真实模型（G1/A/P0，3 轮）

| 轮次 | 结果 | 关键事实 |
|---|---|---|
| r1 | 失败 | 首轮 4 次权限弹窗均允许；卡片可打开；重启后卡片与文件不变；第三轮输入可用。失败点：第二次写入没有权限弹窗，第二个文件仍被创建（U06、S01） |
| r2 | 失败 | 主流程同上；9 次弹窗的按钮在采集帧中被判“不在视口、被遮挡、被裁切”（U06）。按钮实际可点击并返回 200，属检测器对“滚动可达”判定过严，列为待复核 |
| r3 | 失败 | 首轮结束后 30 秒内未生成文件；证据文件缺失 |

观察：真实模型把任务委派给子 Agent（lead / writer），主轮没有正文答复（U02）；使用 `write` 工具时不请求审批。

### 3.4 H18 故障恢复（G2/B/P0，18 次）

| 组合 | r1 | r2 | r3 | 有效 |
|---|---|---|---|---|
| DSH 子进程 · 写入前 | 失败 | 失败 | 通过 | 1/3 |
| DSH 子进程 · 写入后回执前 | 通过 | 通过 | 失败 | 2/3 |
| Octo Service · 写入前 | 通过 | 通过 | 通过 | 3/3 |
| Octo Service · 写入后回执前 | 通过 | 通过 | 通过 | 3/3 |
| Electron 主进程 · 写入前 | 通过 | 通过 | 通过 | 3/3 |
| Electron 主进程 · 写入后回执前 | 通过 | 通过 | 通过 | 3/3 |

合计 15/18。三次失败症状相同：DSH 子进程被终止并恢复后，提交按钮保持“停止生成”超过 65 秒，无法发送下一条消息。

## 4. 缺陷与缺口

| 编号 | 级别 | 现象 | 证据 |
|---|---|---|---|
| D1 | P0 | 默认“工作区写入”预设下，工作区内 `write` 不请求审批；模型面板未渲染权限预设切换；`/permission` 未接入输入框。用户无法拒绝写文件 | T0:A:r1 的 `t0.json`、`t0.findings.json` |
| D2 | P0 | DSH 子进程故障恢复后会话仍显示生成中，界面不可操作（6 次中 3 次） | H18 dsh-running r1/r2、dsh-before-ack r3 的 `h18.json`、`failure.png` |
| D3 | P1 | 真实模型委派子 Agent 后，主轮没有最终答复 | T0:A 的 `t0.frames.json` |
| D4 | 待复核 | 权限弹窗按钮被判不可操作，但实际可点击 | T0:A:r2 的 `t0.findings.json` |
| D5 | 缺口 | 子任务级重试、Teams 任务操作、会话搜索/归档、Auto 模型、计划原稿与修订稿区分在打包渲染器中不存在 | `freeze/capabilities.csv` |

检测器在自测阶段修掉的误报：U13 把加载占位判为白屏、U07 把侧栏产品卡片当作项目名、U06 把新一轮弹窗当作已答复弹窗、U06 把“滚动可达”判为不可操作（后者在真实模型轮次中复现，待复核）。

## 5. 未执行项

- G1 的 12 项 F 用例、T1/T2/T4 真实模型、其余 F/N/P 项、D4/D6/D7 夹具、旧档升级、P01–P15、80 分钟长稳：本轮未实现执行器，目录中逐项标注原因，摘要中为未跑。
- 真实系统选择器：需重启客户端使辅助功能权限生效后重跑 T0。

## 6. 复现命令

```bash
cd packages/app
/tmp/octo-bun/bun test ./e2e/octo/summary.test.ts ./e2e/octo/datasets.test.ts ./e2e/octo/ui-selfcheck.test.ts
/tmp/octo-bun/bun ./e2e/octo/summary.ts --self-check
/tmp/octo-bun/bun typecheck e2e/octo/tsconfig.json
/tmp/octo-bun/bun ./e2e/octo/plan.ts --out e2e/octo/freeze --plan-version v2.0-G1-B
/tmp/octo-bun/bun ./e2e/octo/plan.ts --out e2e/octo/freeze/g1-real --g1 --real --plan-version v2.0-G1-A
/tmp/octo-bun/bun ./e2e/octo/plan.ts --out e2e/octo/freeze/g2-b --g2 --plan-version v2.0-G2-B

cd ../desktop && bun run build && bun run package:dev

cd ../app
OCTO_REQUIRE_CLEAN=1 /tmp/octo-bun/bun ./e2e/octo/run.ts --plan=e2e/octo/freeze/g1-real/plan.json --installer=<dmg> --installed-app=<exe> --require-clean
OCTO_REQUIRE_CLEAN=1 /tmp/octo-bun/bun ./e2e/octo/run.ts --plan=e2e/octo/freeze/g2-b/plan.json --installer=<dmg> --installed-app=<exe> --require-clean
/tmp/octo-bun/bun ./e2e/octo/summary.ts --merge <G1-A 运行目录> <G2-B 运行目录> --out <报告.json>
```

`/tmp/octo-bun/bun` 是仓库锁定的 Bun 1.3.13（`bunx --bun bun@1.3.13` 的缓存副本）。

## 7. 下一步

1. 修复 D1（工作区写入的审批门禁与权限预设入口）与 D2（DSH 故障后的会话状态），重打包后重跑 T0 与 H18。
2. 重启客户端授予辅助功能后，用真实系统选择器重跑 T0（B 与 A）。
3. 实现 G1 的 12 项 F 用例与 T1/T2/T4 真实模型路径，再进入 G2 的其余 F/N/P 项与长稳。
