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
