# M11-0-14 重跑与重打包（BLOCKED：最终 SHA 依赖 C-4/C-1/C-7；用户范围不做最终打包）

- 日期：2026-12-19（第一百五十五～一百五十六批）；2026-12-20 刷新（第二百五十一批）；2026-12-21（第二百五十六批）
- HEAD：`0c0ad907e`（原记录）/ `199aecf3d`（2026-12-20 刷新）/ `409c02a2d`（第二百四十四批）/ `48d556617`（第二百四十九批）/ `41fb1bcc7`（第二百五十六批当前产品代码）
- 状态：**BLOCKED** — 当前 HEAD 重跑数据已齐（runtime 0.3/0.2.2 749/9/0、server 317/1/5、desktop 338/0、app 2158/278/3、sdk/app/opencode/desktop typecheck 0）；最终 SHA 重打包、最终 SHA GUI/Desktop 检查未执行；最终打包/发布授权按用户范围不做。
- 环境：`.tmp/dsh03/dsh` = DSH `0.3.0-rc.2`，`.tmp/dsh` = DSH `0.2.2-rc.5`，`.tmp/node24` = Node `24.22.3`，bun `1.3.13`

## 1. 已重跑（本轮）

| 套件 | 命令 | 结果 | 退出码 |
| --- | --- | --- | --- |
| runtime 0.3 全量 | `OCTO_DSH_BIN=.tmp/dsh03/... OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000` | **673 pass / 9 skip / 0 fail**（682 用例 / 95 文件） | 0 |
| runtime 0.2.2 全量 | 同上，`OCTO_DSH_BIN=.tmp/dsh/...` | **673 pass / 9 skip / 0 fail**（682 / 95） | 0 |
| server DSH 0.3 | `OCTO_DSH_BIN=.tmp/dsh03/... OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/server --timeout 300000` | **311 pass / 1 todo / 11 fail**（323 / 54）；11 条为基线失败（5 UI fallback + 6 DSH 模式缺口，含 R-165 Studio board 等） | 1 |
| server in-tree | 不设 `OPENCODE_RUNTIME`，同上 `test/server` | **317 pass / 1 todo / 5 fail**（323 / 54）；5 条均为基线 UI fallback | 1 |
| desktop 全量 | `bunx --bun bun@1.3.13 test --timeout 300000` | **338 pass / 0 fail**（31 文件） | 0 |
| app 全量（2026-12-20 刷新） | 同上 | **2095 pass / 278 fail / 3 errors**（2373 用例 / 225 文件，45.35s）；fail/errors 与上一次 2075/278/3 相同（+20 pass 为 M11 新增测试）；工作区含并发未提交 app 改动 | 1 |
| typecheck | `bun typecheck`（app / opencode / desktop） | 全部 exit 0 | 0 |

## 2. 本轮修复的两个基线/回归问题

1. **M11-0-10 测试在 0.2.2 失败**：0.2.2 主会话 header 不写 `agentPreset`；测试改为按 DSH 版本断言（0.3 string / 0.2.2 undefined），0.2.2 全量由 672/9/1 变为 673/9/0。
2. **server OpenAPI 参数测试**：M10-C-1 新增的 projection/log-export Hono 路由缺 `SessionID.zod` 与 query validator → 补 `SessionID.zod` + `unit`/`format` query validator；server DSH 由 310/1/12 变为 311/1/11（无新增失败）。

## 3. 未执行 / 待做

