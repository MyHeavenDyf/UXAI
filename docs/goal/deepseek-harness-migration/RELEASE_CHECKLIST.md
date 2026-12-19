# 发布检查清单

> **⚠️ 口径更新（2026-12-18，M10-J-6）**：本文状态为**阶段 9 / 第七轮**口径。文中「本轮改动全部在工作区：未提交」
> 等表述**仅描述当时状态**；M8 / M9 / M10 批次此后**已在本地提交**（`3c0271eca`、`f64ae0e70`），
> **仍未推送、未合入 dev、不发布**。当前发布相关证据见 `TEST_MATRIX.md` §31（打包 `--dir` 验证通过；
> DMG / 签名公证 / GUI 冒烟 / Windows 仍未执行）。


**状态：** 骨架，阶段 9 使用。发布评审必须逐项签署。

> **状态图例（第七轮评审 §5.2 要求）：**
> - `[x]` + **通过**：本分支已执行并有证据；
> - `[x]` + **豁免**：用户明确不在本阶段范围（R-33 等），或已接受风险；
> - `[ ]` + **发布前**：尚未执行，正式/对外发布前必须完成。
>
> 本节状态与 `FINAL_ACCEPTANCE.md` / `TEST_REPORT.md` / `RISK_REGISTER.md` 保持一致：
> **macOS x64 候选交付版本：通过；正式对外发布：仍需完成"发布前"项。**

## 1. 构建与产物

- [x] `packages/opencode` CLI/server 构建成功 — **通过**（turbo 9/9）
- [x] 桌面端构建成功（macOS x64） — **通过**（`.app`/`.zip`/`.dmg`）
- [x] 桌面端构建成功（macOS ARM64、Windows x64） — **豁免**（R-33：仅 macOS x64）
- [x] DSH runtime 随包分发正确（版本与锁定版本一致） — **通过**（0.2.2-rc.5，manifest）
- [x] `extraResources` 完整（skills、plugin-sdk、DSH、许可） — **通过**（afterPack + verifier）
- [x] 安装包体积增量 ≤ 150 MB — **豁免**（DSH 闭包 840 MB；R-38 已接受）
- [x] 冷启动增量 ≤ 300 ms — **通过**（冷启动中位 5531→3645 ms，无退化；绝对值非增量口径）

## 2. 签名与公证

- [x] macOS hardenedRuntime / entitlements / notarize — **豁免**（用户不要求签名/公证）
- [x] Windows 签名 / Azure Trusted Signing — **豁免**（平台不在范围）
- [x] 原生模块与随包运行时签名 — **豁免**（同上）
- [x] 自动更新可用且 runtime 版本一致 — **豁免**（不做安装/升级验收）

## 3. 发布流水线

- [ ] `.github/workflows/publish.yml` Electron 任务生效 — **发布前待验证**（2026-12-16，第九轮评审 P0-08）。此前的"通过"不成立：流水线曾直接调用 `npx electron-builder`，绕过 `package*` 脚本上的 `verify-runtime-resources` 门禁，且没有任何步骤暂存 DSH / Node 运行时资源，`afterPack` 必然抛错。现已改为：先 `stage-runtime-resources`（资源位置取自仓库变量 `OCTO_DSH_SOURCE` / `OCTO_DSH_NODE_BIN`）、再 `verify-runtime-resources`、打包走 `package:prod|beta` 脚本。**仍待完成**：在仓库变量中配置 DSH 闭包来源，并实际触发一次流水线确认 Electron 产物生成
- [x] 产物校验（`verify-artifact-delivery` / `verify-packaged-runtime`）通过 — **通过**（`PACKAGED_RUNTIME ok:true`）
- [x] channel 与 appId 正确 — **通过**（dev 构建）
- [x] 发布说明已注入 — **通过**（`releaseNotes`）

## 4. 质量

- [x] P0 测试全部通过，无 P0/P1 缺陷 — **通过**（R-53 签收、R-56 中风险跟踪）
- [x] 回归基线通过 — **通过（如实披露）**：分块 3,549/132 与基线 3,441/138 同源；见 TEST_REPORT
- [x] 故障注入清单全部场景通过 — **通过（本阶段范围）**：跨进程恢复/撕裂尾/审批冻结
- [x] 60 项 Benchmark 与压缩专项达标 — **豁免**（用户不要求更大规模真实负载；R-48 已接受）
- [x] 性能指标符合任务书 §11 — **部分**：TTFT/工具延迟无阶段 0 基线；R-56 中风险
- [ ] 8 小时稳定性测试（当前运行时代码） — **未在本轮重跑**：旧树结果 77,790 turn / 0 失败 / 518 重启仅由内存采样判定
      （2026-12-16 P1-36），须用 `soak-acceptance.mjs --log` 重跑；本轮无发布计划（2026-12-17 用户决定），不阻塞本轮工作。
      结论与 §12.1 表格、§12.2「发布前」条目统一。

## 5. 数据

