import { expect, test } from "bun:test"
import { createApprovalDraft } from "./permission-approval-draft"

test("a manual draft survives late directory hydration without persisting the placeholder", () => {
  let preference: boolean | "pending" = "pending"
  const draft = createApprovalDraft(
    () => "/repo",
    () => preference,
    () => "create",
  )
  expect(draft.accepting).toBe("pending")
  expect(draft.value).toBeUndefined()
  draft.set(false)
  preference = true
  expect(draft.accepting).toBe(false)
  expect(draft.value).toBe(false)
  draft.set(undefined)
  expect(draft.accepting).toBe(true)
})

test("the menu follows the target worktree and scopes explicit choices to it", () => {
  let target = "main"
  const draft = createApprovalDraft(
    () => "/repo",
    (directory) => directory === "/other",
    () => target,
  )
  expect(draft.accepting).toBe(false)
  target = "/other"
  expect(draft.accepting).toBe(true)
  expect(draft.value).toBeUndefined()
  draft.set(false)
  expect(draft.value).toBe(false)
  expect(draft.accepting).toBe(false)
  target = "main"
  expect(draft.value).toBeUndefined()
  target = "create"
  expect(draft.value).toBe(false)
  draft.set(true)
  expect(draft.value).toBe(true)
  target = "main"
  expect(draft.accepting).toBe(false)
  target = "create"
  draft.set(undefined)
  expect(draft.accepting).toBe(false)
})
