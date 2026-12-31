# 测试摘要 eaead516-fe6d-4cd1-8e81-6d94d7de7e01

- 分支 / HEAD：`exp/harness-base-switch` @ `2f8cdec8d161a59e2c9d9f5e1d7c417d40cbeb26`
- 工作区：干净
- 正式验收：是
- 环境：platform=darwin-x64 · os=darwin · cpu=Intel(R) Core(TM) i7-10700K CPU @ 3.80GHz · bun=1.3.13 · node=24.23.0 · dsh=0.4.0-rc.2 · playwright=1.59.1 · chrome=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome
- 时间：2026-12-31T06:32:10.945Z → 2026-12-31T06:46:51.461Z
- 执行范围：browser:H01, browser:H02, browser:H03, browser:H04, browser:H06, browser:H07, browser:H08, browser:H09, browser:H18:running, browser:H18:before-ack, packaged:H18:dsh:running, packaged:H18:dsh:before-ack, packaged:H18:service:running, packaged:H18:service:before-ack, packaged:H18:desktop:running, packaged:H18:desktop:before-ack

## 指标

| 指标 | 分子 / 分母 | 值 |
|---|---|---|
| 本次范围覆盖率（有结果 / 计划） | 41 / 41 | 100.0% |
| 场景覆盖率（有结果 / 适用） | 41 / 41 | 100.0% |
| Manifest 覆盖率（有结果 / 全部行） | 41 / 279 | 14.7% |
| 通过率（通过 / 已执行） | 41 / 41 | 100.0% |
| 阻塞率（阻塞 / 适用） | 0 / 41 | 0.0% |

计数：passed 41 · failed 0 · skipped 0 · blocked 0 · not_run 0 · not_applicable 242

## 完整性核对

通过：计划变体逐项有唯一结果，无重复、未声明、无原因跳过或空证据。

## 测了什么

