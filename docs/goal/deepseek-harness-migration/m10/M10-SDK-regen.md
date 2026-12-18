# M10-SDK-regen — R-117 重新生成 JavaScript SDK

- 分支：`exp/harness-base-switch`，执行时 HEAD `ab3331b4b`
- 执行者：agent `m10-sdk`（lead 委派）
- 结论：**重新生成完成，diff 全部可解释，无需修改 `packages/app`，未提交/未推送**

---

## 1. 流程复核（`packages/sdk/js/script/build.ts`）

| 步骤 | 行为 | 复核结论 |
| --- | --- | --- |
| spec 来源 | 默认 `OCTO_SDK_OPENAPI !== "hono"` → 在 `packages/opencode` 内执行 `bun dev generate > packages/sdk/js/openapi.json` | 与 `AGENTS.md`「To regenerate the JavaScript SDK, run `./packages/sdk/js/script/build.ts`」一致 |
| `generate` 实现 | `packages/opencode/src/cli/cmd/generate.ts`：`args.hono ? Server.openapiHono() : Server.openapi()`，即**默认取 Effect HttpApi 契约派生 spec**（`--hono` 仅用于 parity diff）；输出前注入 `x-codeSamples`，并用 prettier（printWidth 120）规范化 | 与背景描述一致；本次使用默认（httpapi）路径，未设 `OCTO_SDK_OPENAPI` |
| 客户端生成 | `@hey-api/openapi-ts` **0.90.10**（`packages/sdk/js/package.json` devDependency，未变），`output.path=./src/v2/gen`、`clean: true`、plugins = typescript / sdk(`OpencodeClient`, `paramsStructure: flat`, `auth: false`) / client-fetch(`baseUrl: http://localhost:4096`) | `clean: true` 会整目录重写 `src/v2/gen`（已预期） |
| 后处理 | `bun prettier --write src/gen`、`bun prettier --write src/v2`、`rm -rf dist`、`bun tsc`（emit 到 `dist`）、`rm openapi.json` | 注意 `prettier --write src/v2` 会覆盖 `src/v2/*.ts` 非生成文件；**实测均为 unchanged**（见 §3），`openapi.json` 为中间产物，结束时被删除（仓库内不保留） |

### 生成前三处契约差异（复核结论）

| 背景中提到的改动 | 生成前 `src/v2/gen` 状态 | 结论 |
| --- | --- | --- |
| M10-0-4：`/experimental/runtime` prompt 成功体可选 `reused?` + 错误契约 | `RuntimePromptResponses` 只有 `200: { messageId: string }`，**无** `reused`，且 `Runtime*Errors` 类型完全不存在（sdk.gen.ts 中错误泛型为 `unknown`） | 漂移属实，R-117 成立 |
| M10-C-6：`/capabilities` 追加 `exposed` / `exposedDeclared` | `src/v2/gen/**` 中**不存在 `/capabilities` 路径** | 该端点是 DSH control-plane 插件端点（`packages/opencode/src/runtime/control.ts` 的 `GET /capabilities`，客户端为手写 `request()`），**不属于 opencode HttpApi 契约**，因此不在 SDK 生成范围内 → 本次不会也不应产生 SDK 变化 |
| R-138：global event 续传语义（`Last-Event-ID`） | `GlobalEventData` 无 headers 字段 | 续传在 handler 内读 `request.headers["last-event-id"]`（`httpapi/handlers/global.ts`），**契约未声明该 header 参数**（`groups/global.ts` 的 `HttpApiEndpoint.get("event", ...)` 只有 `success`）→ SDK 类型不变；调用方需自行通过 client 的 `headers` 选项传 `Last-Event-ID`（遗留风险，见 §6） |

---

## 2. 生成命令与退出码

固定二进制：`/Users/blue-zone-mac/.bun/install/cache/bun@1.3.13@@registry.npmmirror.com@@@1/bin/bun.exe`（`bun --version` → `1.3.13`；PATH 中的 `bun` 为 1.3.14，**未使用**）。
因该缓存目录只有 `bun.exe` / `bunx.exe`（macOS 下 `bun` 命令名不可解析），用临时 shim 目录 `/tmp/m10-sdk-bin/{bun,bunx}` 符号链接到固定二进制并前置 PATH（未改动仓库与全局环境）。

```bash
cd /Users/blue-zone-mac/Desktop/octo-project/UXAI-new
PATH=/tmp/m10-sdk-bin:$PATH bun ./packages/sdk/js/script/build.ts
# log: /tmp/m10-sdk-build.log
```

