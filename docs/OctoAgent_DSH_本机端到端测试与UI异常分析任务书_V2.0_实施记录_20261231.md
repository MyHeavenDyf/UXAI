# OctoAgent DSH 本机端到端测试与 UI 异常分析任务书 V2.0 实施记录

- 日期：2026-12-31
- 分支：`exp/harness-base-switch`
- 执行机：macOS 26.6.2 / darwin-x64 / Intel i7-10700K / 16 核 / 32 GiB / Bun 1.3.13 / Node 24.23.0 / DSH 0.4.0-rc.2 / Playwright 1.59.1
- 真实模型：huoshan / MiniMax-M4（用户授权的本机提供商凭据，经环境变量注入隔离 profile；证据不含密钥）

| 轮次 | 证据提交 | 安装包 | SHA-256 | 计划 | 运行目录（packages/app/e2e/test-results） |
|---|---|---|---|---|---|
| 第一轮 | `fcd13e7c1` | octo-desktop-mac-x64-fcd13e7c1.dmg（472,988,565 字节） | `710dfdcecaaba0d0b7935902689d3f0b81eafcf48898e4d6267579e28eafeb1c` | G1-A、G2-B | `octo-e059ab29-cd4c-41ae-8885-1c677d1c7363`、`octo-a2727b72-fb2e-4cf6-8c30-57e8acb6aaef`、`octo-merged-20261231` |
| 第二轮 | `ab87fb760` | octo-desktop-mac-x64-ab87fb760.dmg（472,987,310 字节） | `f1872b3ccd9864b372aa3e5b447c84df1176cc56bf9b4f389c7cc69d7776ed03` | G1-B2 | `octo-48ea3224-27ee-45ea-aa24-09def1552c59` |
| 第五轮 | `98f6a404b` | octo-desktop-mac-x64-98f6a404b.dmg（472,984,295 字节） | `17a1dfa29527e2d28fa2e52e4042474d9e533705a64cfe6492a43f2d917ef1d3` | G1-B5 | `octo-9f8a3ea9-a260-40ac-bbfa-120dd85a9e37` |
| 第四轮 | `509ac2d5b` | octo-desktop-mac-x64-509ac2d5b.dmg（472,984,489 字节） | `748b4941436c7d21f734217f3c8fc617c0054d286b02c9f4d90c5d9bc1174014` | G1-B4 | `octo-c275f51d-d6f6-4d1b-b173-bea77dc3798e` |
| 第三轮 | `d85dd17b4` | octo-desktop-mac-x64-d85dd17b4.dmg（472,984,567 字节） | `4f4c9c39ca93999c2dd1e59c742a1036443f887b3929d1b2364609ebc95837c2` | G1-B3 | `octo-54a8e869-0bd4-4d07-91ae-5423725a4890` |

两个安装包的 `build-info.json` 提交均与各自 HEAD 一致、`dirty=false`，安装副本在仓库外（`/tmp/octo-formal`、`/tmp/octo-formal2`）。

## 1. 结论

**G1 未通过，G2 未通过。本机不具备试用放行条件。**

| 指标 | 第五轮（G1-B5） | 第四轮（G1-B4） | 第三轮（G1-B3） | 第一轮合并（G1-A + G2-B） |
|---|---|---|---|---|
| 唯一计划项 | 80；有结论 14（覆盖率 17.5%）；通过率 64.3% | 80；有结论 12（覆盖率 15%）；通过率 75% | 80；有结论 9（覆盖率 11.25%）；通过率 66.7% | 80；有结论 3（覆盖率 3.75%）；通过率 33.3% |
| 计划项状态 | 通过 9（M3、F01、F02、F03、F04、F06、F08、F12、F13）；失败 3（F05、F09、F16）；待复核 2（T0、F10） | 通过 9；失败 2（F05、F16）；待复核 1（T0） | 通过 6；失败 2（F05、F16）；待复核 1（T0） | 通过 1（M3）；失败 2（T0、F41） |
| 变体计数 | passed 19 · failed 5 · pending_review 2 · not_run 210 | passed 17 · failed 2 · pending_review 1 · not_run 216 | passed 12 · failed 2 · pending_review 1 · not_run 221 | passed 16 · failed 6 · pending_review 1 · not_run 213 |
| 完整性 | 通过 | 通过 | 通过 | 1 项违规（T0 真实模型第 3 轮证据缺失） |

G1 未通过的直接原因：F05、F09、F16 失败；F10、T0 待复核；真实模型 T0/T1/T2/T4 成功 0/3；P0 UI 规则 U04 失败。

## 2. 本轮实施内容

