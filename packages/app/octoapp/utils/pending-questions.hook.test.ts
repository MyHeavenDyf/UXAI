import { expect, test } from "bun:test"
import { createEffect, createMemo, createRoot, createSignal, on } from "solid-js"
import type { QuestionRequest, Session } from "@opencode-ai/sdk/v2/client"
import { sessionQuestionRequest } from "@/pages/session/composer/session-request-tree"
import { useReconciledQuestions } from "./pending-questions"

const request = (id: string, sessionID: string) =>
  ({ id, sessionID, questions: [{ question: "q", header: "", options: [], intent: { kind: "plan-review" } }] }) as unknown as QuestionRequest

test("a memo over the hook re-runs and an effect sees the reconciled question", async () => {
  await new Promise<void>((resolve, reject) => {
    createRoot((dispose) => {
      const [active] = createSignal(true)
      const [answered] = createSignal<ReadonlySet<string>>(new Set())
      const sessions = [{ id: "ses_1", parentID: undefined }] as unknown as Session[]
      const store = useReconciledQuestions({
        store: () => ({}),
        sessionID: () => "ses_1",
        active,
        answered,
        list: async () => [request("q1", "ses_1")],
      })
      let runs = 0
      const questionRequest = createMemo(() => {
        runs++
        return sessionQuestionRequest(sessions, store(), "ses_1")
      })
      const seen: (string | undefined)[] = []
      createEffect(on(questionRequest, (value) => seen.push(value?.id)))
      setTimeout(() => {
        try {
          expect(store().ses_1?.map((item) => item.id)).toEqual(["q1"])
          expect(questionRequest()?.id).toBe("q1")
          expect(seen.at(-1)).toBe("q1")
          expect(runs).toBeGreaterThanOrEqual(2)
          dispose()
          resolve()
        } catch (error) {
          dispose()
          reject(error)
        }
      }, 40)
    })
  })
})
