/**
 * @deprecated in-tree v2 事件模型 —— 废弃路径（决策 D-006）。
 *
 * DSH Session Event Log 是唯一真相源；`src/v2/**` 与 `SessionMessageTable` 读路径
 * 在阶段 4 历史迁移完成后移除。过渡期只读，**禁止新增 v2 写入路径**。
 * 依据：`docs/goal/deepseek-harness-migration/DECISIONS.md` D-006。
 */

export * as ToolOutput from "./tool-output"
import { Schema } from "effect"

export class TextContent extends Schema.Class<TextContent>("Tool.TextContent")({
  type: Schema.Literal("text"),
  text: Schema.String,
}) {}

export class FileContent extends Schema.Class<FileContent>("Tool.FileContent")({
  type: Schema.Literal("file"),
  uri: Schema.String,
  mime: Schema.String,
  name: Schema.String.pipe(Schema.optional),
}) {}

export const Content = Schema.Union([TextContent, FileContent]).pipe(Schema.toTaggedUnion("type"))

export const Structured = Schema.Record(Schema.String, Schema.Any)