- [x] 历史会话迁移验证通过 — **通过（隔离夹具）**（MIGRATION_REPORT 4 pass）
- [x] 回滚演练完成（打包 app + in-tree 单测） — **通过**（ROLLBACK §5）
- [x] 会话级 runtime 标记正确写入 — **通过**（`runtime_session_map` / capability matrix）
- [x] 迁移备份与恢复路径可用 — **通过（文档化）**（ROLLBACK §3）
- [ ] 真实用户数据副本只读演练（图片/附件/长会话/回滚一致性） — **发布前**

## 6. 安全与合规

- [x] `SECURITY_REVIEW.md` 结论为通过 / 有条件通过 — **通过**（阶段 9 复评）
- [x] 遥测默认行为已审计 — **通过**（`DSH_TELEMETRY_DISABLED=1`）
- [x] 许可与供应链检查通过 — **通过**（THIRD_PARTY_NOTICES；法务复核见 R-59）
- [x] 无密钥或敏感配置泄漏 — **通过**（diff 扫描；fetch-debug 脱敏）

## 7. 文档

- [x] 迁移说明、回滚说明、发布说明齐备 — **通过**（MIGRATION_REPORT/ROLLBACK/FINAL_ACCEPTANCE）
- [x] 用户可见行为变更已说明（取消语义、审批、附件、模型选择） — **通过**（FINAL_ACCEPTANCE §2/§5）
- [x] 支持与回滚 SLA 明确 — **豁免**（内部候选交付；正式发布前定义）

## 8. 签署

```markdown
- 发布负责人：
- 日期：
- 结论：发布 / 暂缓
- 遗留风险：
```

## 9. 阶段 9 验收状态（2026-12-13，第二轮，追加记录）

> 本节由阶段 9 追加，**不替换**上面第 1–8 章的签署项；签署仍需逐项完成。

### 9.1 门禁映射

| 门禁 | 命令 / 证据 | 第二轮结果 |
|---|---|---|
| 构建 | `bun turbo build --continue`（`~/dsh-spikes/phase9b/build/`） | **8/9**，唯一失败 `@opencode-ai/console-app#build`（R-34 / D-047） |
| opencode 分块回归 | `~/dsh-spikes/phase9b/run-chunks.sh` + `resume.sh`（每目录独立进程；root 显式列出根级文件） | 41 个 junit：**3441 用例 / 138 失败**；基线 3383 / 142；**新增失败 0**、消失 4 |
| 真实 DSH 集成 | `OCTO_DSH_BIN=… OCTO_TOOL_BRIDGE_TEST=1 … test test/runtime` | **172 pass / 8 skip / 0 fail**（655 断言） |
| 其他包 | `~/dsh-spikes/phase9b/other.sh` | core 207/2、core-studio 42/0、ui 32/0、app 328/0、app-voice 14/0、app-studio 315/0、desktop 212/0（与基线一致） |
| 性能 | `~/dsh-spikes/phase9b/perf.sh`（5 次冷启动，空闲机器复测） | 冷启动中位数 **5759 ms**（基线 5531）；ready RSS 494 MB（基线 468）；操作后 1083 MB（基线中位 939 / 最大 1209）→ 无显著退化，记为观察项 |
| typecheck | 各包 `bun typecheck` | 通过 |
| 含 provider 的 benchmark | `packages/opencode`：`OCTO_BENCH_BASE_URL/API_KEY/MODEL=… bunx --bun bun@1.3.13 run script/benchmark-provider.ts` | 5 轮：TTFT p50 **1415 ms** / p95 2420 ms；整轮 p50 1420 ms / p95 2423 ms（模型未触发工具调用） |
| 真实 provider 委派 | `script/verify-delegation-provider.ts` | **待重跑（2026-12-16，第九轮评审 P0-09）**：此前的"通过"（`subagent` + `agent_preset: octo_make` → 子会话创建；23 个 preset、0 broken；allowlist 漂移为空）由一个恒 `exit 0`、无断言的脚本产出，不构成证据。脚本已补断言（子会话存在、`subagentCalls ≥ 1`、0 broken、漂移为空，否则非零退出）；**发布前**须用修正后的脚本重跑并记录非零退出码检查 |
| 运行时启动延迟 + soak | `packages/opencode`：`OCTO_DSH_BIN=… bunx --bun bun@1.3.13 run script/measure-runtime.ts --soak-minutes 20` | 启动中位数 **1373 / 1492 ms**；soak **7200 turn / 0 失败 / 48 次重启 / RSS 峰值 491 MB** |
| Electron 主进程冒烟 | `packages/desktop`：`OCTO_DSH_BIN=… OCTO_REPO=… ./node_modules/.bin/electron scripts/electron-runtime-smoke.cjs` | **3/3 `ok: true`**（Electron 42.0.0 父进程 + 真实 Node 24.19.0 子进程，缺 token → 401） |
| 生成 SDK | `packages/sdk/js/script/build.ts` | 已提交 `7c7678229`；两次生成一致 |

### 9.2 环境异常（非本分支回归，已复核）

