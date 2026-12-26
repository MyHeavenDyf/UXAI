# OctoAgent M14 核心交互修复验收记录（V3.1）

- 日期：2026-12-26
- 分支：`exp/harness-base-switch`
- 基线 HEAD：`7c58656f3da3ae8609091151e936161f9c2f7cd8`
- 候选提交：当前工作区改动（**未提交**）；本次没有 commit、合并、发布或删除历史数据
- 任务书：[OctoAgent_M14_核心交互修复任务书_V3.1.md](./OctoAgent_M14_核心交互修复任务书_V3.1.md)

> 工作区在本次开始前已有权限/问题 pending replay 的未提交修改（`permission/pending-registry.ts`、`question/pending-registry.ts`、`runtime/approval.ts`、`runtime/question.ts`、对应 route/tests 及未跟踪的 `httpapi-runtime-asks.test.ts`、`packages/ui/.artifacts/`）。这些修改已原样保留，未回退、未删除，也不属于本次 M14 的结论范围。

## 环境

- macOS，Asia/Shanghai
- DSH：`0.3.0-rc.2`
- DSH bin：`/Users/ucd/Documents/GitHub/UXAI/packages/desktop/dist/mac/Octo Agent Dev.app/Contents/Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`
- 打包 Node：`/Users/ucd/Documents/GitHub/UXAI/packages/desktop/dist/mac/Octo Agent Dev.app/Contents/Resources/node/bin/node`（v24.23.0）
- Bun：`1.3.13`（`bunx --bun bun@1.3.13`）
- 真实 DSH 测试模型：`octo-m13/m13-model`（测试配置声明 `attachment: true` 与 text/image modalities；文本模型会触发 DSH 的 `[image omitted ...]`）

真实 DSH 测试统一设置：

```bash
export OCTO_DSH_BIN="/Users/ucd/Documents/GitHub/UXAI/packages/desktop/dist/mac/Octo Agent Dev.app/Contents/Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js"
export OCTO_NODE_BIN="/Users/ucd/Documents/GitHub/UXAI/packages/desktop/dist/mac/Octo Agent Dev.app/Contents/Resources/node/bin/node"
```

## 实现摘要

- **T1 命令上下文/正文**：命令正文保留原始缩进，不进入普通消息的空白压缩；工作区上下文改为独立 `context` part，经 DSH prompt context 通道注入（新增 `session/context` 与 `setContext`），`/goal` objective 不再混入 `[Artifact Folder]`/文件清单；纯控制命令不启动模型、不消费附件；Make/Insight 共用分类、正文剥离和上下文构造；native 与 legacy `/goal` route 都处理该 context。
- **T2 附件/草稿**：Insight 命令提交透传图片、模型和推理档位；提交时快照完整草稿，拒绝时只在编辑器仍为空时恢复；成功时只移除本次提交的图片/引用，用户后来输入不被覆盖。Make 命令路径同样只清理本次提交的完成附件，提交后立即清除本次引用；纯控制 + 附件明确拒绝并保留。图片命令要求模型具备 DSH `attachment` 能力，否则明确拒绝并保留输入。
- **T3 revert**：首条消息回退不再删除源会话，输入恢复；回退边界持久化到 `octo:make:fork-boundary:<sessionID>`，重载/切换会话后可恢复，fork 成功后清除。
- **T4 团队开关**：读语义、未就绪不显示“关闭”、会话切换取消确认、旧会话在途写结果不污染新会话；相关组件测试补齐。
- **T5 队列回执**：按可靠 ID 优先匹配，ID 冲突禁止按正文配对，同文且无唯一标识时保留待确认；移除/steer 成功后的行先隐藏，避免动作完成后仍显示旧行。
- **T6 计划/协作**：composer 显示 plan projection 状态并支持 `/plan off`；冷会话从日志折叠 `plan/mode`；plan 详情透传到 question dock；custom 反馈答法正确拆分；协作面板在 busy + 折叠时保留结构事件探测，发现后加入的新成员。
- **其他**：重新生成 SDK（`QuestionInfo.detail` 一行）；新增命令分类、队列匹配、revert boundary、plan 组件/详情和真实 DSH context/image/plan 测试。

## 验证结果

### 类型检查与静态检查

```bash
cd packages/app && bunx --bun bun@1.3.13 typecheck        # 通过
cd packages/opencode && bunx --bun bun@1.3.13 typecheck   # 通过
git diff --check                                           # 通过
```

### 应用测试

| 范围 | 结果 |
|---|---|
| `utils/command-dispatch.test.ts` | 6 pass |
| `utils/queue-receipt-match.test.ts` | 5 pass |
| `pages/make/utils/fork-boundary.test.ts` | 3 pass |
| `pages/insight/utils/slash-command.test.ts` | 2 pass |
| `pages/insight/components/question-dock.test.tsx`（browser conditions） | 1 pass |
| `pages/make/utils/restore-draft.test.ts` + `turn-anchor-text.test.ts` | 28 pass |
| `components/native-queue-dock.test.tsx` | 6 pass |
| `components/native-agent-panel.test.tsx` | 11 pass |
| `components/native-collab-panel.test.tsx` | 9 pass |

