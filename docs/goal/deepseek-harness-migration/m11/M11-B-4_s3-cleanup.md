# M11-B-4 C-4 S3 清理（DONE，按 D-C4-7 口径）

- 日期：2026-12-20（第二百三十二批）；2026-12-21（第二百六十批）
- 状态：DONE（按 D-C4-7 口径，第二百六十批）——无其他死编排；保留表按 overlay/read-model 记录，无需表迁移；字面 no-step-row/物理 overlay 表拆分后置。
- 代码 HEAD：`62adaee40`（S3 删除）/ `dd6fcc542`（当前）
- 范围：`packages/opencode/src/runtime/task-plan.ts`、`dispatch.ts`、`task-registry.ts` 与旧表迁移

## 已完成

- 删除 `task-plan.ts` 的 `pendingPlans()`：
  - 全仓 `src` / `test` 无调用方（仅定义处引用），也与第九轮评审记录的「pendingPlans 无调用方」一致；
  - 不删测试、不降断言，未改变任何既有行为。
- 验证：
  - opencode typecheck **exit 0**
  - `task-plan.test.ts` **35 pass / 0 fail**

## D-C4-7 口径收口（第二百六十批）

- 第二百三十四批导出扫描：除已删除的 `pendingPlans` 外，未发现新的无调用方「自建编排」导出；`session-view.ts` 的宿主 bridge 包装属于 S1/S2 宿主 API 面与契约测试面，保留；`toContentBlocks` 是旧同步 helper，不是编排代码，保留。
- 按 D-C4-7，`task-plan`/`task-registry` 保留为产品 overlay/cache，由 board adapter 在 `withBoardWrite` 下写入；DSH 任务板是状态唯一权威；无需表结构迁移。
- 保留表 `evidence` / `submit-receipt` / `overlay` / `read-model` / `session-map` / `session-meta` 的记录保持；`task-plan`/`task-registry` 的 overlay 用途在 D-C4-7 中明确。
- 结论：S3 按 D-C4-7 收口；无死代码/无调用方残留（保留项为 API/契约面），测试仍绿，表结构迁移记录为「无需迁移」。

## 验收口径

- 任务书 M11-B-4：无死代码/无调用方残留；测试仍绿；表结构迁移有记录。
- 按 D-C4-7：无死编排残留（仅删除 `pendingPlans`）；保留表为 overlay/read-model，无需迁移；测试仍绿。状态：DONE（按 D-C4-7 口径）。

## 第二百三十四批：导出扫描

- 对 `src/runtime/*.ts` 的顶层导出做全仓调用方扫描：除已删除的 `pendingPlans` 外，未发现新的无调用方「自建编排」导出。
- `session-view.ts` 的宿主 bridge 包装（`startRuntimeJob`/`waitRuntimeJob`/`readRuntimeJob`/`completeRuntimeJob`/`killRuntimeJob`/`runtimeGoalAction`/`runtimeParentSessionForDSH`/`setRuntimeTeamTasksEnabled`）当前产品路径没有直接调用，但属于 S1/S2 宿主 API 面与契约测试面，**保留**，不按死代码删除。
- `toContentBlocks` 是旧同步转换 helper，现有提示路径使用 `toContentBlocksWithAttachments`；本轮不删除（不是编排代码，且可能是公共 API），留待后续评估。
- 结论：S3 仍未完成；剩余为旧表/写入路径迁移、`M10-C-4_plan.md` 最终清理记录，以及上面保留项是否转为内部实现的评估。