- `tool` 分块首轮 **Bun panic**（`Illegal instruction`，RSS 2.69 GB，"This indicates a bug in Bun, not your code"）→ 重跑 **357 用例 / 3 失败**（与基线一致）。
- `snapshot` 分块 **SIGABRT（exit 134）**、无 junit；**在阶段 9 首轮状态的提交 `d206b3483` 上同样复现**（`git checkout d206b3483 -- packages/opencode packages/octo-runtime` 后重跑仍 134）→ 归类为环境/工具链问题，不计为本分支回归；该分块在首轮曾 53 用例全通过。

### 9.2b 第三轮评审整改（2026-12-14）

已落地：DSH 默认 Runtime（D-062）、Benchmark 四缺陷与场景拆分、读模型游标/有界并发/单飞、
submit 控制面判定 + 会话级串行锁、长程任务启动自恢复 + 真实跨进程恢复测试、非图片附件准入、
实时事件总线桥接（D-063）、Studio 同步节流、Electron 冒烟随包模式与退出清理、文档与数据统一。
根构建 **9/9**（新增 `opencode#build → @opencode-ai/app#build` 顺序依赖）。

### 9.3 仍未执行（发布前必须执行或由产品显式接受）

- renderer/UI 级 Electron E2E（主进程冒烟已通过，见 §9.1 与 `packages/desktop/scripts/electron-runtime-smoke.cjs`）
- ~~token 级增量桥接~~（D-064：catch-up 方式发布 `message.part.delta`，id 与读模型一致；逐 token 实时需 DSH 暴露提交前身份）
- 8 小时稳定性（已完成：77,790 turn / 0 失败 / 518 重启；R-56 降级为中）
- ~~更大规模真实负载压力~~（用户决策 2026-12-14：不需要；已保留小规模与 soak）
- ~~正式安装包验收~~（用户决策 2026-12-14：不需要；主进程冒烟含随包模式与退出清理作为替代证据）

### 9.4 已知差异（已处置）

- ~~R-34~~ 已关闭（视频区块删除，console-app 构建通过；根构建 9/9）
- ~~R-44~~ 已关闭（stub + **真实 provider** 委派验证通过；allowlist 漂移检测已实现）
- R-46：实时增量未接产品 `/event`（D-057 决定暂不接入）；非图片附件降级为文本占位
- ~~R-48~~ / ~~R-38~~：用户已接受（D-058）
- ~~R-33~~：发布范围收窄为 macOS x64（用户决策 D-058）

## 10. 发布动作（用户已授权，2026-12-14）

- [x] 分支已推送：`origin/exp/harness-base-switch`（**65 个提交领先 `origin/dev`**，且已把 `origin/dev` 合并进来，0 behind）
- [x] **不合并 `dev`**（用户决策 D-061）：在 `exp/harness-base-switch` 上持续演进；结论已写入任务书第十七章
- [x] **不打 tag / 不发布**（用户决策 2026-12-14）：分支在 origin 上演进即可
- 永不 force push、不改写历史。

后续同步方式：定期 `git merge origin/dev` 保持与上游一致（不 rebase、不 force push）。

### 10.1 合并后验证记录（2026-12-14）

- 与 `origin/dev` 合并两次（第二次无冲突）；冲突解决：`httpapi/api.ts`、`httpapi/server.ts` 同时保留 RuntimeApi（我方）与 ScheduleApi（上游）；`httpapi-bridge.test.ts` 同步 Effect-only 白名单（`/global/update-readiness` 本分支已双后端实现）
- 合并后：opencode / app / ui typecheck 通过；`test/runtime` **91 pass / 8 skip / 0 fail**；`test/server` **257 用例 / 12 fail**（与合并前一致；`origin/dev` 同口径为 **16 fail**）

## 11. 第五轮评审整改后的验收状态（2026-12-14）

