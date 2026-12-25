import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Effect } from "effect"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { CompactionDebug } from "../../src/session/compaction-debug"
import { MessageDebug } from "../../src/session/message-debug"
import { MessageID, SessionID } from "../../src/session/schema"
import * as Log from "@opencode-ai/core/util/log"

void Log.init({ print: false })

const originalDebug = process.env["OCTO_COMPACT_DEBUG"]
const dirs: string[] = []

function files(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(root, entry.name)
    return entry.isDirectory() ? files(target) : [target]
  })
}

function restoreEnv() {
  if (originalDebug === undefined) delete process.env["OCTO_COMPACT_DEBUG"]
  else process.env["OCTO_COMPACT_DEBUG"] = originalDebug
}

afterEach(() => {
  restoreEnv()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("compaction debug dumps", () => {
  test("writes nothing until OCTO_COMPACT_DEBUG is enabled", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "octo-compact-debug-"))
    dirs.push(dir)
    process.env["OCTO_COMPACT_DEBUG"] = "0"
    const home = spyOn(os, "homedir").mockImplementation(() => dir)

    try {
      const sessionID = SessionID.make("ses-disabled-dump")
      const userID = MessageID.make("msg-disabled-dump")
      await Effect.runPromise(
        CompactionDebug.dump({
          sessionID,
          phase: "before",
          model: "test/model",
          system: [],
          modelMsgs: [],
          activeTools: {},
        }),
      )
      await Effect.runPromise(
        MessageDebug.dumpTurn({
          sessionID,
          userID,
          agent: "octo_insight",
          model: "test/model",
          system: [],
          modelMsgs: [],
          activeTools: {},
        }),
      )
      expect(files(dir)).toEqual([])

      process.env["OCTO_COMPACT_DEBUG"] = "1"
      await Effect.runPromise(
        MessageDebug.dumpTurn({
          sessionID,
          userID,
          agent: "octo_insight",
          model: "test/model",
          system: [],
          modelMsgs: [],
          activeTools: {},
        }),
      )
      expect(files(dir).some((file) => path.basename(file).startsWith("message_"))).toBe(true)
    } finally {
      home.mockRestore()
    }
  })

  test("writes compact and message dumps under ~/.temp/octo-compact-analysis", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "octo-compact-debug-"))
    dirs.push(dir)
    process.env["OCTO_COMPACT_DEBUG"] = "true"
    const home = spyOn(os, "homedir").mockImplementation(() => dir)
    const root = path.join(dir, ".temp", "octo-compact-analysis")

    try {
      const sessionID = SessionID.make("ses-enabled-dump")
      await Effect.runPromise(
        CompactionDebug.dump({
          sessionID,
          phase: "before",
          model: "test/model",
          system: ["system prompt"],
          modelMsgs: [{ role: "user", content: "hello" }],
          activeTools: {},
        }),
      )
      await Effect.runPromise(
        MessageDebug.dumpTurn({
          sessionID,
          userID: MessageID.make("msg-enabled-dump"),
          agent: "octo_insight",
          model: "test/model",
          system: ["system prompt"],
          modelMsgs: [{ role: "user", content: "hello" }],
          activeTools: {},
        }),
      )

      const written = files(root)
      expect(
        written.some((file) => path.basename(file).startsWith("compact_") && file.endsWith("_before.txt")),
      ).toBe(true)
      expect(written.some((file) => path.basename(file).startsWith("message_"))).toBe(true)
    } finally {
      home.mockRestore()
    }
  })
})
