# M11-B-4 C-4 S3 清理（WIP）

- 日期：2026-12-20（第二百三十二批）
- 状态：WIP — 仅删除已无调用方的 `pendingPlans`；其余 S3 清理与表迁移未做；不得宣称 S3 完成。
- 代码 HEAD：`62adaee40`
- 范围：`packages/opencode/src/runtime/task-plan.ts`、`dispatch.ts`、`task-registry.ts` 与旧表迁移

## 已完成

- 删除 `task-plan.ts` 的 `pendingPlans()`：
  - 全仓 `src` / `test` 无调用方（仅定义处引用），也与第九轮评审记录的「pendingPlans 无调用方」一致；
  - 不删测试、不降断言，未改变任何既有行为。
- 验证：
  - opencode typecheck **exit 0**
  - `task-plan.test.ts` **35 pass / 0 fail**

## 未完成

- `task-plan.ts` / `dispatch.ts` / `task-registry.ts` 的其余死代码审计与删除（仍需逐个确认无调用方）。
- 旧表/写入路径迁移：DSH 任务板默认 `write` 已切换（第二百三十三批；in-tree off；`off` 可回退），但 `task-plan`/`task-registry` 写路径与表迁移仍未完成（S2 仍 WIP）。
- 保留表（evidence / submit-receipt / overlay / read-model / session-map / session-meta）的迁移/清理记录未做。
- 更新 `M10-C-4_plan.md` 的最终清理清单与验收记录（当前仅登记本批启动）。

## 验收口径

- 任务书 M11-B-4：无死代码/无调用方残留；测试仍绿；表结构迁移有记录。
- 当前仅满足「删除一条已确认无调用方的 helper」；其余验收未满足，状态保持 WIP。

## 第二百三十四批：导出扫描

- 对 `src/runtime/*.ts` 的顶层导出做全仓调用方扫描：除已删除的 `pendingPlans` 外，未发现新的无调用方「自建编排」导出。
- `session-view.ts` 的宿主 bridge 包装（`startRuntimeJob`/`waitRuntimeJob`/`readRuntimeJob`/`completeRuntimeJob`/`killRuntimeJob`/`runtimeGoalAction`/`runtimeParentSessionForDSH`/`setRuntimeTeamTasksEnabled`）当前产品路径没有直接调用，但属于 S1/S2 宿主 API 面与契约测试面，**保留**，不按死代码删除。
- `toContentBlocks` 是旧同步转换 helper，现有提示路径使用 `toContentBlocksWithAttachments`；本轮不删除（不是编排代码，且可能是公共 API），留待后续评估。
- 结论：S3 仍未完成；剩余为旧表/写入路径迁移、`M10-C-4_plan.md` 最终清理记录，以及上面保留项是否转为内部实现的评估。