| 项目 | 结果 | 证据 |
|---|---|---|
| 根构建 | **9/9 successful** | `bun turbo build --continue`（tasks 9/9，含 desktop） |
| Runtime 专项 | **172 pass / 8 skip / 0 fail**（655 断言） | `test/runtime`（含双 Workspace、CRUD、工具策略与工具面集成） |
| Desktop runtime env | 8 pass | `packages/desktop/src/main/runtime-env.test.ts`（含随包 plugin root、无 provider/model 仍启用） |
| 类型检查 | opencode / app / desktop 全通过 | `bun typecheck`（tsgo） |
| 8h soak（当前运行时代码） | **待按新验收脚本重跑**（2026-12-16 第九轮评审 P1-36：旧结果仅由内存采样判定，未校验 soak 日志；`soak-acceptance.mjs` 现已要求 `--log` 并提供 failures/turns/restarts 判据）：**77,790 turn / 0 失败 / 518 重启**；`ps` 峰 1.30 GB（DSH）/1.12 GB（host）；按 footprint 判据 R-56 **降级（中）**（host +13.4% 通过；DSH 重启峰值 1.31× 不通过） | `SOAK {"minutes":480,"turns":77790,"failures":0,"restarts":518,"peakRssKb":1448168}`；`soak-acceptance.mjs` → DOWNGRADE |
| 真实模型 | provider benchmark + 真实 provider 委派通过；UI 内模型选择流程仍待收口 | `script/benchmark-provider.ts`、`verify-delegation-provider.ts` |
| UI E2E（隔离环境、真实 Electron、打包资源 + 真实模型） | **12/12 PASS（2026-12-15，soak 完成后最终 HEAD）**：启动、隔离工作区、server 连接、DSH 会话创建/列出/打开、composer、真实回答渲染、不重复、刷新保留；`OCTO_E2E_PACKAGED=1` 取 `.app/Contents/Resources`；重复断言已修正（排除用户 prompt） | `~/dsh-spikes/e2e/e2e.mjs`、`/tmp/final-e2e2.log`；D-086 |
| 可发布产物（unsigned） | **通过**：`.app`（1.6 GB）、`.zip`（573 MB）、`.dmg`（733 MB，hdiutil）均含随包 DSH 0.2.2-rc.5 + Node 24.19.0 + 8 插件 + manifest；随包 Node 可启动随包 DSH（`--version` = 0.2.2-rc.5）；asar 未重复打包 runtime；DMG 挂载验证通过 | D-092、`/tmp/octo-package-dir4.log`、`/tmp/octo-package-dmg.log` |
| 回滚模式演练（packaged .app） | **通过（2026-12-15）**：`OPENCODE_RUNTIME=in-tree` 启动打包 app → 侧车不启动 DSH、环境固定 in-tree、UI 正常渲染；仅 soak 自身 DSH 进程存在 | `rollback.log`、`ROLLBACK.md` §5 |
| 打包 .app 直接启动（DMG 复制） | **通过（2026-12-15）**：从 `.dmg` 复制出 `.app` 后直接启动，窗口渲染 Octo Agent 主界面（侧栏/模型选择/引导对话框，截图 `/tmp/packaged-app-shot.png`），侧车日志 `dsh runtime { enabled: true }`；非核心的 `record/logger` 上报请求因未配置上报端点在隔离环境返回 500（环境性，不影响会话/UI） | `dist/octo-desktop-mac-x64.dmg`、`/tmp/packaged-app-shot.png` |
| 随包 runtime 控制面（可复现） | **通过**：`node scripts/verify-packaged-runtime.mjs` → `PACKAGED_RUNTIME {node:"24.19.0",dsh:"0.2.2-rc.5",usesPackagedNode:true,healthOk:true,sessionItems:0,rejectsMissingToken:true,licenseAssets:6,ok:true}` | `packages/desktop/scripts/verify-packaged-runtime.mjs`、`PACKAGED_RUNTIME` 输出 |
| 第三方许可 | **通过**：599 包清单（508 MIT / 54 Apache-2.0 / 16 BSD-3 / 11 ISC / 3 MPL-2.0 / 1 LGPL 等）；Node/DSH/LGPL/GPL/MPL 文本随包；LGPL 动态库可替换并给出源码地址；建议对外分发法务复核（R-59） | `THIRD_PARTY_NOTICES.md`、`THIRD_PARTY_PACKAGES.md`、`Resources/licenses/` |
| 干净安装（无默认 model） | **通过（2026-12-15）**：provider 已配置但无顶层 `model` 时，`GET /session` 与 `/experimental/session` 返回 **200 `[]`**（此前 500）；携带 `model` 的首个 prompt 以该模型启动 runtime（stub 返回 OK）；回归测试 `model-bootstrap.test.ts` 2 pass；**打包 app 实测**（真实用户配置、无顶层 model）：`/session` **200**（1 条）、`/experimental/session` **200** | D-094、`test/runtime/model-bootstrap.test.ts` |
| 凭据与数据治理 | **通过**：分支 diff 无 `sk-*` / AKIA / 私钥；无 `.env` 入库（仅 `.env.example` 示例域名）；provider 凭据只经环境变量，未写入 DB/日志（fetch-debug 对 key/token/secret/password/auth 脱敏） | `git diff origin/dev...HEAD` 扫描、`packages/opencode/src/provider/provider.ts:145-170` |
| 分块回归（私有 bun，HEAD `c77535198`） | **43 块 / 3,549 用例 / 132 失败；无可归因于本分支的回归** | `~/dsh-spikes/phase9g`：runtime 181/0、server 257/12（基线 12）、schedule 30/0、root 21/0；agent 块 JUnit 偶发 SIGILL，复跑 63/2 = 基线；config/studio 单跑 3/3，session 新增 5 条在未改动的 `prompt.test.ts` 且停 soak 后 4 条通过；真实修复 control-plane/format/mcp/tool |

**无阻塞项**：R-53 顶层 preset 限制已显式签收（D-093，上游依赖）；R-56 的 8h 复测已完成并降级为「中」（宿主无持续泄漏；DSH 重启峰值随累计历史增长，后续见 RISK_REGISTER）。P1-05/P1-06 已关闭；UI E2E（真实模型）通过。


