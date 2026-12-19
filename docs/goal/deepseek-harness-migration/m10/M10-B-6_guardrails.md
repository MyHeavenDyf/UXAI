# M10-B-6 升级护栏决定（DSH 0.2.2-rc.5 → 0.3.0-rc.2）

- 日期：2026-12-19（第一百二十批）　依据：硬约束「这五项都要在 `M10-B-6` 给出明确决定」
- 关联：`m10/M10-B-3_spike-result.md`（spike 通过，双版本 640/9/0）、用户裁决 **D-12=①、D-12-1=①**

## 决定总表

| # | 护栏项 | 决定 | 落地位置 | 证据 |
| --- | --- | --- | --- | --- |
| 1 | **`dsh-sdk-preset` bundle** | **不采用** | `profile.ts` 的 `DEFAULT_BUNDLES = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-sdk-app"]` 不变 | 与 **D-12①** 一致：主会话直通 preset（`plugins: []`），不引入会改写主会话 prompt/工具面的 preset bundle |
| 2 | **`dsh-session-persistence-sqlite`** | **本次不启用** | profile 未挂载该行 | 硬约束：旧库首开即升级且**不可回退**；本次升级只做会话格式兼容，不引入持久化后端变更 |
| 3 | **`tool-fs` 的 `applyPatch`** | **patch 为 `false`** | `profile.ts` 0.3 分支：`- id: tool-fs` + `config: { applyPatch: false }` | 0.3 的 `tool-fs` 默认 `applyPatch` 取 `edit` 的值（默认注册 `apply_patch`）→ 我们**主动关闭**，不扩大模型写面 |
| 4 | **sdk-app 新增的 `action-cards` / 推荐 / `tool-cordis`** | **全部 `disabled: true`** | `profile.ts` 0.3 分支四行 patch | `tool-cordis` 会让**模型可见 `cordis_inspect`**；action-cards / `creation-recommendations` / `plugin-recommendations` 属产品面推荐，不进入本轮 |
| 5 | **`startupWaitMs: 5000` 对首条 prompt 时延的影响** | **不设置，保持 0.3 默认 `0`** | 我们侧**不写**该配置（`dsh-sdk-jsonrpc-server` 的 `startupWaitMs` 默认 `0`） | 见 §1 |

## 1. `startupWaitMs` 的决定依据

**事实**：
- `startupWaitMs` 只存在于 **0.3**（`dsh-sdk-jsonrpc-server/src/index.ts:30,43`），
  schema 为 `Schema.natural().max(MAX_TIMER_DELAY_MS).default(0)`——**默认 0**；我们侧从未设置（仓库内无引用）。
- 0.3 全量 `test/runtime` **640 pass / 9 skip / 0 fail**（含大量首条 prompt 路径）→ **不需要额外等待**。
- **D-12① 由构造保证**首条 prompt 不会因 preset 未注册失败：直通 preset 是**声明式行**，
  profile 加载即注册；异步注册的只有**委派** preset（`tool-subagent` 用，其失败是清晰错误而非静默）。

**实测启动时延**（`script/measure-runtime.ts`，5 次）：

| 运行时 | runs (ms) | median | min | max |
| --- | --- | --- | --- | --- |
| **0.3.0-rc.2**（本批实测，机器空闲） | 1265 / 1241 / 859 / 872 / 858 | **872** | 858 | 1265 |
| 0.2.2-rc.5（8h soak 启动时，12:47Z） | 1866 / 2027 / 1488 / 1561 / 1470 | 1561 | 1470 | 2027 |

⚠️ **口径**：两次测量**不是受控对比**（0.2.2 那次在 soak 启动、机器负载不同），因此**不宣称「0.3 更快」**；
本表只用于支撑「**无需为 0.3 额外等待**」这一结论——0.3 在不设 `startupWaitMs` 时首条 prompt 正常，
若设 5000，最坏情况会给首条 prompt 增加 **最多 5 秒**时延。

**决定**：**不设置 `startupWaitMs`（保持默认 0）**。

## 2. 未覆盖 / 残留

- **0.3 的 `dsh-api-settings-controller` 在我们 composition 里未激活**（`m10/M10-B-3_spike-result.md` §3.1）——
  控制面靠**自投影**兜底；该行是否需要随护栏调整（例如改由 web-app bundle 提供）**待定**。
- **`packages/app` 尚未在 0.3 上重跑**；**AT 清单（D9）尚未逐项重跑**；**0.3 打包验证尚未重跑**。
- 上述三项完成前，**G3 不达成**。
