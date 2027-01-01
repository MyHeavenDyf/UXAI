import { describe, expect, test } from "bun:test"
import type { QuestionRequest } from "@opencode-ai/sdk/v2/client"
import { mergePendingQuestions } from "./pending-questions"

const request = (id: string, sessionID: string) => ({ id, sessionID, questions: [] }) as unknown as QuestionRequest

describe("mergePendingQuestions", () => {
  test("adds a pending question the store missed", () => {
    const merged = mergePendingQuestions({ ses_1: [] }, [request("q2", "ses_1")])
    expect(merged.ses_1?.map((item) => item.id)).toEqual(["q2"])
  })

  test("keeps the store's copy when both have the same id", () => {
    const known = request("q1", "ses_1")
    const merged = mergePendingQuestions({ ses_1: [known] }, [request("q1", "ses_1")])
    expect(merged.ses_1).toEqual([known])
  })

  test("leaves other sessions alone and skips incomplete entries", () => {
    const merged = mergePendingQuestions({ ses_1: [request("q1", "ses_1")] }, [request("q3", "ses_2"), undefined])
    expect(merged.ses_1?.map((item) => item.id)).toEqual(["q1"])
    expect(merged.ses_2?.map((item) => item.id)).toEqual(["q3"])
  })

  test("never brings back a question the user already answered", () => {
    const merged = mergePendingQuestions({ ses_1: [] }, [request("q1", "ses_1")], new Set(["q1"]))
    expect(merged.ses_1?.map((item) => item.id) ?? []).toEqual([])
  })

  test("keeps buckets sorted by id", () => {
    const merged = mergePendingQuestions({ ses_1: [request("q5", "ses_1")] }, [request("q2", "ses_1")])
    expect(merged.ses_1?.map((item) => item.id)).toEqual(["q2", "q5"])
  })
})