---

## 12. 第十一轮（DSH 生产交付，2026-12-17）

> 本节记录 `exp/harness-base-switch`（+ 本地集成分支 `exp/harness-integration`）在第十一轮
> 长程任务书下的发布前状态。**未推送、未合入 dev、未发布。**

### 12.1 构建与产物

- [x] **通过**：`packages/opencode` 与 `packages/app` 的 `bun typecheck` 均通过（集成树）。
- [x] **通过**：macOS arm64 打包成功（修复 `afterPack` 用数字枚举与字符串比较导致 100% 失败的缺陷）。
- [x] **通过**：`verify-packaged-runtime` —— 随包 Node 24.22.3 + DSH 0.2.2-rc.5，健康检查 OK、无 token 被拒、6 份许可资产齐全。
- [x] **通过（2026-12-17 08:00 收尾重打包）**：三轮评审修复全部完成后**重新构建并打包**，产物与当前代码一致；
      `verify-packaged-runtime` 与 Electron 42 打包冒烟再次通过（`usesBundledNode=true`、
      `childExitsWhenParentCloses=true`）；zip（493 MB）与 DMG（962 MB，hdiutil）已按新 `.app` 重新产出并验证内容。
- [x] **通过**：Electron 42 打包冒烟 —— control plane 正常、`usesBundledNode=true`、**`childExitsWhenParentCloses=true`**（退出无残留 DSH 子进程）。
- [x] **通过**：ZIP 产物 `octo-desktop-mac-arm64.zip`（493 MB / 102,345 文件，含随包 runtime 清单）。
- [x] **通过（变通）**：DMG 产物 `octo-desktop-mac-arm64.dmg`（951 MB）—— 由已验证的 `.app`
      经 `hdiutil create -srcfolder`（含 `/Applications` 符号链接）产出；已挂载验证：应用与
      随包 `runtime-manifest.json`（DSH 0.2.2-rc.5 / Node 24.22.3）完整。
- [ ] **发布前**：electron-builder 自带 DMG 步骤仍失败（挂载卷内创建 `/Applications` 符号链接时
      `OSError: [Errno 28]`，宿主磁盘尚有 1.7 TiB）。`.app` 体积 1.8 GB（DSH 闭包 1.0 GB +
      Node 116 MB + Electron Frameworks 266 MB），疑与按应用体积估算的卷大小不足有关；
      发布流水线需改用上述 hdiutil 路径或修复卷尺寸策略。
- [ ] **发布前**：签名与公证（本轮为 unsigned）。

### 12.2 质量门禁

- [x] **通过（2026-12-16 集成时口径）**：`test/runtime`（真实 DSH + tool-bridge/model-matrix opt-in）**300 pass / 0 fail**；
      2026-12-17 M7 加固后本机（无 `OCTO_DSH_BIN`）为 **259 pass / 134 skip / 0 fail**（55 文件），见 `TEST_MATRIX.md` §27。
- [x] **通过**：B01–B18 复现测试全部翻转或以反证关闭；M2 真实 DSH 双子代理委派验收 7 例全绿。
- [x] **通过**：CI `dsh-runtime` job 改为**始终运行**（原先被仓库变量门控，缺环境即跳过 → 底座未被测试却报绿）。
- [x] **通过**：全量套件回归对比（集成树 128 失败 vs 基线 125；差异均为单跑通过的不稳定用例）。
- [x] **通过（2026-12-17）**：**8 小时 soak** —— 208,203 turn / **0 失败** / 1,388 次重启；
      启动延迟中位 1579 ms。**附带发现峰值内存随累计历史增长至 1.63 GB（→ R-94）**。

### 12.3 性能（详见 `TEST_MATRIX.md` §11/§12）

- [x] **通过**：50k turns 恢复 **resume 1.09s**（基线 ≤1.5s）。
- [ ] **需决策**：50k 恢复 **RSS 582MB**（基线 ≤480MB，超出约 21%）——按任务书不得因环境不同降低门槛。
- [ ] **需决策**：DSH 本地请求比 in-tree 慢数十毫秒（HTTP 口径 p95：prompt 107ms vs 2ms、list 26ms vs 2ms），
      相对值不满足「p95 不高于 dev 基线 20%」，绝对值每次请求 ≤110ms。
- [x] **通过**：修复全局会话列表为无会话目录启动 runtime 的缺陷（DSH list p50 2166ms → 21ms）。
- [ ] **发布前**：首 token 延迟、真实 provider 端到端延迟（需凭据）。

### 12.4 安全与数据

- [x] **通过**：模型侧 `force` 移除，产品端一次性限时授权；task bridge 凭据不再下发模型侧；
      MCP 桥改为宿主代理（list 不含任何凭据）；签收身份由宿主提供；模型侧完成需宿主证据。
- [x] **通过**：删除会话不再停共享 Runtime；已物化会话的历史丢失显性化；实时/历史投影一致。

### 12.5 阻塞项