- `packages/app` 全量已跑（2095/278/3，fail/errors 与上一次一致）；工作区含另一并发工作流的未提交 app 改动，结果需注明口径。
- **现有 0.3 包验证通过（2026-12-20）**：`dist/mac-arm64/Octo Agent Dev.app` 为 DSH `0.3.0-rc.2` / Node `24.22.3`；`node scripts/verify-packaged-runtime.mjs --app …` → `PACKAGED_RUNTIME {... "usesPackagedNode":true,"healthOk":true,"rejectsMissingToken":true,"dshVersionMatches":true,"ok":true}`；`bun scripts/verify-runtime-resources.ts` → ok。
- 当前 HEAD 尚未重新打包（现有包早于 HEAD，且工作区含并发 app 改动）；最终 SHA 重打包仍待做。
- **CDP GUI 部分走查（2026-12-20）**：用 `ELECTRON_RUN_AS_NODE=` 启动 `bun run --cwd packages/desktop dev`（Electron 42 + Vite 5173 + CDP 9222），CDP 可连；页面 `/make` 停在「选择项目&版本」onboarding 弹窗。将 locale 设为 `en` 后 `document.documentElement.lang=en`、`oc_locale=en`，首次走查主壳/侧栏/onboarding 仍显示中文（`agent-sidebar.tsx`、`sidebar-shell.tsx`、`session-list.tsx`、`grouped-sidebar.tsx`、`project-info.tsx`、`dialog-project-onboarding/*` 等硬编码；`pages/make/index.tsx` 仍在飞）。**第一百八十五批已补主壳/侧栏/onboarding i18n；复走查（2026-12-20）确认这些面已英文**（截图 `/tmp/octo-gui-en-after.png`）；`make/index.tsx` 的副标题/输入占位仍中文（外部在飞）；**studio 侧栏/列表已在第一百八十六批补 i18n**。未确认弹窗、未改用户数据；已关闭本次启动的 Electron 并恢复原 locale。**C-1 四入口（受 onboarding gate 阻塞）、AT-13、D-SEC 受影响面、D12、AT-27 双页仍未完成**。
- server 全量（含 R-165②③ 修复后）待用有效 provider fixture 重跑；本轮以 `test/test-model` 直跑在 provider 依赖测试处挂起，已终止，未计入结果。
- AT-01…AT-24 在 M11 最终 SHA 上重跑/重签；最终 SHA 尚未固定（M11-B/C/D 未做）。
- M11-D 发布项（R-94 / DMG / 签名 / Windows / 真实 provider / AT-24）按用户 2026-12-20 指示不做。

## 4. 结论

- runtime 双版本、server 双口径、desktop、typecheck 的当前结果已刷新；无新增失败（server 11/5 为基线已知）。
- **M11-0-14 未完成**：0.3 打包、GUI 与最终 SHA 重签待补。

## 5. 2026-12-20 后续（M11-B S2 收口后，code HEAD `653ad9346`；server/app/desktop 在 docs HEAD `8e93357e9` 重跑；第二百零二批 jobs bridge 之后未重跑全量）

- runtime 0.3 全量：`OCTO_DSH_BIN=.tmp/dsh03/... OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime --timeout 300000` → **728 pass / 9 skip / 0 fail**（737 tests / 101 files，718.19s），exit 0。
- runtime 0.2.2 全量：同上，`OCTO_DSH_BIN=.tmp/dsh/...` → **728 pass / 9 skip / 0 fail**（737 tests / 101 files，545.90s），exit 0。
- server DSH 0.3 全量：**312 pass / 1 todo / 10 fail**（323 tests / 54 files，92.55s），exit 1；失败为 5 UI fallback + Studio board + 4 M10-C-3 preset drift（上一轮基线 311/1/11，无新增，少 1 条）。
- server in-tree 全量：**317 pass / 1 todo / 5 fail**（323 tests / 54 files，91.85s），exit 1；失败为 5 UI fallback（与基线相同）。
- packages/app 全量：**2098 pass / 278 fail / 3 errors**（2376 tests / 225 files，45.80s），exit 1；fail/errors 与上一轮 2095/278/3 相同（+3 pass），工作区含并发未提交 app 改动。
- packages/desktop 全量：**338 pass / 0 fail**（338 tests / 31 files，48.76s），exit 0。
- typecheck：app / opencode / desktop 均 exit 0。
- 当前 HEAD 仍未重打包，GUI 全路径（C-1 四入口受 onboarding gate 阻塞）、最终 SHA 重签仍待补；M11-0-14 未完成。

## 6. 2026-12-20 最新 HEAD（code `8c3e2d1d9`；board 默认 write + 混合 dispatch）

