import { Schema } from "effect"
import { zod } from "@/util/effect-zod"
import { withStatics } from "@/util/schema"

// 作用范围:project(当前实例目录派生)| personal(全局个人记忆,跨项目)
export const Scope = Schema.Literals(["project", "personal"])

// 设置界面/SDK 展示的记忆条目(type 保持 String:手编文件可能出现未知类型,
// 收紧为 Literal 会让整个列表响应校验失败)。元数据字段均可选:存量记忆文件可能缺失
export const Item = Schema.Struct({
  topic: Schema.String,
  type: Schema.String,
  content: Schema.String,
  summary: Schema.String,
  time_updated: Schema.Number,
  scope: Schema.optional(Scope),
  // 记忆名称(缺省时界面用 summary 展示)
  title: Schema.optional(Schema.String),
  // 记录途径:user(手动新增)| ai(对话自动提取,存量文件缺省)
  origin: Schema.optional(Schema.Literals(["user", "ai"])),
  // 用户保护:手动新增或被用户编辑过,提取批次不得再更新/删除
  locked: Schema.optional(Schema.Boolean),
  // 来源说明(自由文本,仅手动录入)
  source: Schema.optional(Schema.String),
  // 关联对话:来源会话 ID 与标题快照(会话删除后界面仍可显示)
  source_session_id: Schema.optional(Schema.String),
  source_session_title: Schema.optional(Schema.String),
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Item = Schema.Schema.Type<typeof Item>

// 表格分页结果:一页记忆(按更新时间倒序)与搜索过滤后的总数
export const Page = Schema.Struct({
  items: Schema.Array(Item),
  total: Schema.Number,
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Page = Schema.Schema.Type<typeof Page>

// 手动新增/编辑记忆的入参:session_id 为关联对话(空串表示不关联或解除关联),
// scope 为目标作用范围(编辑时与当前不同则在作用域之间搬迁)
export const Input = Schema.Struct({
  title: Schema.String,
  content: Schema.String,
  type: Schema.String,
  source: Schema.optional(Schema.String),
  session_id: Schema.optional(Schema.String),
  scope: Schema.optional(Scope),
}).pipe(withStatics((s) => ({ zod: zod(s) })))

export type Input = Schema.Schema.Type<typeof Input>

export * as MemoryItem from "./item"
