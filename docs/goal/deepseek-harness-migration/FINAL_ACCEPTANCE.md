# 最终验收报告（阶段 0–9 + 第六轮评审整改）

- 分支：`exp/harness-base-switch`
- 验收 HEAD：`51747d0de`（功能/回归 c77535198，打包 d62494284，签收/文档 5e31374a0..51747d0de；运行时代码与 soak 启动点一致）
- 日期：2026-12-14
- 用户已确认的范围（沿用）：仅 macOS x64；不要求 ARM64 / Windows；不要求正式签名、公证、安装升级回滚；Studio 不迁移 DSH；不要求更大规模真实负载压力；不打 tag / 不合并 `dev`（本分支独立演进）。

## 1. 结论

阶段 0–9 的实现与第六轮评审的 P0/P1 已完成，并通过构建、单元/集成/分块回归、真实 provider 的 Electron UI E2E、以及随包 DSH/Node 的 unsigned `.app` 启动验证。

**可发布产物**（unsigned）：
- `packages/desktop/dist/mac/Octo Agent Dev.app`（1.6 GB）
- `packages/desktop/dist/octo-desktop-mac-x64.zip`（573 MB）
- `packages/desktop/dist/octo-desktop-mac-x64.dmg`（733 MB，`hdiutil` 生成；挂载验证含 DSH / Node / 8 插件 / 许可文本）
- 内含 DSH 0.2.2-rc.5、Node 24.19.0、8 个 OctoAgent 插件与 `runtime-manifest.json`；用随包 Node 启动随包 DSH 成功（`--version` = 0.2.2-rc.5）。

**风险/限制**：
1. R-53：顶层交互会话的工具集取 profile 默认 preset；**委派 preset 的 persona + 整工具策略已对齐**（D-091）。已按用户要求**显式签收**（D-093）：上游 `dsh-sdk-protocol` 的 client→server 只有 8 个方法，`session/prompt` 参数仅 `{sessionId, contentBlocks}`，无 preset/创建方法；解除条件为 DSH 暴露会话创建时 preset。
2. R-56：8 小时 soak 复测在 HEAD `c26fd4ca0`（运行时代码同当前 HEAD）上运行，`/tmp/soak8h-r3.log` + 每分钟 RSS + 每 5 分钟 `vmmap` 物理占用采样；早期数据显示 `ps` RSS 约 2× 高估（宿主 footprint 363 MB vs RSS 1.07 GB），最终以 footprint 曲线判定。
3. R-33 / R-38 / R-48：用户已接受的范围（仅 x64、体积、压缩摘要差异）。

## 2. 需求与决策落实

- DSH 为默认 Runtime（D-062），`OPENCODE_RUNTIME=in-tree` 显式回滚，不静默回落（P0-05）。
- 每个 Workspace 独立 DSH 进程（D-069），LRU + busy 保护（D-075）。
- 会话能力：fork/share/export、revert/编辑/删除的读模型覆盖层（D-066/067）、归档/置顶/排序/删除/Todo/Children/Diff 能力矩阵（D-089）、审批转发（D-067）、幂等提交持久化 + 跨进程互斥（D-072/D-078/D-090）、事件分页（D-084）。
- 长程任务：验收证据 + Fence 必填 + fail 状态机（D-074/D-083）、Auto Continue 状态机（D-076）。
- 后台入口：Schedule 走 DSH，headless permission 权威（D-070/D-087）；Agent persona 注入（D-079/D-082）；user-question 接入产品 dock（D-080）；preset 工具策略（D-091）。
- 打包：manifest 驱动资源定位、构建链 stage/verify、afterPack 落盘（D-073/D-081/D-092）。

## 3. 验证证据

### 3.1 构建与类型

- 根构建：`bun turbo build --continue` → **9/9 successful**。
- 类型检查：`packages/opencode`、`packages/app`、`packages/desktop` 的 `bun typecheck` 全通过。

### 3.2 测试

- `test/runtime`（含真实 DSH；`OCTO_TOOL_BRIDGE_TEST=1` 才会跑 4 个 tool-bridge 用例）：**165 pass / 8 skip / 0 fail**（647 断言）。
- `test/server`：257 用例 / **12 fail**（与基线 12 一致；偶发 OAuth 超时单跑通过）。
- 分块回归（私有 bun 1.3.13，`~/dsh-spikes/phase9g`）：**43 块 / 3,549 用例 / 132 失败**（`agent` 块 JUnit 复跑修正为 63/2；同 42 块 vs 基线 3,441 / 138 → 3,519 / 132）。
  - 无回归：`runtime` 181/0、`server` 257/12（基线 12）、`schedule` 30/0、`question` 20/0、`root` 21/0；`agent` 单独 JUnit 复跑 63/2 = 基线。
  - 新增 +1 均为并发/时序噪声：`config`、`studio` 单跑 3/3 通过；`session` 的 5 条新增失败在**本分支未改动**的 `test/session/prompt.test.ts`（`git diff origin/dev` 为空），其中 4 条停 soak 后通过，`loop waits while shell runs` 仅在 load≈4 时失败（50ms 时序断言）。
  - 真实修复：`control-plane 16→10`、`format 1→0`、`mcp 8→7`、`tool 3→2`。
  - `snapshot` 块基线与本轮均被 Bun/JUnit 报告器 SIGILL 中断（exit 134，无数据，R-26/R-49）。