- runtime 0.3 全量：**740 pass / 9 skip / 0 fail**（749 tests / 101 files，729.22s），exit 0。
- runtime 0.2.2 全量：**740 pass / 9 skip / 0 fail**（749 tests / 101 files，579.47s），exit 0。
- server DSH 0.3 全量：**312 pass / 1 todo / 10 fail**（323 tests / 54 files，180.57s），exit 1；失败类别与基线相同（5 UI fallback + Studio board + 4 M10-C-3 preset drift）。
- server in-tree：**317 pass / 1 todo / 5 fail**（主工作树，e6577e176 已验；board 默认对 in-tree 强制 off，相关 code 未变）。
- packages/app：**2095 pass / 278 fail / 3 errors**（clean worktree 含 AT-07 标题栏入口；与 `e6577e176` 的 2094/278/3 同 278 fail/3 errors）。
- packages/desktop：**338 pass / 0 fail**（clean worktree；code 未变）。
- opencode typecheck：exit 0。

仍未重打包；GUI 全路径、C-1 四入口、最终 SHA 重签仍待补；`make/index.tsx` 的副标题/输入占位中文属外部在飞；M11-0-14 未完成。
- 第二百三十六批（code `ae2497b0e`）补 AT-07 标题栏入口组件测试 2/0；app 全量主工作树 **2101/278/3**（同 278 fail/3 errors；clean worktree 未重跑）。
- 第二百三十九批（code `d1eb65561`）AT-07 真实 DSH GUI 走查与 SyncProvider/刷新/id 契约修复；app 全量主工作树 **2102/278/3**（同 278 fail/3 errors）。
- 第二百四十批：C-1 四入口 GUI 走查——`/make` 与 `/insight` 的会话信息弹窗、Usage/Outline/Changes 页签与 Markdown/ZIP 导出可达；Usage/Outline 因当前 DSH 不提供 `sessionStats`/`turnOutline` projection 显示真实空态。
- 第二百四十一批：D12 终端面板 GUI 部分走查——`/make` 可打开 `Terminal 1` 面板与 `Terminal input`，但输入命令无可见输出；AT-25 未通过，待 in-tree/打包后的 Electron 实机复验。
- 第二百四十二批：AT-23 英文 GUI 复走查——`/make` 文件管理页签显示 `File manager`，听写按钮 aria 为 `Dictation`；但 `make/index.tsx` 的输入占位仍为中文（外部在飞受保护文件），AT-26 英文界面零中文泄漏仍未达成。
- 第二百四十三批：D12 终端 CORS 预检修复（`x-opencode-ticket` 加入两套 CORS 栈 allowHeaders）；AT-25 GUI 在 clean G2 app + DSH 0.3 / headless CDP 下通过打开/新建/关闭/拖拽/尺寸/断线重连；打包后 Electron 复验仍待。
- 第二百四十五批：Insight 英文 UI 修复（工具标题/占位/文件管理页签；code `0d30049f3`）；`/insight` 终端按钮与 shell 命令通过，headless Ctrl+Backquote 未打开、桌面菜单/真实键盘待复验。
- 第二百四十六批：UI 包消息/代码「展开/收起」i18n（code `4cb77353a`）；GUI `/insight` 显示 `Expand message`；`make/index.tsx` 占位仍中文、AT-26 仍未达成。
- 第二百四十七批：UI 包 reasoning 标题 i18n（code `48d556617`）；UI 37/0、at23 9/0、app full 2102/278/3；当前 GUI 会话未出现 reasoning part，未单独复验该标题。
- 第二百四十八批：AT-07 GUI 重启层级复验——clean G2 app + DSH 0.3，backend stop/start 后重载 app，标题栏 `Agents 4`、四节点父子层级保留，冷状态 `Unknown · 0 steps`；此后端 restart 证据由 GUI 截图关闭；仍未验证重启后 resume 子会话。

## 7. CORS 修复后 server 复验（第二百四十四批，code `409c02a2d`）

