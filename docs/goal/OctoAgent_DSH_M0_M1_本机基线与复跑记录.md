# OctoAgent DSH · M0 与 M1 本机验收记录

2026-12-30 · `exp/harness-base-switch` · 对应 [方案 V1.1](OctoAgent_DSH_底座切换测试与修复方案_V1.1.md)

**本机基线已建立，H01 双实例通过。** 本轮范围限定为当前 Mac。已复现重复副作用，发布仍受阻。下述证据只覆盖 M0 与 M1，不构成 M2–M4 通过结论。

## M0 基线

| 维度 | 冻结值与依据 |
|---|---|
| 迁移前源码 | `3d7ea3d90da5fe3187c75064719e58cd5655b4bc`，本机 dev 与候选的共同祖先。仅固定对照版本，未运行旧版 |
| 候选源码 | `61b20108d8b88243758b3400afa06ce791fa85ba` 加工作区测试夹具，无产品逻辑修改。每次另存实际 HEAD |
| 环境 | macOS 26.6.2 x64，Chrome 159.0.8154.113，Playwright 1.59.1，Bun 1.3.13，独立 Node 24.23.0，DSH 0.3.0-rc.2 |
| 模型与授权 | 临时本地 octo-test/test-model，OpenAI 兼容流，固定脚本无采样。只启用测试 provider，隔离 HOME、XDG、DB、DSH profile、Git 项目和浏览器上下文。仅测试配置允许 bash，不使用生产账号或外发工具 |
| 安装包 | 本机已有 Octo Agent Dev 1.14.41，app.asar SHA-256 为 `1b6cc15ba8532d2854a6ab1a7f76c0e21e0b6a3ae16d5ff737ef35d56aa0b3ce`。未能确认包的构建 SHA，单列为窗口驱动冒烟 |
| 清单 | [baseline.ts](../../packages/app/e2e/octo/baseline.ts) 固定 33 个场景、279 条本机层级和变体组合。H1 50、H2 87、U1 88、U2 54。H17 归入 H07-C/D。仅 H01 的 U1 两个实例是本次页面必测集合 |

### 已复现的阻断风险