- **退出码 0**（脚本内 `bun dev generate`、openapi-ts、prettier、`bun tsc`、`rm openapi.json` 全部成功；`bun tsc` 无诊断输出）
- openapi-ts 提示：`[@hey-api/sdk] 'instance' is deprecated`（v0.90.10 既有告警，生成前后一致，非本次引入）
- 结束时 `packages/sdk/js/openapi.json` 已被脚本删除（符合脚本设计，仓库未新增该文件）

---

## 3. diff 审查表

改动范围（`git status --porcelain packages/sdk/js`）——**仅 2 个生成文件**：

```
 M packages/sdk/js/src/v2/gen/sdk.gen.ts
 M packages/sdk/js/src/v2/gen/types.gen.ts
```

`git diff --numstat`：`sdk.gen.ts` +8/−4；`types.gen.ts` +174/−93（合计 +182/−97）。

| 文件 | 位置（hunk） | 变化类型 | 是否预期 | 说明 |
| --- | --- | --- | --- | --- |
| `types.gen.ts` | `RuntimeStatus` 之后（+24） | 新增类型 `RuntimeDisabledError` / `RuntimeSessionNotMappedError` / `RuntimeSubmitRefusedError`（均为 `{ error: { name, code, message? } }`） | ✅ 预期 | 对应 `httpapi/groups/runtime.ts` 的三个 `Schema.ErrorClass`（503 / 404 / 409） |
| `types.gen.ts` | `RuntimeMessagesData` 后（+13） | 新增 `RuntimeMessagesErrors`（404/503）+ `RuntimeMessagesError` | ✅ 预期 | 契约 `error: [RuntimeDisabledError, RuntimeSessionNotMappedError]` |
| `types.gen.ts` | `RuntimeUsageData` 后（+13） | 新增 `RuntimeUsageErrors`（404/503）+ `RuntimeUsageError` | ✅ 预期 | 同上 |
| `types.gen.ts` | `RuntimePromptData` 后（+17） | 新增 `RuntimePromptErrors`（404/409/503）+ `RuntimePromptError` | ✅ 预期 | M10-0-4 错误契约 |
| `types.gen.ts` | `RuntimePromptResponses`（+1） | `200` 体新增 `reused?: boolean` | ✅ 预期 | **R-117 核心项**（M10-0-4） |
| `types.gen.ts` | `RuntimeCancelData` 后（+13） | 新增 `RuntimeCancelErrors`（404/503）+ `RuntimeCancelError` | ✅ 预期 | 契约 `error: [RuntimeDisabledError, RuntimeSessionNotMappedError]` |
| `types.gen.ts` | `Event` / `GlobalEvent.payload` 联合类型（4+4 hunk） | **仅成员顺序变化**：80 个成员集合完全一致（脚本核验 `set_equal=True`，无新增/删除/重复） | ⚠️ 非契约语义变化（顺序漂移，无害） | 顺序来自 `BusEvent.effectPayloads()` 的 `Map` 插入序 = 模块注册/导入顺序；`tui.*`、`skill.used`、`server.connected`、`global.disposed` 在本分支被推后注册 |
| `types.gen.ts` | 声明位置移动（−55/+55、−24/+24、+8、+16） | `EventTuiPromptAppend` / `EventTuiCommandExecute` / `EventTuiToastShow` / `EventTuiSessionSelect` / `EventSkillUsed` / `EventServerConnected` / `EventGlobalDisposed` 7 个类型**整体平移**（内容逐字相同，仅位置） | ⚠️ 同上（顺序漂移） | 与上一行同源：类型首次注册顺序变化导致 spec `$defs` 顺序变化 |
| `sdk.gen.ts` | import 区（+4） | 新增 `RuntimeCancelErrors` / `RuntimeMessagesErrors` / `RuntimePromptErrors` / `RuntimeUsageErrors` 类型导入 | ✅ 预期 | 配套上面的新类型 |
| `sdk.gen.ts` | `Runtime.messages/usage/prompt/cancel`（4 处） | 错误泛型 `unknown` → `Runtime*Errors` | ✅ 预期 | 端点错误契约进入 SDK（客户端可按状态码窄化错误） |
| 其他 | `src/v2/gen/client/**`、`core/**`、`client.gen.ts`、`src/gen/**`、`src/v2/{client,data,index,server}.ts`、`src/*.ts`、`dist/**` | 无变化（prettier 报告 `unchanged`；`git status` 无改动） | ✅ | 生成器未越界 |

**无关漂移/大面积重写判定：未出现。** 生成器版本未变（`@hey-api/openapi-ts` 0.90.10，`package.json`/lockfile 无改动），spec 来源未变（默认 HttpApi），新增导出类型仅 11 个且全部为 `Runtime*`（脚本核验 `type names only_new` = 11 项，无删除项）；其余为纯位置/顺序平移，类型集合与内容逐字一致。**因此不构成「停下并报告」的情形，已保留改动在工作区（未提交）。**