- 目的：D12 终端修复给两套 CORS allowHeaders 增加 `x-opencode-ticket` 后，确认 server 全量无新增失败。
- DSH 0.3 全量：**312 pass / 1 todo / 10 fail**（323 tests / 54 files，86.75s），exit 1；失败仍为已知 5 UI fallback + Studio board + 4 M10-C-3 preset drift。
- in-tree 全量：**317 pass / 1 todo / 5 fail**（323 tests / 54 files，76.50s），exit 1；失败仍为 5 UI fallback。
- 定向 CORS/PTY：`httpapi-cors` + `httpapi-listen` + `pty/ticket` **15 pass / 0 fail**；`packages/opencode` typecheck exit 0。
- 环境备注：server DSH 全量需要同时设置 `OPENCODE_RUNTIME_DSH_BIN`、`OPENCODE_RUNTIME_NODE_BIN`、`OPENCODE_RUNTIME_DSH_HOME`；只设置 `OCTO_DSH_BIN` 时 lifecycle 测试会报缺 runtime 配置（前文简写命令不足以启动 server DSH runtime）。in-tree 全量不依赖这些变量。
- 结论：CORS 修复在 server 两栈无回归；M11-0-14 仍因未重打包/最终 GUI/最终 SHA 未完成。

## 8. D-SEC-2 server auth 复验（第二百四十九批，产品代码 `48d556617`）

- 状态：**BLOCKED** — 当前 HEAD 重跑数据已齐（runtime 0.3/0.2.2 749/9/0、server 317/1/5、desktop 338/0、app 2158/278/3、sdk/app/opencode/desktop typecheck 0）；最终 SHA 重打包、最终 SHA GUI/Desktop 检查未执行；最终打包/发布授权按用户范围不做。
- 环境：clean G2 backend + DSH 0.3；`OPENCODE_SERVER_PASSWORD` 设置、`OPENCODE_SERVER_USERNAME=opencode`。
- `GET /config`：无凭据 **401**、错误凭据 **401**、正确 Basic **200**。
- `GET /session?directory=/private/tmp/octo-at07/workspace`：无凭据 **401**、正确 Basic **200**，返回会话列表（含 `ses_d6c3076b3ffeFICRFFkTPVqOmG`）。
- 证据：`evidence/m11-0-14/dsec2-auth-401-200.txt`。
- 结论：server 级 Basic auth 401/200 已验证；Desktop per-launch 密码/renderer 连接、D-SEC-1① 受影响面 B/C/F/H 仍待打包后 Electron 复验。

## 9. AT-13 模型切换 GUI 复验（第二百五十批，产品代码 `48d556617`）

- 测试环境：clean G2 app + DSH 0.3；临时在 `/tmp/octo-at07/config/opencode/config.json` 的 `octo-at07` provider 增加第二个模型 `at07-model-2`；backend `/provider` 返回两个模型；测试后已恢复配置，未改仓库代码。
- GUI（旧 Chrome profile，onboarding 已确认）：打开 composer 模型选择器 → `模型` 子菜单 → 列表同时出现 `AT07 Model` 与 `AT07 Model 2` → 选择 `AT07 Model 2`；composer 模型按钮与子菜单当前值均变为 `AT07 Model 2`；截图 `evidence/m11-0-14/at13-model-switch.png`。
- 未发送新的 turn，因此“下一轮实际使用新模型”未单独验证；AT-13 的首次启动/首条消息/重启长会话恢复已有证据，持续运行（soak）仍未执行。
- 结论：AT-13 的模型切换（GUI 选择）已验证；AT-13 全路径仍未完成。

## 10. AT-13 下一轮模型实际使用尝试（第二百五十一批，产品代码 `48d556617`）

- 在第二百五十批 UI 切换成功的基础上，继续尝试发送下一轮以验证实际使用新模型。
- 测试夹具：临时第二模型 `at07-model-2`；mock provider 同步改为 `/v1/models` 列出两个模型并在响应中使用请求的 model；backend `/provider` 返回两个模型；GUI composer 选择 `AT07 Model 2`。
- 操作：向 composer 输入 `at13-model-2-probe` 并点击 `data-action="prompt-submit"` 发送按钮。
- 结果：composer 出现 `Submission unconfirmed, reconciling automatically…`，等待 15 秒仍无新 assistant 回复，prompt 文本从 composer 消失；未见后端模型调用错误日志。证据 `evidence/m11-0-14/at13-model-turn-unconfirmed.png`。
- 判断：当前 clean DSH 会话的 agent/model bridge 可能仍只接受原配置模型；临时把第二模型只加到 provider 配置不足以完成端到端切换。**这是测试夹具/agent 配置限制的观察，不据此判定产品缺陷**。
- 结论：AT-13 模型切换的 **UI 选择**已验证；**下一轮实际使用新模型仍未证实**，AT-13 全路径未完成。测试配置与 mock provider 已恢复，未改仓库代码。


