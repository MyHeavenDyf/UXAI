# R-158 / D-SEC-3：桌面端 mock API 的开关读错了来源（**正式包可能返回假数据**）

- 日期：2026-12-18（第三十八批）　执行者：lead（**只读盘点，未改代码**）
- 触发：顺着 R-155/R-156/R-157 的桌面端扫描，检查 `packages/desktop/src/main/mock.ts` 的 `ACAO: *` 时发现。

## 1. 证据链（全部实读）

| # | 事实 | 位置 |
| --- | --- | --- |
| 1 | 构建配置注入**构建期**开关，并明确注释「`mockEnabled()` 检查 `import.meta.env.MOCK_API`」 | `desktop/electron.vite.config.ts:113-114`：`"import.meta.env.MOCK_API": JSON.stringify(env.MOCK_API ?? "")` |
| 2 | 但代码实际检查的是**运行时**环境变量 | `desktop/src/main/mock.ts:181-183`：`export function mockEnabled() { return process.env.MOCK_API !== "false" }` |
| 3 | beta 构建**确实想关掉** mock | `desktop/.env.beta:3`：`MOCK_API=false` |
| 4 | 已构建产物里只有运行时判定，没有构建期注入 | `desktop/out/main/index.js` 含 `process.env.MOCK_API !== "false"`；**不含** `import.meta.env.MOCK_API` |
| 5 | 运行期没有任何地方设置 `process.env.MOCK_API` | `grep -rn MOCK_API packages/desktop/src` → 只有 `mock.ts:182` |
| 6 | 命中即返回假数据，不再回源 | `desktop/src/main/windows.ts:329-338`：`isApiPath(url.pathname)` → `mockEnabled()` → `handleMockApi(...)` 返回则直接返回；否则才 `net.fetch(apiBaseUrl + …)` |
| 7 | mock 响应还带 `Access-Control-Allow-Origin: *` | `mock.ts:239-247` |
| 8 | 覆盖的路径 | `mock.ts:3` `API_PREFIX = "/pipeline/rest.root/workflow"`（域/子域/产品/搜索/置顶/版本等） |

## 2. 结论

- **构建期开关完全失效**：`.env.beta` 的 `MOCK_API=false` 不起作用；
- 由于 `process.env.MOCK_API` 在运行期通常未定义，`mockEnabled()` 恒为 **true** →
  **打包后的桌面端对 `/pipeline/rest.root/workflow/*` 返回 mock 假数据**（域/产品/版本列表等），而不是回源到 `apiBaseUrl`；
- 生产渠道**没有** `.env.prod`（只有 `.env.beta` 与 `.env.example`），即使修成读构建期值，`MOCK_API` 未设置时仍会 `!== "false"` → **仍为开启**；
- mock 响应带 `ACAO: *`（次要）。

## 3. 修复方向（**未实施**）

- **① 与文档意图对齐**：`mockEnabled()` 改读 `import.meta.env.MOCK_API`（构建期注入），使 `.env.beta` 的 `false` 真正生效；
- **② 默认值改为「仅显式 `true` 才开」**（`=== "true"`）——这会让未设置 `MOCK_API` 的构建（含 prod）默认关闭 mock，
  属**行为变更**，需确认没有内部用户依赖默认开启；
- 二者都需在有 GUI 的环境验证（域/产品/版本列表是否正常回源）。

## 4. 状态

- 登记 **R-158**（高：正式包可能展示假数据）与决策点 **D-SEC-3**（①+② 的取舍）。
- **本轮未改代码**（无 GUI 回归环境；默认值口径需用户确认）。

---

## 5. 同类问题全量排查（第三十九批）：**只有 `MOCK_API` 一处**

把 `electron.vite.config.ts` 注入的 **20 个** `import.meta.env.*` 键逐个与主进程源码里的 `process.env.<同名键>` 读取比对：

| 键 | 读取方式 | 判定 |
| --- | --- | --- |
| **`MOCK_API`** | `mock.ts:182` **只读** `process.env.MOCK_API !== "false"` | ❌ **唯一的不一致（R-158）** |
| `OCTO_AUTH_TOKEN_REFRESH_URL` | `asr.ts:32` `process.env.X ?? viteEnv.X ?? ""` | ✅ 有构建期回退 |
| `OCTO_CHANNEL` | `asr.ts:37` `process.env.ASR_CHANNEL ?? process.env.X ?? viteEnv.X ?? …` | ✅ 有构建期回退 |
| `OCTO_SHARE_API_URL` | `ipc.ts:286` `process.env.X \|\| import.meta.env.X` | ✅ 有构建期回退 |
| `VITE_OCTO_BASE_URL` | `windows.ts:49` `import.meta.env.X \|\| process.env.X \|\| 默认值` | ✅ 有构建期回退 |
| 其余 15 个键 | 主进程未用 `process.env` 读 | — |

⇒ **修复时建议沿用仓库既有写法**（`process.env.X ?? import.meta.env.X`），既让构建期开关生效，也不破坏运行期覆盖。

---

## 6. 实施记录（第四十五批）：**选项①已实施**，选项②仍待裁决

按「未获答复前按建议执行并记录」的纪律，实施了**不需要口径裁决**的那一半（①）：

**改动**（`packages/desktop/src/main/mock.ts`）：

```ts
export function mockEnabled(
  buildValue: string | undefined = import.meta.env.MOCK_API,
  runtimeValue: string | undefined = process.env.MOCK_API,
) {
  const value = runtimeValue ?? buildValue ?? ""
  return value !== "false"
}
```

- **构建期开关生效**：`electron.vite.config.ts` 的 `define` 位于 `main: { define: … }`（`:102`），
  `import.meta.env.MOCK_API` 在主进程产物里被替换为构建期值 → `.env.beta` 的 `MOCK_API=false` 现在真正关闭 mock；
- **运行期显式值仍优先**（`process.env.MOCK_API` 已设置时覆盖构建期值）；
- **默认值不变**（未设置 ⇒ 开启）——把默认改为「仅显式 `true` 才开」是**选项②**，属行为变更，**仍待 D-SEC-3 裁决**；
- 注入两个参数使判定可单测（不依赖 vite 的构建期替换）。

**红→绿**（`packages/desktop/src/main/mock-gate.test.ts`，3 条）：
红 1 pass / 2 fail（`mockEnabled("false", undefined)` 仍返回 `true`）；绿 3 pass / 0 fail；
`packages/desktop` 全量 **246 pass / 0 fail**（25 文件 / 626 expect，exit 0）、`bun typecheck` exit 0。

**未做**：②（默认值口径）；GUI 回归（域/产品/版本列表在 beta 包里是否正常回源）。