- [x] **通过（2026-12-17）**：真实 provider 模型矩阵 —— 读取用户 opencode 配置，2 个 provider /
      **42 个模型**（DeepSeek / GLM / Qwen / Kimi / MiniMax / Doubao / Hunyuan）；
      **基础轮 40/42、工具轮 42/42**、1 个 reasoning 模型通过。两个未通过基础轮的是模型自身的
      指令遵循偏差（turn 正常提交），非 DSH 缺陷。详见 `TEST_MATRIX.md` §24。
- [x] **通过（2026-12-17）**：真实 provider 错误路径（错误模型 id / 错误 API key → 401）均被判为
      永久失败、不进入 AT19 等待重试；**真实模型下的子 Agent 委派端到端可用**
      （模型用 DSH 原生 `task`，子会话被映射并关联到父会话）。详见 `TEST_MATRIX.md` §25。
- [x] **通过（2026-12-17）**：限流路径 —— 本地 stub 返回**真实 HTTP 429** 并走完整 DSH turn，
      计划进入等待（`retryAt ≈ 60 s`）。**本轮由此发现并修复一个分类缺陷**：真实 429 经 DSH 上报为
      `{ code: "MODEL_ERROR", message: "Rate limit reached for requests" }`（无 status、代码通用），
      上一轮把 message 中的限流词去掉后真实限流被误判为永久失败；已补回无歧义短语并固定单测。
- [x] **通过（2026-12-17）**：长上下文 —— 108,202 字符提示完整存储（无截断），模型读出首尾标记。
- [ ] **未覆盖**：真实 provider 自身的额度/限流（无法在不制造真实故障的前提下构造；
      等价路径已用本地 stub 的真实 429 走完整 turn 验证）。
- [ ] **BLOCKED**：Windows 打包与运行 —— 无 Windows 环境。
- [ ] **BLOCKED**：跨域分页头浏览器可读性、DSH fork title 的运行时验证（需真实客户端）。

### 12.6 灰度与回滚

- [x] **已写**：`GRAY_RELEASE_ROLLBACK.md` —— 开关与默认值（DSH 为默认，`OPENCODE_RUNTIME=in-tree`
      回退）、按进程/用户放量步骤、监控指标与告警线（基于本轮实测基线）、回滚步骤与数据处理
      （映射/投影/DSH 日志都不会被清理，切回即恢复）、演练清单、已知代价。
- [x] **通过（本机演练）**：`script/rehearse-rollback.ts` 三进程真实演练——回滚后会话从列表
      消失、映射与投影**未被清理**、切回 DSH 后会话与历史（4 条）完整恢复。
- [ ] **发布前**：预发环境（含打包桌面端）再演练一次，并检查回滚期间的残留子进程。

### 12.7 签署

- [x] **用户决定（2026-12-17）：不授权合入 dev，不合入、不推送。**
- [x] **用户决定（2026-12-17）：两项性能预算（R-92 / R-93）本轮不优化，登记为遗留事项。**
- [x] **用户决定（2026-12-17）：不灰度放量**（回滚手册已演练，仅作为参考保留）。
- [x] **用户决定（2026-12-17）：不做签名与公证**，产物保持 unsigned。
- [x] **用户决定（2026-12-17）：后续基线分支为 `exp/harness-base-switch`**（`exp/harness-integration` 仅作集成参考保留）。

### 12.8 M7 生产可靠性加固（2026-12-17）

- [x] **通过**：M7-1 授权过期可重新确认；M7-2 Session → Runtime 身份绑定；M7-3 Dispatch 状态机（含 M7-5/6/7）；
      M7-4 副作用失败不自动重放。依据 `M7_RELIABILITY_TASKBOOK.md`，登记为 `RISK_REGISTER.md` R-95…R-100 + R-127（原误编为 R-94，2026-12-18 去重）与 `DECISIONS.md` D-116。
- [x] **通过（本机回归）**：`test/runtime` **259 pass / 134 skip / 0 fail**（55 文件，skip 来自未设置 `OCTO_DSH_BIN`）；
      `packages/app` 任务中心 **14 pass / 0 fail**；`bun typecheck`（opencode + app）通过。
- [ ] **待补（需真实 DSH 环境）**：双 Runtime 崩溃恢复与进程级 Dispatch 故障注入；本轮用已过期租约/回执状态构造覆盖了状态机与 fencing。
- [ ] **不在本轮**：8h soak 重跑、签名公证、Windows（均按 2026-12-17 用户决定）。
- [x] **通过（本机打包，2026-12-17，仅本机 macOS arm64）**：`.app`（1.7 GB）+ `octo-desktop-mac-arm64.zip`（489 MB）；
      `verify-packaged-runtime` → `PACKAGED_RUNTIME {… "ok":true}`；打包产物含 M7 改动。详见 `TEST_MATRIX.md` §27.1。
- [ ] **未产出**：DMG（electron-builder 的 dmg-builder 与直接 `hdiutil create` 在本环境均失败，属环境限制）；
      `dist/` 中 2026-12-16 的旧 DMG 不含本轮改动。GUI 启动冒烟未做。