### 3.3 Electron UI E2E（随包资源 + 真实 provider）

```
PASS app boots into the main UI
PASS onboarding uses the isolated workspace
PASS renderer exposes the server connection
PASS session created through the product API      (slug: dsh-ses_…)
PASS new-chat entry exists
PASS seeded session is listed and opened
PASS composer exists
PASS prompt accepted by the product API           (204)
PASS assistant answer is committed                ("E2E_OK")
PASS assistant answer appears in the UI
PASS answer is not duplicated
PASS history survives a reload
SUMMARY {"passed":12,"total":12}
```

- 运行：2026-12-15 00:12 CST，`OCTO_E2E_PACKAGED=1` + 真实 provider（`octo-bench` / `volcengine/deepseek-v4.1-flash`），资源取自 `dist/mac/Octo Agent Dev.app/Contents/Resources`（含许可资产），日志 `/tmp/e2e-final3.log`。
- "answer is not duplicated" 的旧断言依赖 `[data-component="user-message"]`，而 renderer 并不存在该属性；用户 prompt 本身含有 `E2E_OK`，旧断言会误报/偶发通过。已改为排除**与提交文本完全相同**的用户叶子节点（`e2e.mjs`）：修正后 assistant 侧仅 1 个叶子（`<p>E2E_OK</p>`，位于 `data-component="markdown"`），12/12 稳定通过。

注：provider/model 配置在隔离的**全局** `opencode.json`（renderer 的模型选择器读全局 provider），会话模型选择预置在 `workspace:model-selection`；应用不设 `OPENCODE_RUNTIME_DSH_BIN`，通过 `OPENCODE_RESOURCES_PATH` 使用随包 DSH/Node。

### 3.3.1 预签收复跑（soak 运行期间，HEAD `40f964347`）

soak 尚未结束，但为提前发现回归，已在与 soak 相同的运行时代码上完成一次完整复跑：

| 项 | 结果 | 证据 |
|---|---|---|
| 根构建 | `bun turbo build --continue` → 成功（9/9） | `/tmp/prefinal-build.log` |
| typecheck | opencode / app / desktop 均通过 | `/tmp/prefinal-tc-*.log` |
| `test/runtime` | **165 pass / 8 skip / 0 fail**（647 断言，137.75s） | `/tmp/prefinal-*.log`（命令见 `TEST_REPORT.md`） |
| 打包 UI E2E | **12/12**（打包资源 + 真实 provider） | `/tmp/prefinal-e2e2.log` |

E2E 的"answer is not duplicated"断言进一步加固：不再依赖不存在的 `data-component="user-message"`，而是轮询 `[data-component="markdown"]` 中答案出现次数（SSE 重渲染期间保持稳定），本次 `{"scope":"markdown","count":1}`。soak 结束后会在最终 HEAD 再复跑一次并替换本节时间戳。

### 3.4 可发布产物（unsigned）

- `CSC_IDENTITY_AUTO_DISCOVERY=false bun run package:dev -- --dir` → `dist/mac/Octo Agent Dev.app`
- `Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`（840 MB）
- `Resources/node/bin/node`（234 MB，universal）
- `Resources/runtime-manifest.json`、`Resources/runtime-plugins`（8 个）
- `app.asar` 246 MB（未重复包含 DSH）
- 随包 Node → 随包 DSH：`--version` → `0.2.2-rc.5`
- 打包 `.app` 直接启动（从 DMG 复制后执行，隔离 userData）：窗口渲染主界面（截图 `/tmp/packaged-app-shot.png`），侧车 `dsh runtime { enabled: true }`；仅上报端点未配置的 `record/logger` 请求返回 500（环境性）。
- 随包 runtime 控制面：`node scripts/verify-packaged-runtime.mjs`（packages/desktop）→
  `PACKAGED_RUNTIME {"node":"24.19.0","dsh":"0.2.2-rc.5","usesPackagedNode":true,"healthOk":true,"sessionItems":0,"rejectsMissingToken":true,"licenseAssets":6,"ok":true}`
  （随包 Node + 随包 DSH + 随包 `octo-runtime` 插件；无 token 返回 401；6 项许可资产齐全）

## 4. 能力矩阵（DSH 会话）

