import { describe, expect, test } from "bun:test"
import type { PermissionRequest, Session } from "@opencode-ai/sdk/v2/client"
import { base64Encode } from "@opencode-ai/core/util/encode"
import {
  approvalMode,
  autoRespondsPermission,
  directoryAcceptKey,
  directoryDecision,
  isDirectoryAutoAccepting,
  permissionDecision,
} from "./permission-auto-respond"
import { migratePermissionPreferences } from "./permission-preferences"

const session = (input: { id: string; parentID?: string }) =>
  ({
    id: input.id,
    parentID: input.parentID,
  }) as Session

const permission = (sessionID: string) =>
  ({
    sessionID,
  }) as Pick<PermissionRequest, "sessionID">

describe("autoRespondsPermission", () => {
  test("looks up only the ancestor path in a large ID-sorted snapshot", () => {
    let reads = 0
    const sessions = Array.from({ length: 4096 }, (_, index) => ({
      get id() {
        reads++
        return String(index).padStart(4, "0")
      },
      parentID: index === 4095 ? "2048" : index === 2048 ? "0000" : undefined,
    }))
    expect(permissionDecision({ "4095": false }, sessions, permission("4095"))).toBe(false)
    expect(reads).toBe(0)
    expect(permissionDecision({ "0000": true }, sessions, permission("4095"))).toBe(true)
    expect(reads).toBeLessThanOrEqual(26)
    reads = 0
    expect(permissionDecision({}, sessions, permission("4096"))).toEqual({ missing: "4096" })
    expect(reads).toBeLessThanOrEqual(13)
  })

  test("defaults to manual approval after loading and respects explicit preferences", () => {
    expect(approvalMode(directoryDecision(undefined, undefined))).toBe("pending")
    expect(approvalMode(directoryDecision(undefined, "failed"))).toBe("ask")
    expect(approvalMode(directoryDecision(undefined, "ready"))).toBe("ask")
    expect(approvalMode(directoryDecision(false, "ready"))).toBe("ask")
    expect(approvalMode(directoryDecision(true, undefined))).toBe("auto")
  })

  test("config status never enables approval without an explicit preference", () => {
    const directory = "/repo"
    const sessions = [session({ id: "child", parentID: "root" }), session({ id: "root" })]
    const decide = (preference: boolean | undefined, configStatus: "ready" | "failed" | undefined) => {
      const autoAccept = preference === undefined ? {} : { [directoryAcceptKey(directory)]: preference }
      return autoRespondsPermission(
        autoAccept,
        sessions,
        permission("child"),
        directory,
        undefined,
        directoryDecision(preference, configStatus),
      )
    }

    expect(decide(undefined, "ready")).toBe(false)
    expect(decide(undefined, "failed")).toBe(false)
    expect(decide(undefined, undefined)).toBe(false)
    expect(decide(true, "ready")).toBe(true)
    expect(decide(true, undefined)).toBe(true)
    expect(decide(false, "ready")).toBe(false)
  })

  test("legacy auto-written directory approval becomes manual after migration", () => {
    const directory = "/repo"
    const migrated = migratePermissionPreferences({
      autoAccept: { [directoryAcceptKey(directory)]: true },
    }) as { autoAccept: Record<string, boolean> }

    expect(autoRespondsPermission(migrated.autoAccept, [session({ id: "root" })], permission("root"), directory)).toBe(
      false,
    )
  })

  test("unresolved lineage stays neutral until a preference or root default is known", () => {
    const sessions = [session({ id: "child", parentID: "root" })]
    const current = (prefs: Record<string, boolean>) =>
      permissionDecision(prefs, sessions, permission("child"), "/repo", undefined, "pending")
    expect(approvalMode(current({}))).toBe("pending")
    expect(approvalMode(current({ root: true }))).toBe("auto")
    expect(approvalMode(current({ child: false, root: true }))).toBe("ask")
    sessions.push(session({ id: "root" }))
    expect(approvalMode(current({}))).toBe("pending")
    expect(autoRespondsPermission({}, sessions, permission("child"), "/repo", undefined, "pending")).toBe(false)
  })

  test("waits for missing ancestors before considering directory approval", () => {
    const directory = "/repo"
    const prefs = { [`${base64Encode(directory)}/*`]: true, root: false }
    const sessions = [session({ id: "child", parentID: "middle" })]
    const request = permission("child")
    expect(permissionDecision(prefs, sessions, request, directory)).toEqual({ missing: "middle" })
    expect(autoRespondsPermission(prefs, sessions, request, directory)).toBe(false)
    sessions.push(session({ id: "middle", parentID: "root" }))
    expect(permissionDecision(prefs, sessions, request, directory)).toBe(false)
  })

  test("does not apply directory approval to unknown or cyclic sessions", () => {
    const directory = "/repo"
    const prefs = { [`${base64Encode(directory)}/*`]: true }
    const request = permission("child")
    expect(autoRespondsPermission(prefs, [], request, directory)).toBe(false)
    expect(autoRespondsPermission(prefs, [session({ id: "child", parentID: "child" })], request, directory)).toBe(false)
  })

  test("uses a parent session's directory-scoped auto-accept", () => {
    const directory = "/tmp/project"
    const sessions = [session({ id: "child", parentID: "root" }), session({ id: "root" })]
    const autoAccept = {
      [`${base64Encode(directory)}/root`]: true,
    }

    expect(autoRespondsPermission(autoAccept, sessions, permission("child"), directory)).toBe(true)
  })

  test("uses a parent session's legacy auto-accept key", () => {
    const sessions = [session({ id: "child", parentID: "root" }), session({ id: "root" })]

    expect(autoRespondsPermission({ root: true }, sessions, permission("child"), "/tmp/project")).toBe(true)
  })

  test("defaults to requiring approval when no lineage override exists", () => {
    const sessions = [session({ id: "child", parentID: "root" }), session({ id: "other" }), session({ id: "root" })]
    const autoAccept = {
      other: true,
    }

    expect(autoRespondsPermission(autoAccept, sessions, permission("child"), "/tmp/project")).toBe(false)
  })

  test("inherits a parent session's false override before the directory default", () => {
    const directory = "/tmp/project"
    const sessions = [session({ id: "child", parentID: "root" }), session({ id: "root" })]
    const autoAccept = {
      [`${base64Encode(directory)}/root`]: false,
      [`${base64Encode(directory)}/*`]: true,
    }

    expect(autoRespondsPermission(autoAccept, sessions, permission("child"), directory)).toBe(false)
  })

  test("deleted parents cannot authorize a retry through a stale preference", () => {
    const child = session({ id: "child", parentID: "root" })
    expect(permissionDecision({ root: true }, [child], permission("child"), "/repo", { root: true })).toBe(false)
  })

  test("prefers a child override over parent override", () => {
    const directory = "/tmp/project"
    const sessions = [session({ id: "child", parentID: "root" }), session({ id: "root" })]
    const autoAccept = {
      [`${base64Encode(directory)}/root`]: false,
      [`${base64Encode(directory)}/child`]: true,
    }

    expect(autoRespondsPermission(autoAccept, sessions, permission("child"), directory)).toBe(true)
  })

  test("falls back to directory-level auto-accept", () => {
    const directory = "/tmp/project"
    const sessions = [session({ id: "root" })]
    const autoAccept = {
      [`${base64Encode(directory)}/*`]: true,
    }

    expect(autoRespondsPermission(autoAccept, sessions, permission("root"), directory)).toBe(true)
  })

  test("session-level override takes precedence over directory-level", () => {
    const directory = "/tmp/project"
    const sessions = [session({ id: "root" })]
    const autoAccept = {
      [`${base64Encode(directory)}/*`]: true,
      [`${base64Encode(directory)}/root`]: false,
    }

    expect(autoRespondsPermission(autoAccept, sessions, permission("root"), directory)).toBe(false)
  })
})

describe("isDirectoryAutoAccepting", () => {
  test("returns true when directory key is set", () => {
    const directory = "/tmp/project"
    const autoAccept = { [`${base64Encode(directory)}/*`]: true }
    expect(isDirectoryAutoAccepting(autoAccept, directory)).toBe(true)
  })

  test("returns false when directory key is not set", () => {
    expect(isDirectoryAutoAccepting({}, "/tmp/project")).toBe(false)
  })

  test("returns false when directory key is explicitly false", () => {
    const directory = "/tmp/project"
    const autoAccept = { [`${base64Encode(directory)}/*`]: false }
    expect(isDirectoryAutoAccepting(autoAccept, directory)).toBe(false)
  })
})
