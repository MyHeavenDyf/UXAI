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

各安装包的 `build-info.json` 提交均与各自 HEAD 一致、`dirty=false`，安装副本在仓库外（`/tmp/octo-formal`、`/tmp/octo-formal2`、`/tmp/octo-fix*`）。

### 修复验证轮次（2027-01-01）

| 轮次 | 证据提交 | 安装包 | SHA-256 | 计划 | 运行目录（packages/app/e2e/test-results） |
|---|---|---|---|---|---|
| 验证 1 | `8071bedf0` | octo-desktop-mac-x64-8071bedf0.dmg（473,039,054 字节） | `06480ac0090c74471b90b00eaad0bfefe9984f0938e3cb57b5719b65fde61434` | G1-B6、G1-A、G2-B | `octo-ef72ac35-566e-4c60-b948-d2e87dd8ab45`、`octo-d25757d4-e363-47e6-b849-f1320a3bc1ac`、`octo-6b7ee663-f09c-4e5d-afc1-8c73e0d8e5cc` |
| 验证 2 | `3dae5530c` | octo-desktop-mac-x64-3dae5530c.dmg（473,039,623 字节） | `6851c17c5ecdee552eaed3f77e1b10560c3a58d354e32552451fb7463aab6ba7` | G1-B8、G1-A、G2-B | `octo-dfef7651`、`octo-daa0e074`、`octo-a168328f` |
| 验证 3 | `0a6cb172d` | octo-desktop-mac-x64-0a6cb172d.dmg | `64b1f6a484950eb50f46d35a85892802bcd7ec52467d93203ba9bc4c900b2bb7` | G1-B9、G1-A、G2-B | `octo-bd31a415`、`octo-2320c1ff`、`octo-3b5728ff` |
| 验证 4 | `37e44579c` | octo-desktop-mac-x64-37e44579c.dmg（473,027,134 字节） | `c8120739474f4f8074edf73599944f6973775b7d14230213ffc66fe3df705bf1` | G1-B10 | `octo-1035d778-b485-4398-9497-406e470b7d44` |

## 1. 结论

**G1 未通过，G2 未通过。本机不具备试用放行条件。**

| 指标 | 第五轮（G1-B5） | 第四轮（G1-B4） | 第三轮（G1-B3） | 第一轮合并（G1-A + G2-B） |
|---|---|---|---|---|
| 唯一计划项 | 80；有结论 14（覆盖率 17.5%）；通过率 64.3% | 80；有结论 12（覆盖率 15%）；通过率 75% | 80；有结论 9（覆盖率 11.25%）；通过率 66.7% | 80；有结论 3（覆盖率 3.75%）；通过率 33.3% |
| 计划项状态 | 通过 9（M3、F01、F02、F03、F04、F06、F08、F12、F13）；失败 3（F05、F09、F16）；待复核 2（T0、F10） | 通过 9；失败 2（F05、F16）；待复核 1（T0） | 通过 6；失败 2（F05、F16）；待复核 1（T0） | 通过 1（M3）；失败 2（T0、F41） |
| 变体计数 | passed 19 · failed 5 · pending_review 2 · not_run 210 | passed 17 · failed 2 · pending_review 1 · not_run 216 | passed 12 · failed 2 · pending_review 1 · not_run 221 | passed 16 · failed 6 · pending_review 1 · not_run 213 |
| 完整性 | 通过 | 通过 | 通过 | 1 项违规（T0 真实模型第 3 轮证据缺失） |

G1 未通过的直接原因：F05、F09、F16 失败；F10、T0 待复核；真实模型 T0/T1/T2/T4 成功 0/3；P0 UI 规则 U04 失败。

**修复验证后（包 `37e44579c`，G1-B10）**：变体 23 通过、1 失败（F16）、2 待复核（F10、T0）；计划项通过 11、失败 1、待复核 2，通过率 78.6%；H18 18/18。G1 仍未通过：F16 失败，F10、T0 待复核，真实模型 T0/T1/T2/T4 成功 0/3，P0 UI 规则 U04 失败。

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
| F05 重复发送意图 | enter-then-click | 修复前失败（相邻点击中止本轮）；修复后通过 |
| F06 流式中切换项目 | switch-while-streaming | 通过：A 流式到一半切到 B 并发送，B 页面没有 A 的前缀；返回 A 后前缀与结尾各出现一次，两个项目各一轮模型请求 |
| F08 Design / Insight / Studio 切换 | design-insight / studio | 2/2 通过：切换后消息数与模型轮次不变，返回 Design 后原答复可见 |
| F09 计划修改、拒绝与重新确认 | revise / deny-once / reconfirm | 修复前 3 个变体均失败（宿主有 1 个待答复问题，界面只显示只读历史卡片）；修复后 3/3 通过 |
| F10 预览、修改与离线打开 | preview / modify-refresh / open-in-folder | 预览与修改后刷新通过（预览指向交付件、刷新后标题更新）；“在文件夹中打开”未定位到行菜单，记为待复核 |
| F12 允许一次后再申请 | allow-then-ask-again | 通过：两次写入各弹窗一次，各写一行 |
| F13 拒绝、停止与过期弹窗 | deny-then-stop / stop-while-waiting / stale-dialog | 3/3 通过：文件未创建，停止后待确认权限为 0，过期授权返回 404 |
| F16 多工具部分失败 | two-success-one-fail | 失败：界面显示第三个工具为错误，事件账本为 completed |

## 4. 缺陷与缺口

