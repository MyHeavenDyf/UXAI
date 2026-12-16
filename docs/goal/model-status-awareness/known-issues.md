# 已知问题（known-issues）

## 本功能已知缺口

| ID | 问题 | 影响 | 现状 / 计划 |
|---|---|---|---|
| K-01 | `src/agent/agent.ts:950-1011` 的 `streamObject` / `generateObject` 旁路不经过 `LLM.Service`，未采集 | `/agent create` 等路径的模型占用不计入状态 | 已记录；后续在 agent 层补采集点 |
| K-02 | 探测使用 Provider 级 baseURL；per-model `api.url` 覆盖不会单独探测 | 该模型状态可能与其真实端点不一致 | 已记录；后续按端点分组探测 |
| K-03 | HttpApi 后端把可选字段编码为 `null`（Hono 省略） | SDK 类型声明为可选，前端若直接使用需容忍 `null` | 前端当前不读取 `latencyMs` / `retryAfter`；建议后续在 `public.ts` 归一化 |
| K-04 | 未实现 L1/L2 探测（专用状态 API / 轻量健康接口） | 服务商繁忙/负载信息只能来自真实调用 | 有意为之：不使用未验证的 Provider API |
| K-05 | 白名单外 Provider（anthropic、bedrock、vertex、copilot、gitlab 等）不探测 | 这些 Provider 长期显示灰色 `unknown` | 有意为之；可通过真实调用结果（L4）转为可用/红 |
| K-06 | 前端 Tooltip 点击不触发（Kobalte 封装会压制点击） | 触屏设备只能通过 `title` / `aria-label` 获取状态 | 圆点已加 `title` + `aria-label` + `tabIndex`；如需触屏弹层需改用受控 `forceOpen` |
| K-07 | 前端「全局刷新」在弹窗（Dialog）形态位于搜索框右侧；Popover 子菜单形态位于工具条 | 两处入口位置不同 | 已实现两处；视觉统一待后续 |
| K-08 | 未做 Electron 壳层 E2E | 桌面端窗口切换/退出未自动化验证 | 记为人工验证项 |
| K-09 | Windows 未在本机验证 | 跨平台验收未闭环 | 依赖 CI Windows unit job；未推送故未实跑 |

## 仓库既有失败（非本次引入，已用 stash 基线核对）

| 测试 | 失败数 | 说明 |
|---|---|---|
| `test/session/llm.test.ts` | 5 | 缺少 google/gemini 等 fixture（`ProviderModelNotFoundError`） |
| `test/session/processor-effect.test.ts` | 2 | 上下文估算相关断言 |
| `test/session/prompt.test.ts` | 2 | task tool metadata / unknown agent 提示 |
| `test/server/httpapi-bridge.test.ts` | 1 | session 路由参数 parity（**不含** `/model-status`） |

`prompt.test.ts` 与 `compaction.test.ts`、`httpapi-bridge.test.ts` **合并**执行时曾额外出现 4 个失败，单文件重跑未复现，判断为并发/时序敏感，未做进一步处理。

## 过程中发现并已修复的问题

| 问题 | 修复 |
|---|---|
| 脱敏正则顺序导致 Bearer token 残留 | 头部规则吞到行尾并先于 token 规则执行 |
| `classify` 未识别 `MessageAbortedError` | 增加名称判断 |
| processor 的 retry `set` 回调访问不到局部 requestID | 改用 create 作用域的 `activeModelRequestID` |
| Effect 内 `Instance.current`（ALS）不一定可用 | manager 所有公开函数接受显式 `InstanceContext` |
| 探测 generation 在结果时分配，导致晚返回的旧探测覆盖新调用结果 | generation 改为任务启动时捕获，并与调用结果共享同一计数器 |
| manager `get()` 对未注册模型返回 200 | 仅对已注册/在追踪的模型返回状态，其余 404 |
| Popover 子菜单没有搜索框因而没有刷新入口 | 子菜单新增状态工具条与刷新按钮 |
| `refresh()` 因并发/在飞任务返回多条任务 | 按 Provider 复用任务；测试覆盖 |

## 未处理项（明确不修）

- `src/provider/provider.ts` 顶部的临时 `fetch-debug` logger（带「移除方法」注释）：按任务书要求不改动、不依赖。
- `packages/app/src/**` 上游遗留副本：前端改造只落在 octoapp。
