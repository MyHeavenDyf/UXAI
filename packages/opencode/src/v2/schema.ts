/**
 * @deprecated in-tree v2 事件模型 —— 废弃路径（决策 D-006）。
 *
 * DSH Session Event Log 是唯一真相源；`src/v2/**` 与 `SessionMessageTable` 读路径
 * 在阶段 4 历史迁移完成后移除。过渡期只读，**禁止新增 v2 写入路径**。
 * 依据：`docs/goal/deepseek-harness-migration/DECISIONS.md` D-006。
 */

import { DateTime, Schema, SchemaGetter } from "effect"

export const DateTimeUtcFromMillis = Schema.Finite.pipe(
  Schema.decodeTo(Schema.DateTimeUtc, {
    decode: SchemaGetter.transform((value) => DateTime.makeUnsafe(value)),
    encode: SchemaGetter.transform((value) => DateTime.toEpochMillis(value)),
  }),
)

export * as V2Schema from "./schema"