UI 测试命令使用 `OCTO_M13_UI_TEST=1` 与：

```bash
bunx --bun bun@1.3.13 test --conditions=browser --preload ./happydom.ts --preload ./solid.preload.ts <path>
```

### 后端与真实 DSH 测试

```bash
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/question.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m13-goal-lifecycle.integration.test.ts
cd packages/opencode && bunx --bun bun@1.3.13 test test/runtime/m13-a09-a31-restart.integration.test.ts
```

| 测试 | 结果 |
|---|---|
| `question.test.ts`（question detail/custom 答法） | 8 pass |
| `integration.test.ts` | 5 pass |
| `m13-goal-lifecycle.integration.test.ts`（含 context / image / plan） | 6 pass |
| `m13-a09-a31-restart.integration.test.ts` | 1 pass |

真实 DSH 的 goal lifecycle 测试覆盖：

- context part 不进入 `/goal` 的 objective，且模型请求中可见；
- 带图片的 `/goal` 在模型声明 `attachment: true` 后，图片作为 `image_url` 进入实际模型请求；objective 保持干净；
- `/plan` 的 plan projection 可读，`/plan off` 可关闭；
- goal 完成、暂停、重启、编辑等原有生命周期未回归。

### SDK

```bash
cd packages/sdk/js && bunx --bun bun@1.3.13 script/build.ts
```

生成差异仅 `packages/sdk/js/src/v2/gen/types.gen.ts` 中 `QuestionInfo.detail?: string`。

## 未验证项与遗留风险

1. **V04 的“超时先核对回执”未实现主动对账**：当前命令失败会返回失败并尽量恢复草稿，但不会在超时后主动查询目标/计划状态判断命令是否实际生效；也没有自动重发。DSH `/goal` 对已有目标的唯一性会阻止创建第二个目标，但 `/plan` 超时后用户手动重试仍可能重复切换。页面级“拒绝/超时/迟到响应”交互未做自动化点击测试。
2. **V05 首条/中间/最后一条 revert 的真实点击路径未自动化**：本次补了 revert boundary 的持久化单测，首条消息不再删除源会话的代码路径已实现并做代码审查；仍需手动走查首条/中间/最后一条及 fork 失败场景。
3. **V01/V02/V03 的前端整页 E2E 未运行**：目标上下文、图片、plan projection 由真实 DSH 后端测试覆盖；Insight 页面内模型/推理档位 payload 只经类型检查和代码审查，没有组件级真实请求断言。plan 详情渲染有独立组件测试，custom 反馈答法有后端测试。
4. **V06 的跨会话真实 API 竞争未实测**：团队开关的元数据迟到、切换取消、旧请求返回测试使用 mock composition；没有在真实 DSH 进程上制造跨会话 API 竞争。
5. **V08 的 busy + 折叠新成员发现使用 mock 事件流**：组件测试覆盖了结构事件触发后新成员出现，但没有在真实 DSH 长跑会话上验证事件流时序。
6. **V09 的 legacy-engine `/goal` 未由真实 DSH 用例覆盖**：native 生命周期、暂停/重启、计划投影已通过；legacy `/goal` 的 context 注入/过滤代码已改两套 route，但当前真实测试走 native 路径。
7. **V10 性能未测量**：没有 100 次切换/历史会话基准；新增了 plan 状态常驻事件订阅和 busy+折叠协作事件探测（后者仅在 busy 折叠时开启，路径切换会清理）。冷会话 plan projection 会读一次会话日志，成本未做基准。需要在真实大会话上补测。
8. **桌面打包副本未重建**：`packages/octo-runtime/index.js` 已更新，但 `packages/desktop/dist/mac/Octo Agent Dev.app/Contents/Resources/...` 下的打包副本未同步；打包/发布前必须重建桌面资源。
9. 未做截图或人工验收记录。

## 代码取舍说明

- 命令失败时，只有编辑器仍为空才恢复原草稿；若用户已经输入下一条，优先保留新输入，原命令草稿不会覆盖它。这是“拒绝恢复”和“新输入不被覆盖”在同一条输入框内的取舍。
- 命令图片判断使用 DSH 实际采用的 `capabilities.attachment`，不是仅看 `modalities.input`。模型若只声明文本/图像 modalities 但没有 attachment，会按“图像能力不支持”拒绝并保留输入，避免 DSH 静默省略图片。
- Make/Insight 成功后只移除本次提交的附件、引用和图片；状态清理不再用空数组整体覆盖，避免清掉异步期间新增的输入。

## 结论

T1–T6 的代码修改、针对性测试和真实 DSH 后端验证已完成；候选工作区保持未提交。P0（T1–T3）的主路径已实现，但 V04 的超时回执对账、V05 的真实 revert 点击链路、V10 的性能基准仍属于未验证项，需在后续候选或人工验收中补齐。