## 13. 第十三轮 M8（2026-12-17）

> 状态图例同 §1。本轮改动**全部在工作区**：未提交、未推送、未合入 dev、不发布。

- [x] **通过**：M8-0…M8-E（逐项见任务书 §11；测试见 `TEST_MATRIX.md` §28）。
- [x] **通过**：兼容矩阵（M8-F）—— `capability.ts` 成为单一事实源，501 应答里的 `supported` 列表由矩阵派生（此前手写列表宣称支持 `session.share`，而该路由返回 501）；矛盾的 `RUNTIME_UNSUPPORTED_OPERATIONS` 死导出已删除；`test/runtime/capability.test.ts` 5 pass。
- [x] **通过**：运行时暂存 manifest 记录被拷贝 node 的 `platform` / `arch`（本机 `platform: darwin, arch: arm64`），`verify-runtime-resources: ok`；`afterPack` 与 verify 同时比对 platform 与 arch。
- [x] **通过（本机 macOS arm64，unsigned）**：`bun run prebuild`（47 个迁移，含 M8 新增的两个）→ `bun run build` → `bun run package:dev`；产物 `dist/mac-arm64/Octo Agent Dev.app` + `octo-desktop-mac-arm64.zip`（493 MB）；`node scripts/verify-packaged-runtime.mjs --app "dist/mac-arm64/Octo Agent Dev.app"` → `PACKAGED_RUNTIME {… "usesPackagedNode":true,"healthOk":true,"ok":true}`；`app.asar` 含 M8 逻辑（`needs-operator` / `route-unknown` / `autoContinuePrompt`）。
- [ ] **未产出**：DMG —— dmg-builder 在本环境创建 `/Applications` 符号链接时报 `OSError: [Errno 28] No space left on device`（与 M7 记录的环境限制一致）；`dist/` 中 2026-12-16 的旧 DMG **不含**本轮改动。
- [ ] **未做**：GUI 启动冒烟与长程任务实操；8h soak 重跑；签名与公证；Windows / x64 打包（均按既有范围决定）。
- [ ] **发布前**：R-92 / R-93 性能预算（用户已决定本轮不优化）；M8 新登记的 R-101…R-105 见 `RISK_REGISTER.md`。
- **结论：不发布**（未获授权）。

## 14. 第十五轮 M10 收口（2026-12-18，条目级重签）

> 状态图例同 §1。本节按 M10 的实际执行态**逐项重签**；历史小节（§9–§13）保持原样不改写。
> 结论：**不发布**（未获授权；且下列「发布前」项未完成）。

| 项 | 状态 | 证据 / 缺口 |
|---|---|---|
| 回归基线（runtime，真实 DSH） | [x] **通过** | `test/runtime` **636 pass / 9 skip / 0 fail**（645 用例 / 93 文件，exit 0）；基线 `02bd77c9c` 504 / 9 / 0。`TEST_MATRIX.md` §35 |
| 回归基线（server） | [ ] **部分** | `test/server` **314 pass / 1 todo / 5 fail**；5 条全为 **UI fallback**（fork 已改 503，测试仍断言旧代理）→ 待裁决 **D17**；CORS ×2 本轮已清零 |
| 回归基线（app / desktop） | [x] **通过（无新增失败）** | app `2041 pass / 278 fail / 3 errors`（基线 1913 / 278 / 3，逐条失败名比对**无新增**）；desktop `241 pass / 0 fail` |
| 类型检查 | [x] **通过** | opencode / app / desktop / **sdk-js** `bun typecheck` 全 exit 0 |
| 打包（`--dir`） | [x] **通过** | staging → build-node → verify-runtime-resources → electron-vite → `electron-builder --dir` → verify-packaged-runtime 全 exit 0；`PACKAGED_RUNTIME {node 24.22.3, dsh 0.2.2-rc.5, healthOk true, ok true}`；安装包不含 `octo-task-bridge`（M10-A-10） |
| 打包（DMG） | [ ] **未执行** | 历史记录为环境限制（dmg-builder 建 `/Applications` 符号链接时报 `Errno 28`）；本轮磁盘可用 1.7 Ti，**soak 结束后重试**（M10-J-1） |
| 签名与公证 | [ ] **豁免** | 沿用既有范围决定（不签名、不公证、不发布） |
| GUI 启动冒烟 / 用户路径 | [ ] **BLOCKED（环境）** | 无 GUI、无浏览器自动化（`agent-browser`/playwright/puppeteer 均未安装）；`UI_PARITY.md` 实机验收同因 BLOCKED（R-153） |
| 8h soak | [ ] **进行中** | M10-J-2：`measure-runtime.ts --soak-minutes 480` + `soak-monitor.sh`（2026-12-18 12:47Z 启动）；判据 `soak-acceptance.mjs`（R-56）。结论待出 |
| 长历史性能分项复测 | [x] **通过（stub 口径）** | `m10/M10-J-2.md`：启动不随历史变重；冷首轮 50k ≈7.9s（p95 8.4s）→ 十秒级卡顿的可解释来源；真实 provider TTFT 未执行 |
| 数据迁移对账（脱敏副本） | [ ] **BLOCKED（需授权）** | M10-J-3 / AT-12 |
| 迁移器与旧会话 | [x] **通过 + 缺陷已修** | 迁移会话重启后不可用已修（protected head `system/message`）；`--remigrate` 入口就绪；**已迁移旧会话不自愈**，需重迁（R-137 / R-146） |
| 失败 triage | [x] **通过** | `m10/M10-J-4.md`：10 条失败在干净基线与 dev 同样失败 → 本分支零引入；已修 3 条陈旧测试 |
| 证据可信度 | [x] **通过** | `m10/M10-J-5.md`：委派校验脚本可失败（注入 → exit 1）、打包冒烟断言真实可失败、CI fail-not-skip + skip 白名单门禁、`publish.yml` 新增 `verify-packaged`；**两个 workflow 未实际运行验证** |
| 账本一致性 | [x] **通过** | `m10/M10-J-6.md`、`m10/README.md` 四向核对、`m10/AT_CHECKLIST.md`、`m10/DOD_STATUS.md`、`CAPABILITY_MAP.md` M10 补充 |
| SDK | [x] **通过** | 已重新生成（R-117 关闭）；遗留：`/capabilities`（DSH 插件端点）与 `Last-Event-ID` header 不在 HttpApi 契约 |
| CI 门禁 | [ ] **部分** | `test.yml` dsh-runtime 已 fail-not-skip + 版本钉住 + skip 白名单；`verify-packaged` 需仓库变量 `OCTO_DSH_SOURCE` / `OCTO_DSH_NODE_BIN`（未配置会阻断发布）；**workflow 未实跑** |
| 决策点 | [ ] **待答复** | D4–D11 未获答复；新增决策点见 `m10/DECISIONS_PENDING.md`（**A 阻塞级 D-12**） |

