# Studio 无限画布测试

本目录对应评审稿 NC-001 至 NC-120。完整步骤、预期、优先级、依赖、脚本及剩余人工检查见 [CSV](../../../../../docs/testing/studio-canvas-test-cases.csv)。`catalog.tsv` 保留原评审内容，`coverage.ts` 将编号映射到实际断言。复用已有测试，新增断言的名称带 `NC-`。

## 执行

所有命令从 `packages/app` 执行，运行器自动在正确包目录执行测试，不从仓库根运行测试。

```sh
# 列出全部用例或某些用例
bun run script/studio-canvas/run.ts --list
bun run script/studio-canvas/run.ts --case 021,036,053 --list

# 执行指定编号，包括其全部自动化检查
bun run script/studio-canvas/run.ts --case 021,036,053

# 执行全部已实现的自动化检查
bun run script/studio-canvas/run.ts --all --automated-only

# 完整验收门禁：尚有人工项时返回 2，不报全部通过
bun run script/studio-canvas/run.ts --all

# 查看剩余人工步骤
bun run script/studio-canvas/run.ts --case 115,116,118 --manual
```

共享检查按首次引用的编号顺序、按文件分批执行一次，报告中的用例保持 001～120 顺序。每个文件使用明确的名称过滤，零匹配、跳过测试、缺失 JUnit、进程异常均记为阻塞。报告位于 `packages/app/.artifacts/studio-canvas/<UTC运行标识>/report.json`，另有 `latest-report.json`、各组日志和 JUnit。

退出码：0 为自动化检查通过（使用 `--automated-only` 时仍会列出人工待验收）；1 为失败或阻塞；2 为自动化通过但仍有人工检查。组件测试使用真实 Solid 组件与 X6，复用既有 HTTP 测试替身，不代表真实模型或浏览器端到端验收。服务端测试使用临时目录和真实 SQLite；部分测试启动本地上游测试服务，不调用付费模型。

## 浏览器与性能脚本

`browser.config.ts` 不启动或重启应用、后端。需要已运行的测试环境、Chromium 及有效登录状态；请使用隔离测试画布。通过环境变量指定完整地址，不读取开发者个人凭据。

```sh
STUDIO_HOME_URL='http://localhost:4444/实际首页路径' \
  bunx --no-install playwright test --config script/studio-canvas/browser.config.ts --grep 'NC-001|NC-002'

STUDIO_CANVAS_URL='http://localhost:4444/实际画布地址' \
  bunx --no-install playwright test --config script/studio-canvas/browser.config.ts --grep 'NC-111|NC-117|NC-119'

# 分别准备 100 / 300 / 500 节点画布，保持有代表性的连线、编组、图片和视频负载
STUDIO_CANVAS_URL='http://localhost:4444/实际画布地址' STUDIO_CANVAS_NODE_COUNT=500 \
  bunx --no-install playwright test --config script/studio-canvas/browser.config.ts --grep NC-118
```

示例地址须替换为实际地址。需要时设置 `STUDIO_STORAGE_STATE` 指向 Playwright 登录状态文件；不要提交该文件。截图和指标写入上述 artifacts 目录。性能脚本输出 179 个帧间隔、P50/P95/最大帧间隔、长任务、媒体及连线数量。它验证采样完成和节点数，**不把未批准的性能阈值判为通过**。截图需人工对照，内存采样需配合堆快照与资源检查，真实触控板和 IME 需要实机。

浏览器脚本的 JUnit/JSON 不自动合并入包级结果，避免一次截图采集被算作视觉验收通过。运行后按编号记录人工结论。

## 在当前 Agent 窗口观看测试

`live-visual.ts` 连接已经运行的 Electron 调试端口 `127.0.0.1:9222`，不启动或重启应用。它从应用界面进入独立 QA 画布，放慢操作并显示用例编号、状态和点击标记。窗口右上角支持暂停/继续；“结束本轮”会在当前用例结束后的检查点停止。暂停也在用例边界生效，不会打断正在进行的上传或保存。

```sh
# 从 packages/app 执行；当前应用须已运行且已登录
STUDIO_TEST_SLOW_MS=300 bun run script/studio-canvas/live-visual.ts

# 仅在当前窗口仍处于 live-context.json 记录的同一 QA 画布时重跑选定组
STUDIO_TEST_RESUME=1 STUDIO_TEST_GROUPS=057 bun run script/studio-canvas/live-visual.ts

# 当前 QA 画布须已有上传的本地图片；采样后恢复该测试画布
bun run script/studio-canvas/live-performance.ts

# 汇总 120 条逐项结果、截图、包级日志及性能数据
bun run script/studio-canvas/live-report.ts
```

`live-visual.ts` 会阻止生成接口 POST，遵守“仅界面与本地测试”的选择。上传使用 `/private/tmp/studio-canvas-fixtures/` 的合成测试图片。`live-context.json` 由首次环境准备保存入口与 QA 画布地址；缺少时先准备该上下文，避免指向个人画布。临时进度浮层只存在于测试浏览器会话，不修改产品源码。关闭调试连接不会关闭应用。

真实界面截图在 `.artifacts/studio-canvas/live-visual`；本地性能数据在 `live-performance`。汇总输出 `docs/testing/studio-canvas-results-2026-12-05/index.html` 和 `results.json`，明确区分包级断言、部分界面步骤与未执行内容。测试定位失败须复核与重跑，不直接认定为产品缺陷。

## 记录人工验收

完成所有剩余步骤后保存截图、视频或检查记录，并由实际执行人记录结论：

```sh
bun run script/studio-canvas/run.ts --record 115 --result pass \
  --reviewer '实际执行人' --evidence /绝对路径/设备验收记录.txt
```

`--result` 支持 `pass` 和 `fail`。证据必须存在且非空，记录绑定用例规格与证据摘要。规格或证据变化后原结论失效。人工通过不会掩盖自动化失败；记录过程不执行自动化测试。未录入结论始终为 `manual_required`。

## 待评审口径

| 依赖 | 本轮候选口径 |
| --- | --- |
| D1 | Studio 默认对话，用户切换后进入画布首页 |
| D2 | 首页显示真实最近画布，不使用固定示例 |
| D3 | 视频生成、编辑与真实播放是否全部纳入本期待确认 |
| D4 | 空白图片允许待就绪连接，缺少有效来源时禁止下游发送 |
| D5 | 当前打开期间最多 30 步撤销；编辑可回退，真实任务不可回退；无画布重做 |
| D6 | 最新方案与设计系统确定视觉基线，顶栏高度及浮层边界差异需评审 |
| D7 | 暂按 500 节点、单批 10 张、单图 10MiB、名称 200 字符及模型引用数限制 |
| D8 | 禁止全部循环；建立时按水平位置定向，后续移动不反转 |
| D9 | 普通节点是否默认携带当前图片待确认。当前代码存在当前图续创行为，与原评审稿“不自动引用自身图片”有差异，NC-084 不自动宣称通过 |

下载命名、重名策略和性能阈值尚未形成最终验收规范。CSV 中保留依赖，不根据实现反推需求。

## 类型检查

分别从 `packages/core`、`packages/app`、`packages/opencode` 运行 `bun typecheck`。浏览器脚本可用 `bunx --no-install playwright test --config script/studio-canvas/browser.config.ts --list` 检查加载；没有目标环境和浏览器时不能宣称已执行浏览器验收。
