import { expect, test } from "bun:test"
import { createApprovalDraft } from "./permission-approval-draft"

test("the menu follows the target worktree and scopes explicit choices to it", () => {
  let target = "main"
  const draft = createApprovalDraft(() => "/repo", (directory) => directory === "/other", () => target)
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
