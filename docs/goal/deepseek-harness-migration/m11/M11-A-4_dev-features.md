# M11-A-4 dev 独有功能与依赖引入（DONE）

- 日期：2026-12-20（第二百一十七批）
- 状态：**DONE** — 依赖与功能随 trial merge 引入；模型状态/Memory/fork/Studio/定时任务/mention/persist/renderer-media/递归索引/perf 均有测试或全量覆盖；隐私默认处置已记录（D-A4-1）；A-6 UI 实机走查另列 WIP。
- Trial 分支：`exp/m11-a3-trial`；HEAD `844458da4`；未推送、未合入 `dev`。

## 1. 编译依赖

| 依赖 | 当前路径 | 测试/证据 |
| --- | --- | --- |
| `util/perf.ts` | `packages/opencode/src/util/perf.ts` | `test/util/perf.test.ts`（dev 功能测试 187/0 内）；app perf-log 38/0 |
| `event-replay.ts` | `packages/opencode/src/server/event-replay.ts` | SSE `event-replay`/`global-event-resume` 30/0 |
| `memory/config-reload.ts` | `packages/opencode/src/memory/config-reload.ts` | memory 测试 187/0 内；runtime 0.3/0.2.2 全量含 memory runtime 测试 |
| `provider/recent-model.ts` | `packages/opencode/src/provider/recent-model.ts` | `test/provider/recent-model.test.ts`（model-status 套件 190/0 内） |
| `core/src/util/file-attachments.ts` | `packages/core/src/util/file-attachments.ts` | schedule 附件/测试（app schedule 5/0） |
| `OCTO_DISABLE_MODEL_STATUS` | `packages/opencode/src/model-status/{config,manager}.ts` | model-status 配置/路由测试 190/0；`model-status/config.ts` |

## 2. 功能

| 功能 | 状态/证据 |
| --- | --- |
| model-status（indicator/refresh/SSE + DSH 采集） | 服务端/配置/路由/引擎等 **190 pass / 0 fail**（13 files）；dev 功能测试 187/0；runtime 0.3/0.2.2 全量 732/9/0；DSH 路径实际发出 `model.status.snapshot`（B-10 测试观察并适配）；UI 圆点/Tooltip/刷新待 A-6 实测 |
| Memory 弹窗/手动增改 | `test/memory/memory.test.ts` 等 187/0；runtime 全量含 memory 测试；侧栏入口/弹窗待 A-6 实测 |
| Design fork/接续自 | `test/session/fork.test.ts` 10/0（含自定义 title）；`forkRuntimeSession` 已支持 `title` + projection title；UI 待 A-6 |
| Studio 新能力 | in-tree server 测试通过；DSH 下 Studio board 会话缺 SQLite 行，属 **D-R165-1（用户明确不做）**；UI 待 A-6 |
| 定时任务 dev 改进 | schedule 测试 187/0 内；app schedule 5/0；runtime 全量含 schedule 测试 |
| 递归索引可配置 | `artifact.recursive_limit` 默认 5000；两后端使用 `recursiveLimit`；server in-tree 345/1/5（仅已知 UI fallback） |
| markdown 懒渲染 / renderer-media / persist 去抖 / log 有界 | 代码随 trial merge 引入；app/desktop 全量已跑（失败见 A-5 基线对比）；log 有界由 perf-log 38/0 覆盖；UI 实测待 A-6 |
| `@` mention 虚拟化 | app 全量包含相关测试；UI 实测待 A-6 |

## 3. 隐私/合规

- **个人助手默认关闭**：`packages/app/octoapp/context/settings.tsx` 的 `defaultSettings.general.cloudSyncPush = false`；个人助手代码随 dev 引入但默认不启用；涉及内网硬编码端点、`get-mac-address`（`packages/desktop/src/main/ipc.ts`）与默认浏览器跳转；按 **D-A4-1** 保持默认关闭，后续启用需单独隐私评审。
- **分享默认隐藏**：`features.share ?? false`（`pages/make/components/result-viewer/action-bar.tsx`）；runtime 会话 `share: false`（`utils/runtime-capability.ts`）。
- **埋点外发**：perf 遥测按 D-I4-1 生产默认关；日志队列有界（perf-log 38/0）。

## 4. 未完成

- A-6 UI_PARITY 实机走查（独立条目，见 `M11-A-6_ui-walkthrough.md`）。
- Studio/D-R165-1 已按用户指示不做，不再阻塞。
- A-7 正式集成未授权。

## 5. 第二百二十四批：A-4 补测与 DoD 结论

- mention/persist 定向：**70 pass / 0 fail**（6 files：mention、mention-files、addon-mentions、studio-mentions、persist、persist-desktop-debounce）。
- renderer-media 定向：**13 pass / 0 fail**。
- 递归索引：`artifact.recursive_limit` 默认 5000；server in-tree 全量 **345/1/5**（仅已知 UI fallback，无新增）。
- markdown 懒渲染：app 全量覆盖；4 个 `DesignPlanRenderer 编辑器初始化` 失败为 main 既有失败，不是合并新增。
- 隐私/合规处置 **D-A4-1**：个人助手保持默认关闭；`get-mac-address` 仅在个人助手启用时可达；dev 引入的 perf 遥测按 D-I4-1 生产默认关；既有 app tracker 非本次 dev 引入、不在 A-4 范围；后续启用个人助手需单独隐私评审。
- UI_PARITY 处置已更新；A-4 的引入项、测试、DSH 路径（model-status 190/0 + DSH runtime 732/9/0 + `model.status.snapshot`）与隐私默认处置均已记录。
- **结论：A-4 DONE**；A-6 仍 WIP，A-7 未授权。