补充说明：生成时工作区含其他 agent 的未提交改动（`packages/opencode/src/server/routes/instance/httpapi/server.ts`、`.../instance/index.ts`、`test/server/httpapi-cors.test.ts`、`docs/.../UI_PARITY.md`）。spec 由该工作树导出，但 diff 中**未出现**任何与之相关的 SDK 变化，即其他 agent 的在途改动未泄漏进 SDK 产物。

---

## 4. 验证结果

| 命令 | 目录 | 退出码 | 结果 |
| --- | --- | --- | --- |
| `bun ./packages/sdk/js/script/build.ts`（内含 `bun tsc` emit） | 仓库根 | **0** | 生成 + 类型编译通过 |
| `bun typecheck`（`tsgo --noEmit`） | `packages/sdk/js` | **0** | 通过（log: `/tmp/m10-sdk-typecheck.log`） |
| `bun typecheck`（`tsgo --noEmit`） | `packages/opencode` | **0** | 通过（log: `/tmp/m10-opencode-typecheck.log`） |
| `bun typecheck`（`tsgo -b`） | `packages/app` | **0** | 通过（log: `/tmp/m10-app-typecheck.log`） |
| `bun test test/server/httpapi-bridge.test.ts` | `packages/opencode` | **0** | 25 pass / 0 fail / 187 expect（log: `/tmp/m10-bridge-test.log`） |

均使用固定 bun 1.3.13。`packages/sdk/js` 内无单元测试文件（无 `*.test.ts`）；`packages/opencode` 中与本契约最接近的是 `httpapi-bridge.test.ts`（HttpApi/legacy 路由 parity），已运行通过。

---

## 5. 对 `packages/app` 的影响与处置

- `packages/app` 未引用任何 `Runtime*` SDK 类型（grep `RuntimePromptResponses|RuntimePromptError|runtime.session` 无命中），其 SDK 导入集中在 `Event` / `Session` / `Message` / `Part` / `Provider` 等（`@opencode-ai/sdk/v2`、`/v2/client`）。
- 本次对 `Event` / `GlobalEvent` 仅是联合成员顺序变化（集合一致），对可辨识联合的赋值与窄化无影响。
- `bun typecheck`（`tsgo -b`）在 `packages/app` **退出码 0** → **无需修改 app，未做任何 app 改动**。

---

## 6. 遗留风险 / 建议（不阻塞）

1. **R-138 续传语义未进入 SDK 类型**：`Last-Event-ID` 由 handler 读请求头，但 HttpApi 契约未声明 header 参数，`GlobalEventData` 无 `headers`。调用方只能经 client 的 `headers` 选项手传，类型上不受保障。若需 SDK 可见，需在 `groups/global.ts` 声明 header 参数（属 `packages/opencode/src/**`，本次**未改**，按纪律留给 owner）。
2. **`/capabilities`（M10-C-6）不在 SDK 范围**：DSH control-plane 插件端点，由 `src/runtime/control.ts` 手写客户端消费；R-117 条目若把它列为 SDK 漂移项，建议在风险登记中修订措辞。
3. **联合类型顺序漂移**：后续若再有人做 parity diff，会看到 80 个成员的顺序噪声；根因是 `BusEvent` 注册顺序随导入图变化，产物稳定但对 diff 不友好。可选缓解：让 spec 生成按 `type` 字面量排序（属生成器/opencode 侧改动，未做）。
4. `openapi.json` 为中间产物（脚本结束时删除），因此本次无 `packages/sdk/js/openapi.json` 变更可供留档；如需 spec 快照需单独执行 `bun dev generate > openapi.json`。
5. 生成期间工作区存在其他 agent 的未提交改动（见 §3 补充），若后续有人重跑生成，spec 可能受这些在途改动影响；建议合并前在干净树上再跑一次确认幂等。

## 7. 未执行项

- **未执行**：git commit / push / 切分支 / 发布（按纪律）。改动仅保留在工作区。
- **未执行**：手改任何生成产物（`src/v2/gen/**` 全部由脚本产出，无手工修改、无临时标注）。
- **未执行**：`packages/opencode/src/**`、`packages/octo-*`、`packages/desktop` 的任何修改。
- **未执行**：`packages/app` 修改（typecheck 通过，无必要）。
- **未执行**：Hono spec parity diff（`OCTO_SDK_OPENAPI=hono`）——非本任务范围；`packages/app` 全量单测、`packages/opencode` 全量测试（非 SDK 相关，未跑）。
- **BLOCKED**：无。