| 变体 | 状态 | 退出码 | 耗时(ms) | 断言数 | 证据 | 备注 |
|---|---|---|---|---|---|---|
| H01/edit-and-test/U1/darwin-x64/A | passed | 0 | 32065 | 6 | browser-H01/h01.octo.ts-H01-isolated-Make-workspaces/A.json<br>browser-H01/h01.octo.ts-H01-isolated-Make-workspaces/negative-controls.json |  |
| H01/edit-and-test/U1/darwin-x64/B | passed | 0 | 32332 | 6 | browser-H01/h01.octo.ts-H01-isolated-Make-workspaces/B.json<br>browser-H01/h01.octo.ts-H01-isolated-Make-workspaces/negative-controls.json |  |
| H02/switch-stream/U1/darwin-x64/A | passed | 0 | 31363 | 4 | browser-H02/h01.octo.ts-H02-switch-while-streaming/A.json |  |
| H02/late-reply/U1/darwin-x64/A | passed | 0 | 31363 | 2 | browser-H02/h01.octo.ts-H02-switch-while-streaming/A.json |  |
| H02/switch-stream/U1/darwin-x64/B | passed | 0 | 31174 | 4 | browser-H02/h01.octo.ts-H02-switch-while-streaming/B.json |  |
| H02/late-reply/U1/darwin-x64/B | passed | 0 | 31174 | 2 | browser-H02/h01.octo.ts-H02-switch-while-streaming/B.json |  |
| H03/allow/U1/darwin-x64/A | passed | 0 | 32753 | 3 | browser-H03/h01.octo.ts-H03-Make-permission/A.json |  |
| H03/deny/U1/darwin-x64/B | passed | 0 | 32833 | 2 | browser-H03/h01.octo.ts-H03-Make-permission/B.json |  |
| H03/stop-pending/U1/darwin-x64/B | passed | 0 | 32833 | 3 | browser-H03/h01.octo.ts-H03-Make-permission/B.json |  |
| H03/late-approval/U1/darwin-x64/B | passed | 0 | 32833 | 1 | browser-H03/h01.octo.ts-H03-Make-permission/B.json |  |
| H04/make-first/U1/darwin-x64/A | passed | 0 | 30964 | 3 | browser-H04/h01.octo.ts-H04-Teams-first-turn/A.json |  |
| H04/reversed-children/U1/darwin-x64/A | passed | 0 | 30964 | 2 | browser-H04/h01.octo.ts-H04-Teams-first-turn/A.json |  |
| H04/insight-first/U1/darwin-x64/B | passed | 0 | 28307 | 3 | browser-H04/h01.octo.ts-H04-Teams-first-turn/B.json |  |
| H04/reversed-children/U1/darwin-x64/B | passed | 0 | 28307 | 2 | browser-H04/h01.octo.ts-H04-Teams-first-turn/B.json |  |
| H06/before-first/U1/darwin-x64/A | passed | 0 | 26726 | 3 | browser-H06/h01.octo.ts-H06-model-faults/A.json |  |
| H06/missing-finish/U1/darwin-x64/A | passed | 0 | 26726 | 3 | browser-H06/h01.octo.ts-H06-model-faults/A.json |  |
| H06/after-prefix/U1/darwin-x64/B | passed | 0 | 25261 | 3 | browser-H06/h01.octo.ts-H06-model-faults/B.json |  |
| H07/A/U1/darwin-x64/A | passed | 0 | 31492 | 3 | browser-H07/h01.octo.ts-H07-Make-recovery/A.json |  |
| H07/B-unknown/U1/darwin-x64/B | passed | 0 | 36118 | 2 | browser-H07/h01.octo.ts-H07-Make-recovery/B.json |  |
| H07/C/U1/darwin-x64/B | passed | 0 | 36118 | 3 | browser-H07/h01.octo.ts-H07-Make-recovery/B.json |  |
| H07/D/U1/darwin-x64/B | passed | 0 | 36118 | 3 | browser-H07/h01.octo.ts-H07-Make-recovery/B.json |  |
| H07/E/U1/darwin-x64/B | passed | 0 | 36118 | 2 | browser-H07/h01.octo.ts-H07-Make-recovery/B.json |  |
| H08/truncated/H2/darwin-x64/A | passed | 0 | 42729 | 2 | browser-H08/h01.octo.ts-H08-model-faults/A.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H08/missing-required/H2/darwin-x64/B | passed | 0 | 56305 | 2 | browser-H08/h01.octo.ts-H08-model-faults/B.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H08/wrong-type/H2/darwin-x64/B | passed | 0 | 56305 | 2 | browser-H08/h01.octo.ts-H08-model-faults/B.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H08/valid-empty/H2/darwin-x64/B | passed | 0 | 56305 | 1 | browser-H08/h01.octo.ts-H08-model-faults/B.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H09/embedded-429/H2/darwin-x64/A | passed | 0 | 45000 | 3 | browser-H09/h01.octo.ts-H09-model-faults/A.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H09/unauthorized/H2/darwin-x64/A | passed | 0 | 45000 | 2 | browser-H09/h01.octo.ts-H09-model-faults/A.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H09/cancel/H2/darwin-x64/A | passed | 0 | 45000 | 2 | browser-H09/h01.octo.ts-H09-model-faults/A.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H09/forbidden/H2/darwin-x64/B | passed | 0 | 43212 | 2 | browser-H09/h01.octo.ts-H09-model-faults/B.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H09/overload/H2/darwin-x64/B | passed | 0 | 43212 | 2 | browser-H09/h01.octo.ts-H09-model-faults/B.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H18/dsh-running/H2/darwin-x64/A | passed | 0 | 30930 | 5 | browser-H18-running/h01.octo.ts-H18-executor-recovery/A.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H18/service-running/H2/darwin-x64/B | passed | 0 | 38534 | 6 | browser-H18-running/h01.octo.ts-H18-executor-recovery/B.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H18/dsh-before-ack/H2/darwin-x64/A | passed | 0 | 28693 | 5 | browser-H18-before-ack/h01.octo.ts-H18-executor-recovery/A.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H18/service-before-ack/H2/darwin-x64/B | passed | 0 | 39963 | 6 | browser-H18-before-ack/h01.octo.ts-H18-executor-recovery/B.json | 页面发起发送、页面与接口观察的开发栈执行器；Manifest 未声明该场景的 U1 行，按 H2 行登记，页面层证据为附加 |
| H18/dsh-running/U2/darwin-x64/- | passed | 0 | 33684 | 7 | packaged-H18-dsh-running/h18.desktop.ts-H18-dsh-running/h18.json<br>packaged-H18-dsh-running/h18.desktop.ts-H18-dsh-running/trace*.zip |  |
| H18/dsh-before-ack/U2/darwin-x64/- | passed | 0 | 33691 | 7 | packaged-H18-dsh-before-ack/h18.desktop.ts-H18-dsh-before-ack/h18.json<br>packaged-H18-dsh-before-ack/h18.desktop.ts-H18-dsh-before-ack/trace*.zip |  |
| H18/service-running/U2/darwin-x64/- | passed | 0 | 35812 | 7 | packaged-H18-service-running/h18.desktop.ts-H18-service-running/h18.json<br>packaged-H18-service-running/h18.desktop.ts-H18-service-running/trace*.zip |  |
| H18/service-before-ack/U2/darwin-x64/- | passed | 0 | 36500 | 7 | packaged-H18-service-before-ack/h18.desktop.ts-H18-service-before-ack/h18.json<br>packaged-H18-service-before-ack/h18.desktop.ts-H18-service-before-ack/trace*.zip |  |
| H18/desktop-running/U2/darwin-x64/- | passed | 0 | 37198 | 7 | packaged-H18-desktop-running/h18.desktop.ts-H18-desktop-running/h18.json<br>packaged-H18-desktop-running/h18.desktop.ts-H18-desktop-running/trace*.zip |  |
| H18/desktop-before-ack/U2/darwin-x64/- | passed | 0 | 37230 | 7 | packaged-H18-desktop-before-ack/h18.desktop.ts-H18-desktop-before-ack/h18.json<br>packaged-H18-desktop-before-ack/h18.desktop.ts-H18-desktop-before-ack/trace*.zip |  |