## 11. 当前 HEAD 全量复验（第二百五十六批，产品代码 `41fb1bcc7`）

- runtime 0.3 / 0.2.2 全量：各 **741 pass / 9 skip / 0 fail**（750 tests / 101 files；702.43s / 520.46s）。
- server DSH 0.3：**312 pass / 1 todo / 10 fail**（323 tests / 54 files，91.79s，已知基线类别）；server in-tree：**317 pass / 1 todo / 5 fail**（323 tests / 54 files，77.14s，已知 5 UI fallback）。
- app 全量：**2102 pass / 278 fail / 3 errors**（2380 tests / 226 files，46.17s；主工作树含外部并发 app 改动，已知基线）；desktop 全量：**338 pass / 0 fail**（338 tests / 31 files，48.98s）。
- typecheck：opencode / app / ui / desktop 均 exit 0。
- 证据：`m11/evidence/m11-b6/full-matrix-41fb1bcc7.txt`；G2 报告与 M11-B-6 报告已同步当前 HEAD。
- 结论：当前代码 HEAD 全量无新增失败；重打包、最终 GUI 全路径、最终 SHA 重签仍未执行；G2 仍 NOT ACHIEVED（S2/S3、AT-07 E-1 `starting`、plan Dock 残余）。


## 12. 当前 HEAD 全量复验（第二百五十八批，产品代码 `dd6fcc542`）

- runtime 0.3 / 0.2.2 全量：各 **742 pass / 9 skip / 0 fail**（751 tests / 101 files；697.45s / 524.06s）。
- server DSH 0.3：**311 pass / 1 todo / 11 fail**（323 tests / 54 files，83.27s/83.51s 两次；已知 10 条 + 1 条 `HttpApi JSON parity` 隔离 flake；该测试单独复跑 **2 pass / 0 fail**）；server in-tree：**317 pass / 1 todo / 5 fail**（323 tests / 54 files，77.43s，已知 5 UI fallback）。
- app 全量：**2102 pass / 278 fail / 3 errors**（2380 tests / 226 files，45.78s；主工作树含外部并发 app 改动，已知基线）；desktop 全量：**338 pass / 0 fail**（338 tests / 31 files，49.01s）。
- typecheck：opencode / app / ui / desktop 均 exit 0。
- 证据：`m11/evidence/m11-b6/full-matrix-dd6fcc542.txt`；M11-B-6/G2 报告已同步当前代码。
- 结论：runtime 全绿；server DSH 多 1 条测试隔离 flake（隔离复跑通过、in-tree 全量无此失败，无产品代码路径证据）；重打包、最终 GUI 全路径、最终 SHA 重签仍未执行；G2 仍 NOT ACHIEVED（S2/S3、AT-07 plan Dock 残余）。

## 8. 2026-12-21 复验（第三百五十九批，code `6e6e21f92`）

