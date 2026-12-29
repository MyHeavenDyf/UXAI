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
  /**
   * M16-T1: presentation intent passthrough. DSH tags structured questions
   * (plan-review carries the plan in `detail`, the deciding call in `callId`);
   * a capable UI renders them as review decisions instead of generic asks.
   */
  intent?: { kind?: string; approve?: string; callId?: string }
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
 * Run one operation on the product Question service through AppRuntime.
 *
 * The runtime bridge asks through AppRuntime while the HTTP reply routes use
 * their own Effect layer; under the effect-httpapi backend those layers build
 * separate Question services. Resolving through AppRuntime keeps the pending
 * ask answerable no matter which layer mounts the route.
 */
const withQuestion = <A>(directory: string, run: (question: Question.Interface) => Effect.Effect<A>) =>
  WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const question = yield* Question.Service
          return yield* run(question)
        }),
      ),
  })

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
        ...(text(item.detail) === undefined ? {} : { detail: text(item.detail) }),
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
        ...(typeof item.intent?.kind === "string"
          ? {
              intent: {
                kind: item.intent.kind,
                ...(text(item.intent.approve) === undefined ? {} : { approve: text(item.intent.approve) }),
                ...(text(item.intent.callId) === undefined ? {} : { callId: text(item.intent.callId) }),
              },
            }
          : {}),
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
        answers: questions.map((entry, index) => {
          const chosen = answers[index] ?? []
          const labels = new Set(entry.prompt.options.map((option) => option.label))
          const selected = chosen.filter((value) => labels.has(value))
          const custom = chosen
            .filter((value) => !labels.has(value))
            .join("\n")
            .trim()
          return {
            id: entry.id,
            selected,
            ...(custom.length > 0 ? { custom } : {}),
          }
        }),
      }
    } catch (error) {
      if (inflight.get(id)?.cancelled === true) return { cancelled: true }
      log.warn("question rejected", { sessionId: params.sessionId, error: String(error) })
      return { cancelled: true }
    } finally {
      inflight.delete(id)
    }
  },

  /**
   * Answer a pending runtime question through the AppRuntime service.
   * Returns false when this request is not a runtime question, so the HTTP
   * route can fall through to its own layer's pending table.
   */
  async reply(requestID: QuestionID, answers: ReadonlyArray<Question.Answer>) {
    const entry = inflight.get(requestID)
    if (!entry) return false
    await withQuestion(entry.directory, (question) => question.reply({ requestID, answers }))
    return true
  },

  /** Reject a pending runtime question through the AppRuntime service. */
  async reject(requestID: QuestionID) {
    const entry = inflight.get(requestID)
    if (!entry) return false
    await withQuestion(entry.directory, (question) => question.reject(requestID))
    return true
  },

  /** Reject every pending question of a session (turn cancelled / runtime gone). */
  cancelSession(dshSessionID: string) {
    for (const [id, entry] of inflight) {
      if (entry.dshSessionID !== dshSessionID) continue
      entry.cancelled = true
      void withQuestion(entry.directory, (question) => question.reject(id)).catch(() => {})
    }
  },

  pending(dshSessionID?: string) {
    return [...inflight.entries()]
      .filter(([, entry]) => dshSessionID === undefined || entry.dshSessionID === dshSessionID)
      .map(([id, entry]) => ({ id: String(id), dshSessionID: entry.dshSessionID }))
  },
}

export * as RuntimeQuestion from "./question"
