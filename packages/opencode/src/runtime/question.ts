import { Effect } from "effect"
import { AppRuntime } from "@/effect/app-runtime"
import { WithInstance } from "@/project/with-instance"
import { Question } from "@/question"
import { QuestionID } from "@/question/schema"
import { SessionID } from "@/session/schema"
import * as Log from "@opencode-ai/core/util/log"
import { Approvals } from "./approval"
import { evaluate } from "@/permission/evaluate"
import { RuntimeSessionMap } from "./session-map"

const log = Log.create({ service: "runtime-question" })

/** One DSH `ask_user_question` item. */
export type DshQuestionItem = {
  id?: string
  question?: string
  detail?: string
  header?: string
  options?: Array<{ label?: string; description?: string }>
  multiSelect?: boolean
}

export type QuestionAnswer = { id: string; selected: string[]; custom?: string }

type Inflight = {
  dshSessionID: string
  directory: string
  cancelled?: boolean
}

const inflight = new Map<QuestionID, Inflight>()

const text = (value: unknown) => (typeof value === "string" ? value : undefined)

/**
 * DSH user questions (fifth review P1-08).
 *
 * A runtime question is published through the product's own `Question` service,
 * so the existing question dock renders and answers it. Answers come back as
 * labels per question; they are mapped to DSH's `{id, selected}` items.
 */
export const Questions = {
  async request(params: {
    sessionId: string
    questions: DshQuestionItem[]
  }): Promise<{ answers: QuestionAnswer[] } | { cancelled: true }> {
    const mapping = RuntimeSessionMap.get(params.sessionId)
    if (!mapping) {
      log.warn("question for unmapped session", { sessionId: params.sessionId })
      return { cancelled: true }
    }

    // A scheduled (unattended) run must not block on a human: its frozen rules
    // decide, and anything short of an explicit allow cancels the question
    // (ninth review P1-29).
    const policy = Approvals.policyFor(params.sessionId)
    if (policy !== undefined && evaluate("question", "*", policy).action !== "allow") {
      log.info("question refused by the unattended policy", { sessionId: params.sessionId })
      return { cancelled: true }
    }

    const id = QuestionID.ascending()
    const questions = params.questions.map((item, index) => ({
      id: text(item.id) ?? `q${index + 1}`,
      prompt: {
        question: text(item.question) ?? "Question from the assistant",
        header: (text(item.header) ?? text(item.question) ?? "Question").slice(0, 30),
        // The product option schema requires a description; DSH options may omit
        // it, so fall back to the label instead of failing the schema decode
        // (a decode failure used to make the question silently vanish).
        options: (item.options ?? []).flatMap((option) => {
          const label = text(option.label)
          if (label === undefined) return []
          return [{ label, description: text(option.description) ?? label }]
        }),
        // The product schema requires `options`; an open-ended question gets one
        // free-text option so the dock can still render it.
        ...((item.options ?? []).length === 0
          ? { options: [{ label: "Answer", description: "Type your answer" }] }
          : {}),
        ...(item.multiSelect === true ? { multiple: true } : {}),
        custom: true,
      },
    }))

    inflight.set(id, { dshSessionID: params.sessionId, directory: mapping.directory })

    try {
      const answers = await WithInstance.provide({
        directory: mapping.directory,
        fn: () =>
          AppRuntime.runPromise(
            Effect.gen(function* () {
              const question = yield* Question.Service
              // A cancel that arrived while this request was still being set up
              // must not leave a question in the dock nobody will answer.
              if (inflight.get(id)?.cancelled === true) return yield* Effect.fail(new Error("question cancelled before it was shown"))
              return yield* question.ask({
                id,
                sessionID: SessionID.make(mapping.octoSessionID),
                questions: questions.map((entry) => entry.prompt) as never,
              })
            }),
          ),
      })
      return {
        answers: questions.map((entry, index) => ({
          id: entry.id,
          selected: [...(answers[index] ?? [])],
        })),
      }
    } catch (error) {
      if (inflight.get(id)?.cancelled === true) return { cancelled: true }
      log.warn("question rejected", { sessionId: params.sessionId, error: String(error) })
      return { cancelled: true }
    } finally {
      inflight.delete(id)
    }
  },

  /** Reject every pending question of a session (turn cancelled / runtime gone). */
  cancelSession(dshSessionID: string) {
    for (const [id, entry] of inflight) {
      if (entry.dshSessionID !== dshSessionID) continue
      entry.cancelled = true
      void WithInstance.provide({
        directory: entry.directory,
        fn: () =>
          AppRuntime.runPromise(
            Effect.gen(function* () {
              const question = yield* Question.Service
              yield* question.reject(id)
            }),
          ),
      }).catch(() => {})
    }
  },

  pending(dshSessionID?: string) {
    return [...inflight.entries()]
      .filter(([, entry]) => dshSessionID === undefined || entry.dshSessionID === dshSessionID)
      .map(([id, entry]) => ({ id: String(id), dshSessionID: entry.dshSessionID }))
  },
}

export * as RuntimeQuestion from "./question"
