/**
 * @deprecated in-tree v2 事件模型 —— 废弃路径（决策 D-006）。
 *
 * DSH Session Event Log 是唯一真相源；`src/v2/**` 与 `SessionMessageTable` 读路径
 * 在阶段 4 历史迁移完成后移除。过渡期只读，**禁止新增 v2 写入路径**。
 * 依据：`docs/goal/deepseek-harness-migration/DECISIONS.md` D-006。
 */

import { Identifier } from "@/id/id"
import { SyncEvent } from "@/sync"
import { withStatics } from "@/util/schema"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Schema from "effect/Schema"

export const ID = Schema.String.pipe(
  Schema.brand("Event.ID"),
  withStatics((s) => ({
    create: () => s.make(Identifier.create("evt", "ascending")),
  })),
)
export type ID = Schema.Schema.Type<typeof ID>

export function define<const Type extends string, Fields extends Schema.Struct.Fields>(input: {
  type: Type
  schema: Fields
  aggregate: string
  version?: number
}) {
  const Payload = Schema.Struct({
    id: ID,
    metadata: Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.optional),
    type: Schema.Literal(input.type),
    data: Schema.Struct(input.schema),
  }).annotate({
    identifier: input.type,
  })

  const Sync = SyncEvent.define({
    type: input.type,
    version: input.version ?? 1,
    aggregate: input.aggregate,
    schema: Payload.fields.data,
  })

  return Object.assign(Payload, {
    Sync,
    version: input.version,
    aggregate: input.aggregate,
  })
}

export function run<Def extends SyncEvent.Definition>(
  def: Def,
  data: SyncEvent.Event<Def>["data"],
  options?: { publish?: boolean },
) {
  if (!Flag.OPENCODE_EXPERIMENTAL_EVENT_SYSTEM) return
  SyncEvent.run(def, data, options)
}

export * as EventV2 from "./event"
