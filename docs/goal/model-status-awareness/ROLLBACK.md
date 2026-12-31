# 回滚说明（ROLLBACK）

本功能为**纯增量、内存态、可一键关闭**：不新增数据库表、不写持久化状态、不改动既有 Provider 行为。

## 1. 运行时关闭（首选，零风险）

| 方式 | 效果 |
|---|---|
| `OCTO_DISABLE_MODEL_STATUS=1`（环境变量） | 硬关：不创建状态管理器、请求采集 no-op、不启动探测、不发布事件、前端不渲染圆点/刷新入口 |
| 配置 `model_status.enabled: false` | 同上（按实例生效） |

关闭后行为与未引入本功能时一致（模型调用、会话、流式、工具调用完全不受影响）。

验证：

```bash
# 服务端
bunx --bun bun@1.3.13 test --timeout 60000 test/model-status/manager.test.ts -t "disabled"
```

## 2. 代码回滚

提交顺序（从新到旧）：

```
2a3ba444b test(model-status): LLM 入口端到端状态流转
e096fc381 feat(model-status): 模型选择器状态圆点、Tooltip 与刷新入口
64459d012 feat(model-status): Provider 健康探测 + 状态路由 + SDK
d3a3b7e5f feat(model-status): 请求生命周期采集 + 状态管理器与状态机
```

完全回滚：

```bash
git revert --no-edit 2a3ba444b e096fc381 64459d012 d3a3b7e5f
```

分层回滚：

- 只回滚前端：`git revert e096fc381`（后端接口保留，UI 不再展示）
- 只回滚探测：`git revert 64459d012`（会同时移除路由与 SDK 生成物，需一并重新生成 SDK）
- 只回滚采集与状态机：`git revert d3a3b7e5f`

注意：`packages/sdk/js/src/v2/gen/*` 是生成物，回滚后如与契约不一致，需重新执行 `./packages/sdk/js/script/build.ts`。

## 3. 数据影响

- 无数据库迁移、无持久化状态，客户端重启即回到 `unknown`。
- 不产生额外 Token 消耗（探测仅为 `GET /models`）。
- 回滚不需要数据清理。

## 4. 回滚后需确认

1. `bun typecheck`（packages/opencode、packages/app）通过。
2. `test/session/llm.test.ts`、`test/session/processor-effect.test.ts` 失败数与基线一致。
3. 模型选择器不再出现圆点与刷新入口。
