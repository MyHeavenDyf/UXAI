import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { AppRuntime } from "../../src/effect/app-runtime"
import { WithInstance } from "../../src/project/with-instance"
import { Question } from "../../src/question"
import type { QuestionID } from "../../src/question/schema"
import { Approvals } from "../../src/runtime/approval"
import { Questions } from "../../src/runtime/question"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { disposeAllInstances } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"

let directory: string

beforeEach(async () => {
  await resetDatabase()
  directory = await mkdtemp(path.join(os.tmpdir(), "octo-question-"))
  RuntimeSessionMap.upsert({
    dshSessionID: "dsh-question",
    octoSessionID: "ses_question",
    directory,
    migrated: false,
  })
})

afterEach(async () => {
  Questions.cancelSession("dsh-question")
  await disposeAllInstances()
  await resetDatabase()
})

const listPending = () =>
  WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const question = yield* Question.Service
          return yield* question.list()
        }),
      ),
  })

const reply = (requestID: QuestionID, answers: string[][]) =>
  WithInstance.provide({
    directory,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const question = yield* Question.Service
          yield* question.reply({ requestID, answers })
        }),
      ),
  })

async function waitForPending(count: number) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const items = await listPending()
    if (items.length >= count) return items
    await Bun.sleep(20)
  }
  return listPending()
}

describe("DSH user questions (P1-08)", () => {
  test("a runtime question is shown by the product question dock", async () => {
    const pending = Questions.request({
      sessionId: "dsh-question",
      questions: [
        {
          id: "target",
          question: "Which environment?",
          header: "Environment",
          options: [{ label: "staging" }, { label: "prod", description: "Production" }],
        },
      ],
    })

    const items = await waitForPending(1)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ sessionID: "ses_question" })
    // DSH options without a description fall back to the label (the product
    // schema requires one).
    expect(items[0]!.questions[0]!.options[0]).toMatchObject({ label: "staging", description: "staging" })

    await reply(items[0]!.id, [["staging"]])
    await expect(pending).resolves.toEqual({ answers: [{ id: "target", selected: ["staging"] }] })
  }, 60_000)

  test("the runtime bridge answers its own pending question", async () => {
    const pending = Questions.request({
      sessionId: "dsh-question",
      questions: [
        {
          id: "target",
          question: "Which environment?",
          options: [{ label: "staging" }],
        },
      ],
    })
    const items = await waitForPending(1)

    await expect(Questions.reply(items[0].id, [["staging"]])).resolves.toBe(true)
    await expect(pending).resolves.toEqual({ answers: [{ id: "target", selected: ["staging"] }] })
    await expect(Questions.reply(items[0].id, [["staging"]])).resolves.toBe(false)
  }, 60_000)

  test("the runtime bridge rejects its pending question", async () => {
    const pending = Questions.request({
      sessionId: "dsh-question",
      questions: [{ id: "q1", question: "Continue?" }],
    })
    const items = await waitForPending(1)

    await expect(Questions.reject(items[0].id)).resolves.toBe(true)
    await expect(pending).resolves.toEqual({ cancelled: true })
  }, 60_000)

  test("carries the plan detail and maps custom feedback to DSH custom", async () => {
    const pending = Questions.request({
      sessionId: "dsh-question",
      questions: [
        {
          id: "plan-review",
          question: "Approve this plan and leave plan mode?",
          header: "Plan review",
          detail: "# Plan\n\n- step one\n- step two",
          options: [{ label: "Approve plan" }, { label: "Keep planning" }],
        },
      ],
    })
    const items = await waitForPending(1)
    expect(items[0]!.questions[0]).toMatchObject({
      header: "Plan review",
      detail: "# Plan\n\n- step one\n- step two",
    })

    await reply(items[0]!.id, [["Keep planning", "Add a rollback step"]])
    await expect(pending).resolves.toEqual({
      answers: [{ id: "plan-review", selected: ["Keep planning"], custom: "Add a rollback step" }],
    })
  }, 60_000)

  test("maps a typed custom answer to DSH custom without a selected option", async () => {
    const pending = Questions.request({
      sessionId: "dsh-question",
      questions: [
        {
          id: "plan-review",
          question: "Approve this plan and leave plan mode?",
          options: [{ label: "Approve plan" }, { label: "Keep planning" }],
        },
      ],
    })
    const items = await waitForPending(1)

    await reply(items[0]!.id, [["Add a rollback step"]])
    await expect(pending).resolves.toEqual({
      answers: [{ id: "plan-review", selected: [], custom: "Add a rollback step" }],
    })
  }, 60_000)

  test("an unanswered question of a cancelled session is dismissed", async () => {
    const pending = Questions.request({
      sessionId: "dsh-question",
      questions: [{ id: "q1", question: "Continue?" }],
    })
    await waitForPending(1)
    Questions.cancelSession("dsh-question")
    await expect(pending).resolves.toEqual({ cancelled: true })
  }, 60_000)

  test("a question for an unmapped session is cancelled without asking", async () => {
    await expect(
      Questions.request({ sessionId: "dsh-unknown", questions: [{ id: "q1", question: "Continue?" }] }),
    ).resolves.toEqual({ cancelled: true })
    expect(await listPending()).toHaveLength(0)
  }, 60_000)

  test("an unattended session never waits for a human unless its rules allow questions", async () => {
    // A scheduled run has no user to answer; its frozen policy decides.
    Approvals.registerPolicy("dsh-question", [{ permission: "question", pattern: "*", action: "deny" }])
    await expect(
      Questions.request({ sessionId: "dsh-question", questions: [{ id: "q1", question: "Continue?" }] }),
    ).resolves.toEqual({ cancelled: true })
    expect(await listPending()).toHaveLength(0)

    Approvals.registerPolicy("dsh-question", [{ permission: "question", pattern: "*", action: "allow" }])
    const allowed = Questions.request({ sessionId: "dsh-question", questions: [{ id: "q1", question: "Continue?" }] })
    const items = await waitForPending(1)
    await reply(items[0]!.id, [["Answer"]])
    await expect(allowed).resolves.toMatchObject({ answers: [{ id: "q1" }] })
    Approvals.clearPolicy("dsh-question")
  }, 60_000)
})