## 哪些失败

无

## 没测什么、为什么

- not_applicable：本清单未绑定 H2 执行器；packages/opencode/test/runtime 的单测结果记录在 suites，不折算为变体结果（74 行）：H01/edit-and-test/H2/darwin-x64/-、H02/switch-stream/H2/darwin-x64/-、H02/late-reply/H2/darwin-x64/-、H03/allow/H2/darwin-x64/-、H03/deny/H2/darwin-x64/-、H03/stop-pending/H2/darwin-x64/-、H03/late-approval/H2/darwin-x64/-、H04/make-first/H2/darwin-x64/- …
- not_applicable：未实现安装包执行器（48 行）：H01/edit-and-test/U2/darwin-x64/-、H03/allow/U2/darwin-x64/-、H03/deny/U2/darwin-x64/-、H03/stop-pending/U2/darwin-x64/-、H03/late-approval/U2/darwin-x64/-、H07/A/U2/darwin-x64/-、H07/B-query/U2/darwin-x64/-、H07/B-unknown/U2/darwin-x64/- …
- not_applicable：无录制回放夹具，当前没有 H1 执行器（50 行）：H02/switch-stream/H1/darwin-x64/-、H02/late-reply/H1/darwin-x64/-、H04/make-first/H1/darwin-x64/-、H04/insight-first/H1/darwin-x64/-、H04/reversed-children/H1/darwin-x64/-、H06/before-first/H1/darwin-x64/-、H06/after-prefix/H1/darwin-x64/-、H06/missing-finish/H1/darwin-x64/- …
- not_applicable：未实现页面执行器（70 行）：H07/B-query/U1/darwin-x64/-、H10/pause/U1/darwin-x64/-、H10/restart/U1/darwin-x64/-、H10/continue/U1/darwin-x64/-、H10/disarmed/U1/darwin-x64/-、H10/make-timeout/U1/darwin-x64/-、H10/insight-timeout/U1/darwin-x64/-、H10/clear/U1/darwin-x64/- …

## 关联测试套件（不折算为变体结果）

- M3 本机安装包验收：exit 0，passed 12 / failed 0 / not_run 0（共 12 步），JUnit packaged-M3/junit.xml，证据 packaged-M3/m3.installer.ts-M3-installer-acceptance/m3.json
