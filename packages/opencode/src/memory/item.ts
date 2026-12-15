import { Schema } from "effect"
import { zod } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"

// 设置界面/SDK 展示的记忆条目(type 保持 String:手编文件可能出现未知类型,
// 收紧为 Literal 会让整个列表响应校验失败)
export const Item = Schema.Struct({
  topic: Schema.String,
  type: Schema.String,
  content: Schema.String,
  summary: Schema.String,
  time_updated: Schema.Number,
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Item = Schema.Schema.Type<typeof Item>

export * as MemoryItem from "./item"
