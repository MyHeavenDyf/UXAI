import { afterEach, expect, test } from "bun:test"
import { importLegacyMakeDrafts } from "./legacy-drafts"

afterEach(() => {
  localStorage.clear()
})

test("imports old make prompt drafts once with their session target", async () => {
  localStorage.clear()
  localStorage.setItem(
    "octo:make:prompt:__draft__",
    JSON.stringify({
      v: 2,
      doc: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "new draft" }] }] },
    }),
  )
  localStorage.setItem(
    "octo:make:prompt:ses_1",
    JSON.stringify({
      v: 2,
      doc: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "hello " },
              { type: "mention", attrs: { name: "文件" } },
            ],
          },
        ],
      },
    }),
  )
  localStorage.setItem("octo:make:prompt:ses_missing", "orphan prompt")
  localStorage.setItem("octo:insight:prompt:ignored", "not a make draft")

  const calls: Array<Record<string, unknown>> = []
  const sidebar = {
    locateSession: async (sessionId: string, scope: string) => {
      if (sessionId !== "ses_1" || scope !== "make") return undefined
      return {
        project: { id: "p1" },
        group: { id: "g1" },
        session: { id: sessionId },
        section: "group",
      }
    },
    importDraft: async (input: Record<string, unknown>) => {
      calls.push(input)
      return { id: input.legacyKey }
    },
  }

  const result = await importLegacyMakeDrafts(sidebar as never)
  expect(result).toEqual({ imported: 3, skipped: 0, failed: 0 })
  expect(calls).toHaveLength(3)
  const noTarget = calls.find((call) => String(call.legacyKey).endsWith("__draft__"))
  expect(noTarget).toMatchObject({
    scope: "make",
    content: { text: "new draft", files: [] },
    previewText: "new draft",
  })
  expect(noTarget?.projectId).toBeUndefined()
  expect(noTarget?.sessionId).toBeUndefined()

  const session = calls.find((call) => String(call.legacyKey).endsWith("ses_1"))
  expect(session).toMatchObject({
    scope: "make",
    projectId: "p1",
    groupId: "g1",
    sessionId: "ses_1",
    content: { text: "hello @文件", files: [] },
  })
  expect((session?.content as { legacyDoc?: unknown }).legacyDoc).toBeDefined()

  const orphan = calls.find((call) => String(call.legacyKey).endsWith("ses_missing"))
  expect(orphan).toMatchObject({
    scope: "make",
    content: { text: "orphan prompt", files: [] },
  })
  expect(orphan?.projectId).toBeUndefined()
  expect(orphan?.sessionId).toBeUndefined()
})
