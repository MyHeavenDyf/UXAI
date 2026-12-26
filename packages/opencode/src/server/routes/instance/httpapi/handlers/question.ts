import { Question } from "@/question"
import { pendingAsks as pendingQuestionAsks } from "@/question/pending-registry"
import { QuestionID } from "@/question/schema"
import { InstanceState } from "@/effect/instance-state"
import { Questions as RuntimeQuestions } from "@/runtime/question"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"

export const questionHandlers = HttpApiBuilder.group(InstanceHttpApi, "question", (handlers) =>
  Effect.gen(function* () {
    const svc = yield* Question.Service

    const list = Effect.fn("QuestionHttpApi.list")(function* () {
      const directory = (yield* InstanceState.context).directory
      const local = yield* svc.list()
      const seen = new Set(local.map((item) => item.id))
      // DSH runtime asks live in AppRuntime's Question service; merge them so a
      // reconnect still sees the ask even though this route owns another layer.
      return [...local, ...pendingQuestionAsks(directory).filter((item) => !seen.has(item.id))]
    })

    const reply = Effect.fn("QuestionHttpApi.reply")(function* (ctx: {
      params: { requestID: QuestionID }
      payload: Question.Reply
    }) {
      // Runtime asks resolve through AppRuntime; local questions fall through
      // to this layer's pending table.
      const handled = yield* Effect.promise(() =>
        RuntimeQuestions.reply(ctx.params.requestID, ctx.payload.answers),
      )
      if (!handled) {
        yield* svc.reply({
          requestID: ctx.params.requestID,
          answers: ctx.payload.answers,
        })
      }
      return true
    })

    const reject = Effect.fn("QuestionHttpApi.reject")(function* (ctx: { params: { requestID: QuestionID } }) {
      const handled = yield* Effect.promise(() => RuntimeQuestions.reject(ctx.params.requestID))
      if (!handled) yield* svc.reject(ctx.params.requestID)
      return true
    })

    return handlers.handle("list", list).handle("reply", reply).handle("reject", reject)
  }),
)