| 能力 | 状态 |
|---|---|
| list/get/messages/prompt/prompt_async/abort/fork/rename/create/export/share | native |
| pin/archive/reorder/todo | product overlay（`runtime_session_meta` / Todo 表） |
| delete | overlay-files（cancel + stopRuntime + 删除日志/映射/投影/任务/资产） |
| children | native（投影 parent） |
| diff | overlay-empty（DSH 无文件快照，返回 `[]`） |
| revert/unrevert/deleteMessage/updateMessagePart | read-model overlay |
| unshare/sharePreview/init/summarize/shell/update.permission | 明确 501 |

## 5. 8 小时 soak 与内存

- **复测（与当前 HEAD 运行时代码一致）**：2026-12-14 23:03 CST / 15:03Z 启动，`--soak-minutes 480`，stub provider；`git diff c26fd4ca0..HEAD -- packages/opencode/src packages/desktop/src packages/octo-*` 为空，即 soak 运行的运行时代码与当前 HEAD 完全相同。
- **fetch-debug 已抑制**：`measure-runtime.ts` 将 `Log` 级别设为 `ERROR`；启动后 16 分钟日志仍只有 3.5 KB（旧实现 8h 产生 76 GB）。
- 预计结束：**2026-12-14T23:03Z（2026-12-15 07:03 CST）**。
- 采样：
  - RSS：每分钟记录 DSH 子进程与宿主 bun 的 `ps` RSS → `/tmp/soak8h-r3-rss.tsv`。
  - 物理占用：每 5 分钟记录 `vmmap --summary` 的 physical footprint → `/tmp/soak8h-r3-footprint.tsv`。
  - 可复现工具已入库：`packages/opencode/script/soak-monitor.sh`（`sample <minutes> <prefix>` / `finalize <prefix> <log>`），输出同一组 `-rss.tsv`、`-footprint.tsv`、`-final.txt`（SOAK 行 + 两条曲线）；本次 r3 的实时采样由同一逻辑的后台脚本产生，结束时用 `finalize` 汇总。
- 首轮数据（t≈22min）表明 `ps` RSS 约 2× 高估内存：宿主 RSS 1.07 GB 但**物理占用 363 MB**（峰值 538 MB）；DSH 子进程 RSS 470 MB 但**物理占用 325 MB**（峰值 382 MB）。RSS 差额来自 JavaScriptCore gigacage（约 233 MB）、JIT 代码与 mmap 文件。
- t≈80min 观察：宿主 `ps` RSS 从 1.10 GB **回落到 0.55 GB**（JSC 在内存压力下收缩），同期物理占用仅 363→366 MB、DSH 410→468 MB（RSS）——进一步证明 **RSS 非单调、不能作为泄漏指标**；R-56 以 footprint 曲线判定。
- 因此 R-56 的最终判定以 **physical footprint 曲线**为准（`ps` RSS 仅作参考）。判据与工具已固化：`node packages/opencode/script/soak-acceptance.mjs --footprint /tmp/soak8h-r3-footprint.tsv` → exit 0=CLOSE / 1=DOWNGRADE / 2=INSUFFICIENT（输出每小时中位数、host 增长比、DSH 进程峰值；8h 平坦夹具 CLOSE，+35% 夹具 DOWNGRADE）。8h 结束后以该命令的 JSON 为准回填本节。
- 自动收集与存活保障：`/tmp/supervise-soak-r3.sh` 监视 soak，异常提前退出时最多重启 2 次（仍为 480 分钟）；`/tmp/finalize-soak-r3.sh` 在 `SOAK` 行出现后写出 `~/dsh-spikes/soak8h-r3-final.txt`（SOAK 行 + RSS 与 footprint 两条曲线的首末/均值/峰值），用于回填本节。
- 历史参考：
  - 旧树 8h：74,049 turn / 0 失败 / 493 重启 / 峰值 1.25 GB。
  - r2（旧树，1 小时）：DSH 514→745 MB，宿主峰值 1.15 GB → 长时增长主要在宿主侧（R-56）。
  - 结论待 r3 完成后定稿：若宿主峰值仍 ~1 GB 而 DSH 稳定在 ~0.5 GB，则 R-56 的处置为「挤压宿主侧缓存/日志，DSH 本身稳定」。

## 6. 发布方式（不签名）

```bash
cd packages/desktop
CSC_IDENTITY_AUTO_DISCOVERY=false bun run package:dev -- --dir   # .app
# electron-builder 的 DMG 步骤在本机 macOS 26.6.2 上因 dmgbuild 失败（R-58），
# 用 hdiutil 从 .app 生成：
hdiutil create -volname "Octo Agent Dev" -srcfolder "dist/mac/Octo Agent Dev.app" \
  -ov -format UDZO dist/octo-desktop-mac-x64.dmg
open dist/octo-desktop-mac-x64.dmg
```

正式渠道构建使用 `bun run release:mac-x64`（需签名凭据，本次按用户决定未执行）。