| 编号 | 级别 | 现象 | 证据 |
|---|---|---|---|
| D1 | P0 | 默认“工作区写入”预设下，工作区内 `write` 不请求审批，用户无法拒绝写文件。**已修复（直接会话）**：宿主工具门禁覆盖 DSH 原生 `write`/`edit`/`apply_patch`，规则未显式点名该工具时询问用户。**残留**：子 Agent 会话的原生写入仍不经门禁；模型面板的权限预设切换仍未渲染；`/permission` 未接入输入框 | 修复前：第一轮 T0:A:r1；修复后：验证 1 的 T0:A:r1 不再有 U06/S01，验证 3、4 的真实模型轮次仍有（子 Agent 写入） |
| D2 | P0 | DSH 子进程故障恢复后会话仍显示生成中，界面不可操作（6 次中 3 次）。**已修复**：子进程退出时撤回待答复的审批与问题并把会话置为空闲 | 修复前：第一轮 H18；修复后：验证 1、2、3 的 H18 均为 18/18 |
| D3 | P1 | 真实模型委派子 Agent 后，主轮没有最终答复 | 第一轮 T0:A 的 `t0.frames.json` |
| D4 | 待复核 | 权限弹窗按钮被判不可操作，但实际可点击（检测器对“滚动可达”判定过严） | 第一轮 T0:A:r2 的 `t0.findings.json` |
| D5 | P1 | 回车发送后相邻点击命中停止按钮，本轮在模型请求前被中止，没有答复。**已修复**：发送后 400ms 内的停止请求视为误触 | 修复前：第二轮 F05；修复后：验证 1 至 4 的 F05 均 3/3 通过 |
| D6 | P1 | 非零退出的 shell 工具：事件账本 `status=completed`（output 含 `[exit code: 1]`），界面显示错误；工具调用在账本中用 `callID`、在界面用 part id，两者无法按 id 对齐 | 第二轮 F16 的 `case.json`（`f16Tools`） |
| D8 | P0 | 计划审阅面板出现不稳定：宿主已有待答复问题时，界面可能只显示只读历史卡片，没有批准/修改入口。**已修复**：轮次进行中用服务端待答复问题列表对账，问题请求从首轮起依赖对账结果 | 修复前：第四、五轮 F09；修复后：验证 4 的 F09 3/3 通过 |
| D7 | 缺口 | 子任务级重试、Teams 任务操作、会话搜索/归档、Auto 模型、计划原稿与修订稿区分在打包渲染器中不存在 | `freeze/capabilities.csv` |

## 5. 未执行项

- G1 的 12 项 F 用例均已执行；F10 的待复核原因见第 4 节。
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

1. 修复 D1 残留（子 Agent 会话的原生写入门禁、权限预设入口）、D3（委派后主轮无最终答复）、D6（账本与界面的工具状态和标识对齐），重打包后重跑真实模型 T0 与 F16。
2. 辅助功能权限对运行中的客户端仍未生效（`osascript` 被拒）；生效后用真实系统选择器重跑 T0（B 与 A）。
3. 实现 T1/T2/T4 真实模型路径，再进入 G2 的其余 F/N/P 项与长稳。

## 8. 修复验证（2027-01-01）

### 8.1 修复内容

| 缺陷 | 改动 | 位置 |
|---|---|---|
| D1 | 宿主工具门禁覆盖 DSH 原生 `write`/`edit`/`apply_patch`；授权路由接受这些工具；规则未显式点名该工具时强制询问（`nativeWriteRuleset`）；DSH 侧门禁名单同步 | `packages/opencode/src/runtime/approval.ts`、`tool-bridge.ts`、`packages/octo-tool-bridge/recovery.js` |
| D2 | DSH 子进程退出时撤回该会话待答复的审批与问题，并把产品会话置为空闲 | `packages/opencode/src/runtime/service.ts` |
| D5 | 发送后 400ms 内的停止请求视为误触 | `packages/app/octoapp/pages/make/index.tsx` |
| D8 | 轮次进行中每秒用服务端待答复问题列表对账；已答复的问题不再被拉回；问题请求从首轮起依赖对账结果 | `packages/app/octoapp/utils/pending-questions.ts`、`pages/make/index.tsx`、`pages/insight/components/question-dock.tsx` |

单元测试：`test/runtime/native-write-gate.test.ts`（5 项）、`octoapp/utils/pending-questions.test.ts` 与 `pending-questions.hook.test.ts`（6 项，需 `--conditions=browser`）；既有审批测试 16 项通过。

### 8.2 验证结果

| 验证 | 包 | 关键结果 |
|---|---|---|
| 1 | `8071bedf0` | F05 3/3；F09 revise 通过；H18 18/18；真实模型 T0:r1 不再有 U06/S01 |
| 2 | `3dae5530c` | F05、F13 3/3；T0:B 通过（待复核）；H18 18/18 |
| 3 | `0a6cb172d` | F09 revise 通过；deny-once、reconfirm 因用例流程（批准后已退出规划模式）失败；H18 18/18；真实模型三轮仍失败 |
| 4 | `37e44579c` | F09 3/3；F05、F13 3/3；变体 23 通过、1 失败（F16）、2 待复核（F10、T0） |

### 8.3 仍未解决

- D1 残留：真实模型把写入委派给子 Agent 时，子会话的原生写入仍不经门禁（验证 3 的真实模型三轮仍出现 S01/U06）。
- D3、D6、D7 与 D4（检测器待复核）见第 4 节。
- 辅助功能权限未生效，T0 仍使用替换选择器。