**结论：不发布**（未获授权；且上表「部分 / 未执行 / BLOCKED / 待答复」项未完成）。

## 15. 第十六轮 M11 收口（2026-12-19，进行中，非发布签收）

> 本节只记录 M11 当前实际执行态，**不是发布签收**；历史 §9–§14 保持原样。
> 详细条目与测试证据见 `m11/README.md`、`m11/AT_CHECKLIST.md`。

| 项 | 状态 | 证据 / 缺口 |
|---|---|---|
| M11-0 安全残留 | **实现完成（GUI 待验）** | R-166（8 处理器不落表 + URL 校验）、R-164 `local:` 允许根、R-163 残留（list-directory/export-zip/html-to-pdf/run-pixso-build）、R-159 7 处 iframe 严格沙箱；R-165 ① studio_mode/幂等键已修，其余 5 条与 D-R165-1（Studio board FK）未做 |
| M11-0 D12 终端 | **实现完成（GUI 待验）** | `/make` 与 `/insight` 挂 TerminalProvider/TerminalPanel/入口/命令；不挂 DSH 终端包 |
| M11-0 AT-23 / C-1 / `/insight` | **实现完成（GUI 待验）** | formatElapsed/文件任务/上下文用量/C-1/会话菜单/eventStream/发送失败 toast/定时任务 i18n；`/insight` 挂 Dock+收据、`/make` 加 C-1 入口；`Session.Event.Diff` 未接入已记录 |
| M11-0 D-AT08-1 | **通过** | plans 上界作用于已加载窗口；两条 `test.failing` 转正；R-151 关闭 |
| M11-0 session-resolve / C-6 / C-2 | **实现完成** | header 形状修复；OCTO_RUNTIME_EXPOSED + 双栈 `/experimental/runtime/capabilities`；C-2 记录 |
| M11-0 M10-D / M10-A-1 / M10-0-5 | **部分** | D-6/D-9 已实施；推理档位错误码映射已实施；D05 纯前端、R-122/R-123 记录；忙时切换 UI 提示与 make 空态 gate 未做 |
| M11-0 M10-B 遗留 | **部分** | 打包源固化 + Node engines 对齐已实施；settings-controller 未激活根因未定位（自投影兜底测试覆盖） |
| M11-0 账本 | **部分** | M10/M11 四向审计 exit 0；M11 台账/AT 清单建立；本表已加 M11 节；最终重签待 M11-0-14 |
| 最终 SHA 全量复验 | **未执行** | runtime 0.3/0.2.2、server 双口径、app、desktop、typecheck、0.3 打包、CDP GUI 均待 M11-0-14 重跑 |
| dev 集成 | **仅试合并** | M11-A-1：36 文件 / 133 块、`src/runtime` 0 冲突；未授权正式集成 |
| M11-A/B/C/D | **未完成** | M11-A-2 之后、C-4 S2–S4、M10-E…H、R-94/DMG/CI/J-3/真实 provider 均未做 |

**结论：不发布**（未获授权；M11 DoD 未满足）。