- `packages/opencode` typecheck：exit 0。
- `test/server` in-tree 全量（未设置 DSH env）：**317 pass / 1 todo / 5 fail**（323 tests / 54 files，95.89s），exit 1；5 条仍为 UI fallback 503（缺失嵌入式 UI 资产），与既有 in-tree 基线一致。
- 本次修复的 route-parameter 失败：legacy Hono `/experimental/runtime/session/:sessionID/trace` 未声明 `fromSeq`/`limit` query，与 Effect HttpApi contract 不一致；补 query validator 后 `httpapi-bridge` route-parameter 定向测试 **1 pass / 0 fail**，server 全量从 316/1/6 变为 317/1/5。
- `test/runtime`（未设置 DSH env）：**581 pass / 242 skip / 0 fail**（823 tests / 102 files，40.89s），exit 0；这是 in-tree 口径，不替代 0.3/0.2.2 DSH 全量。
- `packages/desktop` typecheck：exit 0；desktop 全量 **338 pass / 0 fail / 816 expect**（31 files，49.09s），exit 0。
- `packages/app` 最近一次全量（签收时间批）：**2152 pass / 278 fail / 3 errors**（2430 tests / 234 files，10914 expect）；app 仍含外部并发改动。
- 未重打包、未执行最终 SHA GUI 全路径、未执行 D-SEC-2/D-SEC-1① Desktop 检查。M11-0-14 仍未完成。

## 9. 2026-12-21 server DSH 0.3 复验（第三百六十批）

- 命令使用 `OPENCODE_RUNTIME_DSH_BIN=.tmp/dsh03/...`、`OPENCODE_RUNTIME_NODE_BIN=.tmp/node24`、`OPENCODE_RUNTIME_DSH_HOME=$(mktemp -d ...)`；`test/server` 全量 **317 pass / 1 todo / 5 fail**（323 tests / 54 files，90.85s），exit 1。
- 5 条失败均为与 in-tree 相同的 UI fallback 503（缺失嵌入 UI 资产）；本次未出现 DSH 模式专属失败（Studio board / preset drift 等此前失败项未复现）。
- 该结果仅证明当前 HEAD 的 server DSH 0.3 口径无新增失败；未重打包、未跑最终 SHA GUI/桌面检查。

## 10. 2026-12-21 runtime DSH 0.3 全量复验（第三百六十八批，code `2bc7e6021`）

- 命令：`OCTO_DSH_BIN=.tmp/dsh03/... OCTO_NODE_BIN=.tmp/node24 OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bun test test/runtime --timeout 300000`。
- 结果：**749 pass / 9 skip / 0 fail**（758 tests / 102 files，690.17s），exit 0。
- 环境备注：首次未设置 `OCTO_NODE_BIN` 时全部启动测试因系统 Node 20.20.2 被拒绝（597/18/125）；设置 Node 24 后重跑通过，失败均为环境原因，不计入代码回归。
- 未重打包、未执行最终 SHA GUI/桌面检查；M11-0-14 仍未完成。

## 11. 2026-12-21 runtime DSH 0.2.2 与 sdk-js typecheck（第三百七十二批，code `857cc8636`）

- `OCTO_DSH_BIN=.tmp/dsh/... OCTO_NODE_BIN=.tmp/node24 OPENCODE_RUNTIME=dsh OCTO_TOOL_BRIDGE_TEST=1 bun test test/runtime --timeout 300000`：**749 pass / 9 skip / 0 fail**（758 tests / 102 files，517.09s），exit 0。
- `packages/sdk/js` `bun typecheck`：exit 0。
- 仍未重打包、未执行最终 SHA GUI/Desktop 检查；M11-0-14 仍未完成。

## 13. 2026-12-21 owner 解锁后当前 code 复验（第三百七十九批）

- 当前 code HEAD `71230c986`；用户确认不需要最终打包与发布。
- 已重跑：runtime DSH 0.3/0.2.2 各 **749 pass / 9 skip / 0 fail**；server in-tree / DSH 0.3 各 **317 pass / 1 todo / 5 fail**（5 UI fallback 503）；desktop **338 pass / 0 fail / 816 expect**；app **2160 pass / 278 fail / 3 errors**（2438 tests/234 files，10975 expect）；app/opencode/desktop/sdk-js typecheck 0。
- 已补：C-1 Dock/Card→Workbench DAG 联动、C-4 owner 接受 titlebar 替代挂载、C-7 DONE、AT-26 英文界面、M11-C 全项 DONE、M11-0-16 DONE。
- **仍未执行**：最终 SHA 重打包（用户明确不做）、最终 SHA 打包后 GUI/Desktop per-launch 检查（D-SEC-1①）；真实长会话 soak 未执行。
- M11-0-14 仍为 BLOCKED/未执行上述范围；不宣称完成。