| 位置（packages/app/e2e/octo） | 内容 |
|---|---|
| catalog.ts | 全部计划项（T0–T6、F01–F48、N01–N08、P01–P15、H18、M3、SOAK）的优先级、门禁、触发、预期、UI 规则与旧 H/U 关联；未实现项写明原因 |
| plan.ts、freeze/ | plan.json、capabilities.csv、variants.md、environment.json |
| environment.ts | 执行机事实采集 |
| datasets.ts、datasets.test.ts | D1 双项目、D2 经营分析（含自绘标记图）、D3 文件操作、D5 并发与故障；基准独立重算 |
| ui-checks.ts、ui-selfcheck.ts、ui-selfcheck.test.ts | U01–U16 与副作用规则 S01/S02；植入正例 44 个全部命中，反例 24 个无误报 |
| ui-capture.ts | 安装副本 DOM → 观测帧 |
| business-fixture.ts | 隔离 profile、D1–D5 与受控回放模型 |
| real-model.ts | 授权真实模型解析、`{env:}` 注入、证据脱敏 |
| business.ts、case-g1.ts | T0 首次使用闭环（B/A）；F01、F03、F04、F05、F12、F13、F16 |
| variants.ts、run.ts、report.ts、summary.ts | 业务执行器与轮次、真实/回放路由互斥、五项结果、待复核、计划项唯一计数、分层门禁、H18 六组合×三轮、跨运行合并 |
| h18.desktop.ts | 按 repeatId 独立轮次记录，绑定安装包摘要与模型 |

工具自检：`summary.test.ts` 7/7、`datasets.test.ts` 9/9、`ui-selfcheck.test.ts` 3/3，`summary.ts --self-check` 30/30，`bun typecheck e2e/octo/tsconfig.json` 通过。

## 3. 执行结果

### 3.1 M3 本机安装包验收（G1/B/P0）

三轮独立运行均 12/12 步通过。

### 3.2 T0 首次使用闭环 · 受控回放（G1/B/P0）

两轮均五项结果全部通过，U01/U05/U06/U07/U14 无发现：交付件内容正确、卡片可打开、重启后卡片与文件不变、第二次写入拒绝后文件不存在、输入框可继续发送、原始资料摘要不变、无残留进程；隐藏回执与“声称已写但未写”两个检测器自证均命中。**待复核**：使用替换选择器，未满足“至少一次真实系统选择器”。

### 3.3 T0 首次使用闭环 · 真实模型（G1/A/P0，3 轮）

| 轮次 | 结果 | 关键事实 |
|---|---|---|
| r1 | 失败 | 首轮 4 次权限弹窗均允许；卡片、重启、第三轮均正常。第二次写入没有权限弹窗，第二个文件仍被创建（U06、S01） |
| r2 | 失败 | 主流程同上；9 次弹窗的按钮被判“不在视口、被遮挡、被裁切”，但实际可点击并返回 200，列为待复核 |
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

### 3.5 G1 业务用例（G1/B/P0，第二至四轮）

| 用例 | 变体 | 结果 |
|---|---|---|
| F01 首次启动 | first-launch | 通过：主进程、Service、DSH 均来自安装副本，界面可用，首轮有答复 |
| F02 认证模式与草稿 | auth-mode-as-configured / draft-preserved | 2/2 通过：本构建没有登录弹窗，未登录可发送并得到答复；离开到新对话再从侧栏返回，草稿保留且未重复发送 |
| F03 双项目 | two-projects | 通过：A、B 各一条消息，答复分别为 ALPHA-71、BETA-92，切换后无串项目标记 |
| F04 输入法、粘贴与多行 | ime / paste / multiline | 3/3 通过：选词与 Shift+Enter 不误发，各恰好一条消息 |
| F05 重复发送意图 | double-click / resend | 通过：双击只执行一次，主动重发独立执行 |
| F05 重复发送意图 | enter-then-click | 失败：回车发送后相邻点击命中停止按钮，本轮在模型请求前被中止 |
| F06 流式中切换项目 | switch-while-streaming | 通过：A 流式到一半切到 B 并发送，B 页面没有 A 的前缀；返回 A 后前缀与结尾各出现一次，两个项目各一轮模型请求 |
| F08 Design / Insight / Studio 切换 | design-insight / studio | 2/2 通过：切换后消息数与模型轮次不变，返回 Design 后原答复可见 |
| F09 计划修改、拒绝与重新确认 | revise / deny-once / reconfirm | 3 个变体均失败：宿主有 1 个待答复问题，界面只显示只读历史卡片。上一轮首轮曾出现审阅面板并走完“修改意见 → 修订稿 → 批准 → 写入”，说明面板出现不稳定 |
| F10 预览、修改与离线打开 | preview / modify-refresh / open-in-folder | 预览与修改后刷新通过（预览指向交付件、刷新后标题更新）；“在文件夹中打开”未定位到行菜单，记为待复核 |
| F12 允许一次后再申请 | allow-then-ask-again | 通过：两次写入各弹窗一次，各写一行 |
| F13 拒绝、停止与过期弹窗 | deny-then-stop / stop-while-waiting / stale-dialog | 3/3 通过：文件未创建，停止后待确认权限为 0，过期授权返回 404 |
| F16 多工具部分失败 | two-success-one-fail | 失败：界面显示第三个工具为错误，事件账本为 completed |