执行 [真实崩溃用例](../../packages/opencode/test/runtime/m10-tool-side-effect.test.ts#L310) 及 [Goal 集成用例](../../packages/opencode/test/runtime/m15-t9-goal-recovery.integration.test.ts)。最终复跑 4 项通过、0 失败、30 条断言。崩溃用例以观察到历史缺陷作为断言成功条件。

| 风险与责任角色 | 故障点与实测 | 下一阶段关闭条件 |
|---|---|---|
| R-101 · 运行时恢复模块负责人 | 外部账本提交后、回执持久化前 SIGKILL DSH。模型 abstain，1 → 1。模型 retry，1 → 2 | 同一操作恢复时先对账，结果未知暂停。通过 H07-A 至 E，用户独立再授权仍有效 |
| R-119 · 工具桥模块负责人 | 两次请求参数相同，工具上下文 callID 均为 null | 验证标识从 DSH 到真实工具的传递，另测更换调用 ID 的业务重试。保留旧风险复现证据 |

当前按模块登记责任，仓库未指定个人。证据见 [本机脱敏记录](deepseek-harness-migration/m01-local-evidence.json)。

## M1 执行结果

[Playwright 入口](../../packages/app/e2e/octo/h01.octo.ts) 在 Make 页面按 Enter 发送。每个实例独立启动前端、服务与模型，等待健康响应、事件订阅、模型目录和对应项目就绪。两个实例都提交后才允许模型响应。真实工具读取 input.txt、运行 change.sh 和 verify.sh。校验成功标记只在脚本检查通过后输出。随后关闭页面，在同一隔离浏览器上下文新开原会话并验证回复与对端标记隔离。

| 实例 | 项目标记 | 前端 / 服务 / 模型端口 | 真实写入 | 结果 |
|---|---|---|---|---|
| A | b416ddd0-4 | 58273 / 58271 / 58259 | 1 | 读回与新页通过 |
| B | b8d20d08-d | 58274 / 58272 / 58264 | 1 | 读回与新页通过 |

- 两个项目只允许目标文件和夹具计数账本发生变化。正向记录封存后，再在 A 的临时副本执行同一脚本，实测计数达到 2。重复写入、缺 B 记录、错误 DSH 版本三组输入都被判定拒绝。
- 本轮执行 ID 为 `b78a4ef6-5590-484f-aa52-96dd1587db62`。服务退出后核对进程组及六个端口释放，删除临时工作区。首次完整试跑 ID 为 `8aed8199-f753-4f5e-903c-954445db6c01`。最终复跑增加 Git 变更清单、端口回收与证据完整性断言。
- 本机现有安装包通过独立临时目录启动，检查真实 `oc://renderer` 可见窗口、资源目录、包内版本及摘要，随后退出。未执行已登录 U01、企业模型或迁移演练。
- 调试时发现切换分支后缺 yaml 符号链接，已从本机缓存恢复锁定版本 2.8.3。系统 Node 24.19.0 低于运行要求，改用仓库预置版本。曾遇到临时 Bun 执行文件 ENOEXEC、并发试跑的 Trace 路径冲突、工作区外写入计数缺失。现按独立运行 ID 存证，在项目内持久计数，基线与页面命令分开执行。早期失败留下的测试实例和临时目录已清理。

## 本机复跑

从仓库根目录逐段执行。需要已安装的锁文件依赖、本机 Chrome 和 packages/desktop/runtime 下的 Node、DSH。使用其他同版本闭包时将 OCTO_NODE_BIN、OCTO_DSH_BIN 设为绝对路径。可用 OCTO_CHROME_BIN 指定浏览器。若 bunx 缓存被其他安装任务更新，避免并发改写，必要时将 OCTO_BUN_BIN 指向独立的 1.3.13 可执行文件。

```sh
(
  cd packages/opencode &&
  OCTO_DSH_BIN="$PWD/../desktop/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
  OCTO_NODE_BIN="$PWD/../desktop/runtime/node/bin/node" \
  bunx --bun bun@1.3.13 test test/runtime/m10-tool-side-effect.test.ts test/runtime/m15-t9-goal-recovery.integration.test.ts --timeout 300000
)

(cd packages/app && bun run test:octo:m1)

(cd packages/desktop && node scripts/octo-window-smoke.mjs "dist/mac/Octo Agent Dev.app/Contents/MacOS/Octo Agent Dev")

(cd packages/app && bun typecheck && bun typecheck e2e/octo/tsconfig.json)
(cd packages/opencode && bun typecheck)
```

页面入口可在同配置的本机自动任务中直接运行。关闭框架重试。输出在 `packages/app/e2e/test-results/octo-<运行 ID>/`，包括 baseline.json、junit.xml、A/B.json、negative-controls.json 和进程日志。失败另存 Trace。原始日志与 Trace 仅本机保留。不要将包含请求或身份信息的原件上传。基线清单冻结的是预期覆盖范围，执行覆盖以实际报告为准。

## M15 逐项缺口

以下取自 [历史 V3 第 5 节](OctoAgent_M15_DSH原生能力对齐与稳定性修复验收记录_V3.md#L161)。第三列为当时的证据与未覆盖边界。本轮 H01 不关闭任何原专项。V09 补充了当前版本 Goal 冷启动及命令路径证据，页面仍待验。

| 编号 | 本机完整验收 | 历史证据与待补边界 |
|---|---|---|
| P01 | 未测 | 真实 profile 启动、升级、回退未执行；F2 只覆盖检查失效 |
| P02 | 未测 | 取消、拒绝、受保护项、缺 pnpm、不兼容版本未执行 |
| P03 | 未测 | 全新 profile 无索引到首次调用未执行 |
| P04 | 未测 | Git/tarball/本地目录预检未执行；A→B 竞态由组件测试覆盖 |
| P05 | 未测 | 两页插件工具/命令真实 E2E 未执行 |
| P06 | 未测 | 对话 `plugin_market` 到预填的真实页面 E2E 未执行 |
| W01 | 未测 | 真实 DSH 工作流后端通过；页面与子会话跳转未执行 |
| W02 | 未测 | 真实 DSH 前后台工作流通过；页面刷新、重放和 Jobs 关联未执行 |
| W03 | 未测 | F5 队列投递单测通过；两页工作流选择/排队页面未执行 |
| W04 | 未测 | F6 面板与投影单测通过；长历史真实回看未执行 |
| X01 | 未测 | 工作流运行期间修改需重启的插件配置未执行 |
| V01 | 未测 | Make/Insight Goal 工作区与图片输入页面未执行 |
| V02 | 未测 | 模型/推理档对照请求未执行 |
| V03 | 未测 | Plan 详情、自定义反馈和刷新展示未执行 |
| V04 | 未测 | 共享判定纯函数通过；两端真实超时交互与目标引用未验证 |
| V05 | 未测 | 首条/中间/末条继续、Fork 失败和显式回滚未执行 |
| V06 | 未测 | A→B 快速切换与 Teams 元数据迟到未执行 |
| V07 | 未测 | 同文不同附件、编辑、停止、删除、指导未执行；F5 投递单测仅覆盖队列意图 |
| V08 | 未测 | 繁忙折叠新增成员、子任务提问和授权定位未执行 |
| V09 | 未测 | DSH Goal 生命周期/暂停重启恢复/上下文有集成证据；真实页面未执行 |
| V10 | 未测 | 未执行 4806 与候选的性能对照 |
| A01 | 未测 | Plan 修改、刷新、批准、拒绝写入和回看未执行 |
| A02 | 未测 | 两条排队、指导与原轮结束竞争未执行；F5 只覆盖队列投递 |
| A03 | 未测 | 断连、退出运行时、限流后继续未执行 |
| A04 | 未测 | Goal+Teams 四组合、同名成员引用/返回/停止页面未执行；Teams 后端通过不替代页面 |
| A05 | 未测 | A/B 会话权限隔离、目录外写入、过期审批和切回未执行 |
| A06 | 未测 | 工具失败、输出上限、重试、审批、压缩后的时间线未执行 |
| A07 | 未测 | 超过 50,000 字符日志尾部错误、并行作业、重连和单独停止未执行 |
| A08 | 未测 | 正文命令误触发、带图命令、本地文件、Skill/MCP 和目录切换未执行 |
