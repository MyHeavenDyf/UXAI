# M11-0-15 M10-B 遗留

- 日期：2026-12-19（第一百五十一批）

## M10-B-5 打包源固化（已实施）

- `stage-runtime-resources.ts`：`OCTO_DSH_SOURCE` **必须显式提供**（移除 `~/dsh-spikes/...` 私有默认）；`EXPECTED_DSH` 默认改为 `0.3.0-rc.2`；Node 门槛改为 `^24.22.3 || >=26.13.1`（Node 25 不支持）。
- `process.ts`：`MIN_NODE=[24,9,0]` 替换为 `supportsDshNode`（与 0.3 engines 对齐）；错误信息/注释同步。
- `test/runtime/fixtures/node-bin.ts` 改用同一 `supportsDshNode`，避免测试夹具与产品门槛漂移。
- 验证：
  - 无 `OCTO_DSH_SOURCE` 时脚本明确报错并 exit 1；
  - 显式 `OCTO_DSH_SOURCE=.tmp/dsh03/dsh/node_modules` + `OCTO_NODE_BIN=.tmp/node24` → `up to date (DSH 0.3.0-rc.2, Node 24.22.3)`，exit 0；
  - `process.test.ts` → **5 pass / 0 fail**（含 Node 版本矩阵）；desktop/opencode typecheck exit 0。
- 必配变量已写入脚本头注释：`OCTO_DSH_SOURCE`（解压后的 node_modules）与 `OCTO_NODE_BIN`（Node 满足 engines）。

## `dsh-api-settings-controller` 未激活（根因仍未定位，已知偏差）

- 现状：profile 有 `settings-controller` 行、包已链接进 profile `node_modules`、依赖（llm/agentDefaultModel/typertGateway/settings/credentials 等）均存在；0.3 spike 探针仍为 `settingsController=false`（M10-B-3 §3.1）。
- 本轮未找到根因（0.3 侧行为或 composition 缺 settings-domain provider 仍需 DSH 侧确认）；按任务书「若无法激活，记录已知偏差并确保自投影兜底有测试覆盖」处理。
- 自投影兜底：`packages/opencode/test/runtime/model-bridge.integration.test.ts` 的「the DSH model catalog lists the bridged models」覆盖（真实 DSH 下 catalog 由自投影生成）。
- 该偏差保留在 DOD #3 / R-115 的已知偏差中；不静默改口径。
