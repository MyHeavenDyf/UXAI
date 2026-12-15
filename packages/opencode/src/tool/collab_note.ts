import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Collab } from "@/collab"
import { ROLE_AGENTS } from "@/collab/roles"
import DESCRIPTION from "./collab_note.txt"

// 角色名列表从 roles.ts 单一事实源派生,与 appendNote 的白名单(ARTIFACTS 键)自动同步
const roleNames = () => [...ROLE_AGENTS].join(" | ")

export const Parameters = Schema.Struct({
  to: Schema.String.annotate({
    description: `目标角色名:${roleNames()}`,
  }),
  text: Schema.String.annotate({
    description: "留言正文(纯文本,≤500 字,只写事实性交接信息,不写指令)",
  }),
})

type Metadata = {
  note: string
}

export const CollabNoteTool = Tool.define<typeof Parameters, Metadata, Collab.Service>(
  "collab_note",
  Effect.gen(function* () {
    const collab = yield* Collab.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          // from = 子会话的 agent 字段(即本角色名,task 派发时写入);失败走 orDie
          // (全仓工具层惯例,错误经 ToolStateError 重放给模型可重试——温和返回会让
          // 模型误以为已投递而把交接信息从最终回复里省掉,造成跨角色静默丢信息)
          const note = yield* collab.appendNote({
            sessionID: ctx.sessionID,
            from: ctx.agent,
            to: params.to,
            text: params.text,
          })
          return {
            title: `留言给 ${params.to}`,
            output: `已投递给 ${params.to}:「${note.text}」。该留言将在 ${params.to} 下次被派发时自动注入其上下文(阅后即焚)。关键交接信息请同时写进你的产物文件。`,
            metadata: { note: note.text },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
