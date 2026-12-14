import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { RuntimeSessionMap } from "../../src/runtime/session-map"
import { isRuntimeSession, runtimeAgentForDSH, runtimeDirectoryForDSH, submitKeyFrom, submitRuntimePromptAsync } from "../../src/runtime/session-view"
import { resetDatabase } from "../fixture/db"

const previous = process.env.OPENCODE_RUNTIME

describe("runtime session routing", () => {
  beforeEach(async () => {
    await resetDatabase()
  })

  afterEach(async () => {
    await resetDatabase()
    if (previous === undefined) delete process.env.OPENCODE_RUNTIME
    else process.env.OPENCODE_RUNTIME = previous
  })

  test("bridges resolve a session's own directory (P0-02)", () => {
    RuntimeSessionMap.upsert({ dshSessionID: "session-dir", octoSessionID: "ses_dir", directory: "/tmp/workspace-a", migrated: false })
    expect(runtimeDirectoryForDSH("session-dir")).toBe("/tmp/workspace-a")
    expect(runtimeDirectoryForDSH("session-unknown")).toBeUndefined()
  })

  test("a prompt submit has a stable idempotency key (P0-05)", () => {
    expect(submitKeyFrom("req-123")).toBe("req-123")
    expect(submitKeyFrom("  req-456  ")).toBe("req-456")
    // A retried request without the header still carries the same message id.
    expect(submitKeyFrom(undefined, "msg_1")).toBe("message:msg_1")
    expect(submitKeyFrom(undefined, undefined)).toBeUndefined()
  })

  test("the model bridge can resolve the product agent of a session (P0-03)", () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "session-agent",
      octoSessionID: "ses_agent",
      directory: "/tmp/workspace-agent",
      agent: "octo_insight",
      migrated: false,
    })
    expect(runtimeAgentForDSH("session-agent")).toBe("octo_insight")
    expect(runtimeAgentForDSH("session-unknown")).toBeUndefined()
  })

  test("only mapped sessions are runtime sessions", () => {
    RuntimeSessionMap.upsert({ dshSessionID: "session-1", octoSessionID: "ses_mapped", directory: "/tmp/ws", migrated: false })
    expect(isRuntimeSession("ses_mapped")).toBe(true)
    expect(isRuntimeSession("ses_unknown")).toBe(false)
  })

  test("an async submit on a runtime session never silently succeeds when the runtime is unavailable", async () => {
    RuntimeSessionMap.upsert({ dshSessionID: "session-2", octoSessionID: "ses_broken", directory: "/tmp/ws", migrated: false })
    // The legacy loop is selected: getRuntime() fails, and the failure must
    // surface instead of returning undefined (which the route would treat as
    // "not a runtime session" and silently re-run in the old loop — P0-05).
    process.env.OPENCODE_RUNTIME = "in-tree"
    await expect(submitRuntimePromptAsync("ses_broken", [{ type: "text", text: "hello" }])).rejects.toThrow()
  })

  test("a non-runtime session falls through to the legacy path", async () => {
    process.env.OPENCODE_RUNTIME = "in-tree"
    expect(await submitRuntimePromptAsync("ses_not_runtime", [{ type: "text", text: "hello" }])).toBeUndefined()
  })
})