## 4. 缺陷与缺口

| 编号 | 级别 | 现象 | 证据 |
|---|---|---|---|
| D1 | P0 | 默认“工作区写入”预设下，工作区内 `write` 不请求审批；模型面板未渲染权限预设切换；`/permission` 未接入输入框。用户无法拒绝写文件 | 第一轮 T0:A:r1 的 `t0.json`、`t0.findings.json` |
| D2 | P0 | DSH 子进程故障恢复后会话仍显示生成中，界面不可操作（6 次中 3 次） | 第一轮 H18 dsh-running r1/r2、dsh-before-ack r3 的 `h18.json`、`failure.png` |
| D3 | P1 | 真实模型委派子 Agent 后，主轮没有最终答复 | 第一轮 T0:A 的 `t0.frames.json` |
| D4 | 待复核 | 权限弹窗按钮被判不可操作，但实际可点击（检测器对“滚动可达”判定过严） | 第一轮 T0:A:r2 的 `t0.findings.json` |
| D5 | P1 | 回车发送后相邻点击命中停止按钮，本轮在模型请求前被中止，没有答复 | 第二轮 F05 的 `case.json`（无 F05E 模型事件） |
| D6 | P1 | 非零退出的 shell 工具：事件账本 `status=completed`（output 含 `[exit code: 1]`），界面显示错误；工具调用在账本中用 `callID`、在界面用 part id，两者无法按 id 对齐 | 第二轮 F16 的 `case.json`（`f16Tools`） |
| D8 | P0 | 计划审阅面板出现不稳定：宿主已有待答复问题时，界面可能只显示只读历史卡片，没有批准/修改入口；首轮出现后第二轮不再出现 | 第四轮 F09 的 `case.json`、`f09.*.png` |
| D7 | 缺口 | 子任务级重试、Teams 任务操作、会话搜索/归档、Auto 模型、计划原稿与修订稿区分在打包渲染器中不存在 | `freeze/capabilities.csv` |

## 5. 未执行项

- G1 的 12 项 F 用例均已执行；F09、F10 的失败原因见第 4 节。
- T1/T2/T4 真实模型路径、其余 F/N/P 项、D4/D6/D7 夹具、旧档升级、P01–P15、80 分钟长稳。
- 真实系统选择器：需重启客户端使辅助功能权限生效后重跑 T0。

## 6. 复现命令

```bash
cd packages/app
/tmp/octo-bun/bun test ./e2e/octo/summary.test.ts ./e2e/octo/datasets.test.ts ./e2e/octo/ui-selfcheck.test.ts
/tmp/octo-bun/bun ./e2e/octo/summary.ts --self-check
/tmp/octo-bun/bun typecheck e2e/octo/tsconfig.json
/tmp/octo-bun/bun ./e2e/octo/plan.ts --out e2e/octo/freeze/g1-b2 --plan-version v2.0-G1-B2

cd ../desktop && bun run build && bun run package:dev

cd ../app
OCTO_REQUIRE_CLEAN=1 /tmp/octo-bun/bun ./e2e/octo/run.ts --plan=e2e/octo/freeze/g1-b2/plan.json --installer=<dmg> --installed-app=<exe> --require-clean
/tmp/octo-bun/bun ./e2e/octo/summary.ts --merge <运行目录1> <运行目录2> --out <报告.json>
```

`/tmp/octo-bun/bun` 是仓库锁定的 Bun 1.3.13（`bunx --bun bun@1.3.13` 的缓存副本）。

## 7. 下一步

1. 修复 D1（工作区写入的审批门禁与权限预设入口）、D2（DSH 故障后的会话状态）、D5（发送后停止按钮的误触）、D6（账本与界面的工具状态和标识对齐），重打包后重跑 T0、H18、F05、F16。
2. 重启客户端授予辅助功能后，用真实系统选择器重跑 T0（B 与 A）。
3. 实现 F09、F10 与 T1/T2/T4 真实模型路径，再进入 G2 的其余 F/N/P 项与长稳。
