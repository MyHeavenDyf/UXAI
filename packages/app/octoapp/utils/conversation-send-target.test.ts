import { expect, test } from "bun:test"
import { resolveConversationSendTarget } from "./conversation-send-target"

const projects = new Map([
  ["/tmp/a", { id: "p-a" }],
  ["/tmp/b", { id: "p-b" }],
  ["/tmp/c", { id: "p-c" }],
])

const base = {
  currentDirectory: "/tmp/c",
  projectByPath: (path: string) => projects.get(path),
  probeProject: async () => ({ available: true }),
}

test("T37: the last project switch is the one used for the new session", async () => {
  // The sidebar records A, B then C. Only the final target is still current.
  const target = { directory: "/tmp/c", projectId: "p-c", groupId: "g-c", explicit: true }
  const result = await resolveConversationSendTarget({ ...base, target })
  expect(result).toEqual({
    ok: true,
    target: { directory: "/tmp/c", projectId: "p-c", groupId: "g-c", draftId: undefined },
  })
})

test("T28: a valid explicit group target keeps B and its group", async () => {
  const result = await resolveConversationSendTarget({
    ...base,
    currentDirectory: "/tmp/b",
    target: { directory: "/tmp/b", projectId: "p-b", groupId: "g-b", explicit: true },
  })
  expect(result).toEqual({
    ok: true,
    target: { directory: "/tmp/b", projectId: "p-b", groupId: "g-b", draftId: undefined },
  })
})

test("T28/T37: a target from another project cannot send into the current directory", async () => {
  const result = await resolveConversationSendTarget({
    ...base,
    currentDirectory: "/tmp/b",
    target: { directory: "/tmp/c", projectId: "p-c", explicit: true },
  })
  expect(result).toEqual({ ok: false, reason: "目标项目尚未切换完成，请稍后重试" })
})

test("T28: project ownership mismatch blocks the send", async () => {
  const result = await resolveConversationSendTarget({
    ...base,
    currentDirectory: "/tmp/a",
    target: { directory: "/tmp/a", projectId: "p-b", explicit: true },
  })
  expect(result).toEqual({ ok: false, reason: "目标项目归属校验失败，请重新选择项目" })
})

test("T28/T30: an unavailable directory blocks the send instead of falling back", async () => {
  const result = await resolveConversationSendTarget({
    ...base,
    currentDirectory: "/tmp/a",
    target: { directory: "/tmp/a", projectId: "p-a", explicit: true },
    probeProject: async () => ({ available: false, reason: "path unavailable" }),
  })
  expect(result).toEqual({ ok: false, reason: "path unavailable" })
})

test("V1 fallback without an explicit project still uses the ready directory", async () => {
  const result = await resolveConversationSendTarget({
    ...base,
    currentDirectory: "/tmp/a",
    target: { directory: "/tmp/a", explicit: false },
  })
  expect(result.ok).toBe(true)
  if (result.ok) expect(result.target.directory).toBe("/tmp/a")
})

test("an explicit target is blocked when the project index is ready but the project is missing", async () => {
  const result = await resolveConversationSendTarget({
    ...base,
    hasProjectIndex: true,
    currentDirectory: "/tmp/missing",
    target: { directory: "/tmp/missing", explicit: true },
  })
  expect(result).toEqual({ ok: false, reason: "目标项目归属校验失败，请重新选择项目" })
})
