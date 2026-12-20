# M11-0-15 M10-B 遗留

- 日期：2026-12-19（第一百五十一批）；2026-12-20（第一百六十四批）

## M10-B-5 打包源固化（已实施）

- `stage-runtime-resources.ts`：`OCTO_DSH_SOURCE` **必须显式提供**（移除 `~/dsh-spikes/...` 私有默认）；`EXPECTED_DSH` 默认改为 `0.3.0-rc.2`；Node 门槛改为 `^24.22.3 || >=26.13.1`（Node 25 不支持）。
- `process.ts`：`MIN_NODE=[24,9,0]` 替换为 `supportsDshNode`（与 0.3 engines 对齐）；错误信息/注释同步。
- `test/runtime/fixtures/node-bin.ts` 改用同一 `supportsDshNode`，避免测试夹具与产品门槛漂移。
- 验证：
  - 无 `OCTO_DSH_SOURCE` 时脚本明确报错并 exit 1；
  - 显式 `OCTO_DSH_SOURCE=.tmp/dsh03/dsh/node_modules` + `OCTO_NODE_BIN=.tmp/node24` → `up to date (DSH 0.3.0-rc.2, Node 24.22.3)`，exit 0；
  - `process.test.ts` → **5 pass / 0 fail**（含 Node 版本矩阵）；desktop/opencode typecheck exit 0。
- 必配变量已写入脚本头注释：`OCTO_DSH_SOURCE`（解压后的 node_modules）与 `OCTO_NODE_BIN`（Node 满足 engines）。

## `dsh-api-settings-controller` 激活（已澄清，第一百六十四批）

- `/session/composition` 新增运行期探针 `settingsController: ctx.get('settingsController') !== undefined`；真实 DSH 0.3 运行期返回 `true`，说明 profile 行、包链接（profile `node_modules` 软链）与依赖闭包（llm/agentDefaultModel/typertGateway/settings/credentials 等）都成立。
- 此前 0.3 spike 的 `settingsController=false` 是启动早期探针的时序假阴性（M10-B-3 §3.1），不是插件未激活；0.2.2 的 profile 不发射这个 0.3 专属行，探针为 `false` 属版本范围。测试断言 `settingsController === isDsh03(dshVersion)`。
- 测试：真实 DSH 0.3 与 0.2.2 `service.integration.test.ts -t "M10-C-1: the four composition plugins"` 各 **1 pass**；opencode typecheck exit 0。
- 自投影兜底仍保留（不是该服务的替代）：`packages/opencode/test/runtime/model-bridge.integration.test.ts` 的「the DSH model catalog lists the bridged models」继续覆盖模型目录自投影。
- DOD #3 / R-115 的「settings-controller 未激活」已知偏差据此关闭，不静默改口径。
