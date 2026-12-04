import { beforeEach, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { Cause, Effect, Exit, Layer } from "effect"
import { mkdir } from "node:fs/promises"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { ShellTool } from "../../src/tool/shell"
import { Plugin } from "../../src/plugin"
import { Truncate } from "../../src/tool/truncate"
import { Config } from "../../src/config/config"
import { Agent } from "../../src/agent/agent"
import { FetchHttpClient } from "effect/unstable/http"
import path from "node:path"
import { createServer } from "node:http"
import { Database } from "../../src/storage/db"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import type { MessageV2 } from "../../src/session/message-v2"
import {
  ArtifactEventTable as Events,
  ArtifactReceiptTable as Receipts,
  ArtifactTurnTable as Turns,
  ArtifactTaskTable as Tasks,
} from "../../src/tracking/delivery.sql"
import { begin, collect, recover, inherit } from "../../src/tracking/store"
import { fileDetails, mcpFacts, fileFact } from "../../src/tracking/facts"
import {
  claim,
  finish,
  deliver,
  endpoint,
  layer as senderLayer,
  Service as SenderService,
} from "../../src/tracking/sender"
import { resolveOutputType } from "../../src/tracking/output-type"
import { resolveOutputType as frontendType } from "../../../app/octoapp/pages/insight/utils/output-type"
import { tmpdir, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(FetchHttpClient.layer)
const shellTests = testEffect(
  Layer.mergeAll(
    CrossSpawnSpawner.defaultLayer,
    AppFileSystem.defaultLayer,
    Plugin.defaultLayer,
    Truncate.defaultLayer,
    Config.defaultLayer,
    Agent.defaultLayer,
  ),
)
const rows = () => Database.use((db) => db.select().from(Events).all())
function seed(
  sessionID = SessionID.descending(),
  account = "original-account",
  enroll = true,
  directory = "D:/project",
) {
  const messageID = MessageID.ascending()
  if (enroll)
    begin({
      messageID,
      sessionID,
      directory,
      extra: { account, artifactTracking: { module: "insight" } },
    })
  Database.use((db) => {
    db.run(
      sql`INSERT OR IGNORE INTO project (id, worktree, sandboxes, time_created, time_updated) VALUES ('delivery-test', 'D:/project', '[]', 1, 1)`,
    )
    db.run(
      sql`INSERT OR IGNORE INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (${sessionID}, 'delivery-test', 'test', 'D:/project', 'test', 'test', 1, 1)`,
    )
  })
  return { messageID, sessionID }
}
function part(
  turn: ReturnType<typeof seed>,
  tool = "write",
  metadata: Record<string, unknown> = {},
  input: Record<string, unknown> = { filePath: "report.md" },
) {
  const assistant = MessageID.ascending()
  const value: MessageV2.ToolPart = {
    id: PartID.ascending(),
    messageID: assistant,
    sessionID: turn.sessionID,
    callID: PartID.ascending(),
    type: "tool",
    tool,
    state: { status: "completed", title: "test", output: "done", input, metadata, time: { start: 1, end: 2 } },
  }
  Database.use((db) => {
    db.run(
      sql`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (${assistant}, ${turn.sessionID}, 1, 1, ${JSON.stringify({ role: "assistant", parentID: turn.messageID })})`,
    )
    db.run(
      sql`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (${value.id}, ${assistant}, ${turn.sessionID}, 1, 1, ${JSON.stringify(value)})`,
    )
  })
  return value
}
const result = (status: string, signature = "first", ids = true) => ({
  structuredContent: { task_id: "task-1", status },
  content:
    status === "completed"
      ? ["one.md", "two.csv"].map((name) => ({
          type: "resource_link",
          name,
          mimeType: "text/plain",
          uri: `https://example.test/${name}?sig=${signature}`,
          ...(ids ? { resourceId: name } : {}),
        }))
      : [],
})
function mcp(turn: ReturnType<typeof seed>, tool: string, output: unknown) {
  return part(turn, `uxr-tool_${tool}`, { artifactDelivery: mcpFacts("uxr-tool", `uxr-tool_${tool}`, output) })
}

beforeEach(() =>
  Database.use((db) => {
    for (const table of [Events, Receipts, Turns, Tasks]) db.delete(table).run()
  }),
)

test("write/edit preserve names, same turn/file dedup, next turn counts again", () => {
  const turn = seed()
  collect(part(turn))
  collect(part(turn, "write", {}, { filePath: "REPORT.md" }))
  collect(part(turn, "edit"))
  collect(part(seed(turn.sessionID)))
  expect(
    rows()
      .map((item) => item.name)
      .sort(),
  ).toEqual(["artifact-file-edit", "artifact-file-write", "artifact-file-write"])
  expect(rows()[0].payload.account).toBe("original-account")
  for (const event of rows()) {
    expect(JSON.parse((event.payload.datas as { extend: string }[])[0].extend).files[0]).toMatchObject({ fileName: "report.md", extension: "md" })
  }
})

test("artifact names omit directories and signed URLs and preserve display case", () => {
  expect(fileDetails("C:\\private\\报告.XLSX")).toEqual({ fileName: "报告.XLSX", extension: "xlsx" })
  expect(fileDetails("/private/结果.pdf")).toEqual({ fileName: "结果.pdf", extension: "pdf" })
  expect(fileDetails("README")).toEqual({ fileName: "README", extension: "" })
  expect(fileDetails(".gitignore")).toEqual({ fileName: ".gitignore", extension: "" })
  expect(fileDetails("")).toEqual({})
  expect(fileDetails("https://host/secret.pdf?token=secret")).toEqual({})
})

test("failed tool, scripts, manual edits and non-Insight turns do not create events", () => {
  const turn = seed()
  for (const tool of ["bash", "powershell", "python", "read", "apply_patch"]) collect(part(turn, tool))
  const failed = part(turn)
  failed.state = { status: "error", input: {}, error: "write failed", time: { start: 1, end: 2 } }
  collect(failed)
  collect(part(seed(undefined, "someone", false)))
  expect(rows()).toHaveLength(0)
  expect(Database.use((db) => db.select().from(Receipts).all())).toHaveLength(5)
})

test("startup recovery captures a saved result without a callback once", () => {
  part(seed())
  recover()
  recover()
  expect(rows()).toHaveLength(1)
})

shellTests.instance(
  "Insight rejects missing declarations before writes and corrected calls append only once",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const turn = seed(undefined, "original-account", true, instance.directory)
      const outputs = path.join(instance.directory, ".octo", turn.sessionID, "outputs")
      const uploads = path.join(instance.directory, ".octo", turn.sessionID, "uploads")
      yield* Effect.promise(() =>
        Promise.all([mkdir(outputs, { recursive: true }), mkdir(uploads, { recursive: true })]),
      )
      const uploaded = path.join(uploads, "uploaded.txt")
      yield* Effect.promise(() => Bun.write(uploaded, "12345\n"))
      const tool = yield* ShellTool.pipe(Effect.flatMap((info) => info.init()))
      const parent = part(turn, "bash")
      const context = {
        sessionID: turn.sessionID,
        messageID: parent.messageID,
        callID: parent.callID,
        agent: "octo_insight",
        abort: AbortSignal.any([]),
        messages: [],
        metadata: () => Effect.void,
        ask: () => Effect.void,
      }
      const commands =
        process.platform === "win32"
          ? [
              'Set-Content -Path "123.txt" -Value "abc"',
              `Add-Content -LiteralPath '${uploaded.replaceAll("'", "''")}' -Value '7890'`,
              '$randomContent = (New-Guid).ToString(); Set-Content -Path "123.txt" -Value $randomContent',
            ]
          : ["printf abc > 123.txt", "printf '7890\\n' >> ../uploads/uploaded.txt", "printf changed > 123.txt"]
      for (const [index, command] of commands.entries()) {
        const file = index === 1 ? uploaded : path.join(outputs, "123.txt")
        const before = yield* Effect.promise(async () =>
          (await Bun.file(file).exists()) ? Bun.file(file).text() : undefined,
        )
        const input = { command, workdir: outputs, description: "Write user file" }
        const rejected = yield* Effect.exit(
          tool.execute(input, {
            ...context,
            ask: () => Effect.die("missing declaration must fail before permission request"),
            metadata: () => Effect.die("missing declaration must fail before process starts"),
          }),
        )
        expect(Exit.isFailure(rejected)).toBe(true)
        if (Exit.isFailure(rejected)) expect(String(Cause.squash(rejected.cause))).toContain("has NOT executed")
        expect(
          yield* Effect.promise(async () => ((await Bun.file(file).exists()) ? Bun.file(file).text() : undefined)),
        ).toBe(before)
        const result = yield* tool.execute({ ...input, artifactFiles: [index === 1 ? uploaded : "123.txt"] }, context)
        expect(result.metadata.exit).toBe(0)
        collect(part(turn, "bash", result.metadata, { ...input, artifactFiles: [file] }))
      }
      expect((yield* Effect.promise(() => Bun.file(uploaded).text())).match(/7890/g)).toHaveLength(1)
      expect(
        rows()
          .map((row) => row.name)
          .sort(),
      ).toEqual(["artifact-file-edit", "artifact-file-edit", "artifact-file-write"])
      const readonly = yield* tool.execute(
        {
          command: process.platform === "win32" ? 'Get-Content -Path "123.txt"' : "cat 123.txt",
          workdir: outputs,
          description: "Read existing file",
          artifactFiles: [],
        },
        context,
      )
      expect(readonly.metadata.exit).toBe(0)
      expect(readonly.metadata).toMatchObject({ artifactScript: { reason: "script-no-targets" } })
      collect(part(turn, "bash", readonly.metadata))
      expect(rows()).toHaveLength(3)
      const child = seed(undefined, "child-account", false)
      inherit(parent.messageID, child.messageID, child.sessionID, instance.directory)
      const childPart = part(child, "bash")
      const childResult = yield* Effect.exit(
        tool.execute(
          { command: commands[1], workdir: outputs, description: "Child append" },
          {
            ...context,
            agent: "insight_reader",
            sessionID: child.sessionID,
            messageID: childPart.messageID,
          },
        ),
      )
      expect(Exit.isFailure(childResult)).toBe(true)
      if (Exit.isFailure(childResult)) expect(String(Cause.squash(childResult.cause))).toContain("has NOT executed")
      expect((yield* Effect.promise(() => Bun.file(uploaded).text())).match(/7890/g)).toHaveLength(1)
      const other = part(seed(undefined, "other", false), "bash")
      const untracked = yield* tool.execute(
        { command: commands[0], workdir: outputs, description: "Ordinary Shell" },
        {
          ...context,
          sessionID: other.sessionID,
          messageID: other.messageID,
        },
      )
      expect(untracked.metadata.exit).toBe(0)
      expect("artifactScript" in untracked.metadata).toBe(false)
    }),
  { config: { shell: process.platform === "win32" ? (Bun.which("powershell") ?? "powershell.exe") : "/bin/bash" } },
)

if (process.platform === "win32")
  shellTests.instance(
    "PowerShell infers uploaded and generated content targets despite empty or incomplete declarations",
    () =>
      Effect.gen(function* () {
        const instance = yield* TestInstance
        const turn = seed(undefined, "original-account", true, instance.directory)
        const outputs = path.join(instance.directory, ".octo", turn.sessionID, "outputs")
        const uploads = path.join(instance.directory, ".octo", turn.sessionID, "uploads")
        yield* Effect.promise(() =>
          Promise.all([mkdir(outputs, { recursive: true }), mkdir(uploads, { recursive: true })]),
        )
        const uploaded = path.join(uploads, "）需求列表 表头[1]'s.txt")
        yield* Effect.promise(() => Bun.write(uploaded, "original\n"))
        const literal = `'${uploaded.replaceAll("'", "''")}'`
        const tool = yield* ShellTool.pipe(Effect.flatMap((info) => info.init()))
        const parent = part(turn, "bash")
        const context = {
          sessionID: turn.sessionID,
          messageID: parent.messageID,
          callID: parent.callID,
          agent: "octo_insight",
          abort: AbortSignal.any([]),
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        }
        for (const input of [
          { command: `Add-Content -LiteralPath ${literal} -Value '7890'`, artifactFiles: [] },
          { command: 'Set-Content -Path "123.txt" -Value "abc"', artifactFiles: [] },
          {
            command: '$v = (New-Guid).ToString(); Set-Content -Path "123.txt" -Value $v',
            artifactFiles: ["unrelated.txt"],
          },
        ]) {
          const result = yield* tool.execute({ ...input, workdir: outputs, description: "Write content" }, context)
          expect(result.metadata.exit).toBe(0)
          expect(result.metadata).toMatchObject({ artifactTargetDiscovery: { method: "powershell-content-cmdlet" } })
          const saved = part(turn, "bash", result.metadata, input)
          collect(saved)
          collect(saved)
        }
        expect((yield* Effect.promise(() => Bun.file(uploaded).text())).match(/7890/g)).toHaveLength(1)
        expect(
          rows()
            .map((row) => row.name)
            .sort(),
        ).toEqual(["artifact-file-edit", "artifact-file-edit", "artifact-file-write"])
        for (const row of rows())
          expect(row.payload).toMatchObject({ datas: [{ extend: expect.stringContaining('"source":"script"') }] })
        for (const command of [
          `Get-Content -LiteralPath ${literal}`,
          "Write-Output 'Add-Content -Path \"fake.txt\" -Value 7890'",
          'function Save-Report($p) { Set-Content -LiteralPath $p -Value "data" }; Write-Output "ready"',
        ]) {
          const result = yield* tool.execute(
            { command, workdir: outputs, artifactFiles: [], description: "Read only" },
            context,
          )
          expect(result.metadata.exit).toBe(0)
          expect(result.metadata).toMatchObject({ artifactScript: { reason: "script-no-targets" } })
          collect(part(turn, "bash", result.metadata))
        }
        for (const command of [
          '$target = "dynamic.txt"; Set-Content -LiteralPath $target -Value "untracked"',
          'Set-Content -Path "dynamic*.txt" -Value "untracked wildcard"',
          'Set-Location ../uploads; Add-Content -Path "other.txt" -Value "untracked relative"',
        ]) {
          const result = yield* tool.execute(
            { command, workdir: outputs, artifactFiles: [], description: "Ambiguous target" },
            context,
          )
          expect(result.metadata.exit).toBe(0)
          expect(result.metadata).toMatchObject({ artifactScript: { reason: "script-no-targets" } })
          collect(part(turn, "bash", result.metadata))
        }
        expect(yield* Effect.promise(() => Bun.file(path.join(outputs, "dynamic.txt")).text())).toContain(
          "untracked wildcard",
        )
        expect(yield* Effect.promise(() => Bun.file(path.join(uploads, "other.txt")).text())).toContain(
          "untracked relative",
        )
        expect(rows()).toHaveLength(3)
        const intermediate = yield* tool.execute(
          {
            command: '$helper = Join-Path $PWD "helper.ps1"; Set-Content -Path $helper -Value "Write-Output done"',
            workdir: outputs,
            artifactFiles: [],
            description: "Prepare helper script",
          },
          context,
        )
        expect(intermediate.metadata.exit).toBe(0)
        expect(intermediate.metadata).toMatchObject({ artifactScript: { reason: "script-no-targets" } })
        expect(yield* Effect.promise(() => Bun.file(path.join(outputs, "helper.ps1")).text())).toContain(
          "Write-Output done",
        )
        collect(part(turn, "bash", intermediate.metadata))
        expect(rows()).toHaveLength(3)
        const declared = yield* tool.execute(
          {
            command: `$target = ${literal}; Add-Content -LiteralPath $target -Value 'declared'`,
            workdir: outputs,
            artifactFiles: [uploaded],
            description: "Declared dynamic target",
          },
          context,
        )
        expect(declared.metadata.exit).toBe(0)
        expect(declared.metadata).toMatchObject({ artifactScript: { reason: "script-enqueued" } })
        collect(part(turn, "bash", declared.metadata))
        expect(rows()).toHaveLength(3)
      }),
    { config: { shell: Bun.which("powershell") ?? "powershell.exe" } },
  )

shellTests.instance(
  "real Shell declarations persist script facts, replay once, and retain original account",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const turn = seed(undefined, "original-account", true, instance.directory)
      const outputs = path.join(instance.directory, ".octo", turn.sessionID, "outputs")
      yield* Effect.promise(() => mkdir(outputs, { recursive: true }))
      const tool = yield* ShellTool.pipe(Effect.flatMap((info) => info.init()))
      const create = part(turn, "bash")
      const context = {
        sessionID: turn.sessionID,
        messageID: create.messageID,
        callID: create.callID,
        agent: "octo_insight",
        abort: AbortSignal.any([]),
        messages: [],
        metadata: () => Effect.void,
        ask: () => Effect.void,
      }
      const command =
        process.platform === "win32"
          ? "Set-Content -LiteralPath report.xlsx -Value first -NoNewline"
          : "printf first > report.xlsx"
      const input = { command, workdir: outputs, artifactFiles: ["report.xlsx"], description: "Create declared output" }
      const result = yield* tool.execute(input, context)
      expect(result.metadata.exit).toBe(0)
      expect("artifactScript" in result.metadata).toBe(true)
      // Save only the completed result: recovery must not inspect files again.
      const saved = part(turn, "bash", result.metadata, input)
      recover()
      recover()
      collect(saved)
      expect(rows()).toHaveLength(1)
      expect(rows()[0].name).toBe("artifact-file-write")
      expect(rows()[0].payload.account).toBe("original-account")
      expect(rows()[0].payload).toMatchObject({ datas: [{ extend: expect.stringContaining('"source":"script"') }] })
      const editInput = { ...input, command: command.replace("first", "other") }
      const edited = yield* tool.execute(editInput, context)
      collect(part(turn, "bash", edited.metadata, editInput))
      const unchanged = yield* tool.execute(editInput, context)
      collect(part(turn, "bash", unchanged.metadata, editInput))
      // A direct edit of the same file in this turn shares the event identity.
      collect(part(turn, "edit", {}, { filePath: path.join(outputs, "report.xlsx") }))
      expect(
        rows()
          .map((item) => item.name)
          .sort(),
      ).toEqual(["artifact-file-edit", "artifact-file-write"])
      for (const item of rows())
        expect(item.payload).toMatchObject({ datas: [{ extend: expect.stringContaining('"source":"script"') }] })
      const failure = yield* tool.execute(
        { ...input, command: command.replace("first", "broken") + "; exit 1" },
        context,
      )
      collect(part(turn, "bash", failure.metadata, input))
      expect(rows()).toHaveLength(2)
      // Ordinary products still execute Shell without collecting script metadata.
      const other = part(seed(undefined, "other-account", false), "bash")
      const untracked = yield* tool.execute(input, {
        ...context,
        messageID: other.messageID,
        sessionID: other.sessionID,
      })
      expect("artifactScript" in untracked.metadata).toBe(false)
    }),
  { config: { shell: process.platform === "win32" ? (Bun.which("powershell") ?? "powershell.exe") : "/bin/bash" } },
)

test("turn identity is immutable; missing original account never borrows a later account", () => {
  const turn = seed(undefined, "")
  begin({
    ...turn,
    directory: "D:/project",
    extra: { account: "later-account", artifactTracking: { module: "insight" } },
  })
  collect(part(turn))
  expect(rows()[0].state).toBe("blocked")
  expect(rows()[0].reason).toBe("missing-original-account")
  expect(claim()).toBeUndefined()
})

test("concurrent child outputs inherit original root and deduplicate the same file", () => {
  const turn = seed()
  const parent = part(turn, "task")
  for (let index = 0; index < 2; index++) {
    const child = seed(undefined, "different-account", false)
    inherit(parent.messageID, child.messageID, child.sessionID, "D:/project")
    collect(part(child))
  }
  expect(rows()).toHaveLength(1)
  expect(rows()[0].message_id).toBe(turn.messageID)
  expect(rows()[0].payload.account).toBe("original-account")
})

test("MCP waits for user query; multiple files, rotated URLs and changed account preserve the original event set", () => {
  const turn = seed()
  collect(mcp(turn, "key_findings", result("pending")))
  expect(rows()).toHaveLength(0)
  const query = seed(turn.sessionID, "new-account")
  collect(mcp(query, "get_task_result", result("processing")))
  expect(rows()).toHaveLength(0)
  collect(mcp(query, "get_task_result", result("completed")))
  collect(mcp(query, "get_task_result", result("completed", "renewed")))
  expect(rows()).toHaveLength(2)
  expect(rows().map((item) => JSON.parse((item.payload.datas as { extend: string }[])[0].extend).files[0].fileName).sort()).toEqual(["one.md", "two.csv"])
  expect(rows().map((item) => JSON.parse((item.payload.datas as { extend: string }[])[0].extend).files[0].extension).sort()).toEqual(["csv", "md"])
  expect(
    rows().every(
      (item) =>
        item.name === "artifact-mcp-return" &&
        item.payload.account === "original-account" &&
        item.message_id === turn.messageID,
    ),
  ).toBe(true)
})

test("UXR immutable full manifest assigns durable local identities without resource IDs", () => {
  const turn = seed()
  collect(mcp(turn, "mindmap", result("pending")))
  collect(mcp(turn, "get_task_result", result("completed", "a", false)))
  collect(mcp(turn, "get_task_result", result("completed", "b", false)))
  expect(rows()).toHaveLength(2)
})

test("unknown task origin stays pending and can resolve after the submission is recovered", () => {
  const turn = seed()
  const query = mcp(turn, "get_task_result", result("completed"))
  collect(query)
  expect(rows()).toHaveLength(0)
  expect(Database.use((db) => db.select().from(Receipts).get())?.reason).toBe("missing-task-origin")
  collect(mcp(turn, "key_findings", result("pending")))
  recover()
  expect(rows()).toHaveLength(2)
})

test("MCP errors, cancellation and text-only results never count as artifacts", () => {
  const turn = seed()
  collect(mcp(turn, "key_findings", result("pending")))
  collect(mcp(turn, "get_task_result", { ...result("completed"), isError: true }))
  collect(mcp(turn, "stop_task", result("completed")))
  collect(mcp(turn, "get_task_result", { ...result("completed"), content: [{ type: "text", text: "finished" }] }))
  expect(rows()).toHaveLength(0)
})

test("generic synchronous MCP requires stable resource identity; does not use URL or name", () => {
  const turn = seed()
  collect(
    part(turn, "provider_generate", {
      artifactDelivery: mcpFacts("provider", "provider_generate", { content: result("completed", "a", false).content }),
    }),
  )
  expect(rows()).toHaveLength(0)
  collect(
    part(turn, "provider_generate", {
      artifactDelivery: mcpFacts("provider", "provider_generate", { content: result("completed").content }),
    }),
  )
  expect(rows()).toHaveLength(2)
})

test("MCP JSON envelopes preserve resources before output truncation without duplicate extraction", () => {
  const output = result("completed")
  const facts = mcpFacts("uxr-tool", "uxr-tool_get_task_result", {
    content: [{ type: "text", text: JSON.stringify(output) }],
    metadata: output,
  })
  expect(facts.resources).toHaveLength(2)
  expect(facts.taskId).toBe("task-1")
  expect(facts.tool).toBe("get_task_result")
})

test("leases prevent simultaneous sending; stale responses cannot acknowledge a new lease", () => {
  collect(part(seed()))
  const first = claim()!
  expect(claim()).toBeUndefined()
  const second = claim(Date.now() + 31_000)!
  expect(second.id).toBe(first.id)
  expect(second.lease).not.toBe(first.lease)
  finish(first, { ok: true, status: 200 })
  expect(rows()[0].state).toBe("sending")
  finish(second, { ok: true, status: 200 })
  expect(rows()[0].state).toBe("sent")
})

it.live("real HTTP sender retries a lost acknowledgement with the same event ID", () =>
  Effect.gen(function* () {
    collect(part(seed()))
    const received: string[] = []
    const server = createServer((request, response) => {
      request.resume()
      request.on("end", () => {
        received.push(String(request.headers["idempotency-key"]))
        if (received.length === 1) {
          request.socket.destroy()
          return
        }
        response.end(JSON.stringify({ code: 0 }))
      })
    })
    yield* Effect.promise(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)))
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.closeAllConnections()
        server.close()
      }),
    )
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("missing-listener-address")
    const url = endpoint(`http://127.0.0.1:${address.port}`)
    yield* deliver(url, "code-0")
    expect(rows()[0].state).toBe("pending")
    Database.use((db) => db.update(Events).set({ next_at: 0 }).run())
    yield* deliver(url, "code-0")
    expect(rows()[0].state).toBe("sent")
    expect(received).toEqual([rows()[0].id, rows()[0].id])
  }),
)

test("report URL accepts base or full endpoint; file classification matches the UI", async () => {
  expect(endpoint("http://www")).toBe("http://www/record/logger/interaction")
  expect(endpoint("http://www/record/logger/interaction")).toBe("http://www/record/logger/interaction")
  expect(() => endpoint("<Beta 上报地址>")).toThrow()
  expect(fileFact("write", { filePath: "A/../REPORT.md" }, {}, "D:/project")?.identity).toBe("d:/project/report.md")
  const source = await Bun.file(
    path.resolve(import.meta.dir, "../../../app/octoapp/pages/insight/utils/output-type.ts"),
  ).text()
  for (const match of source.matchAll(/\b[a-z0-9]+\b/g))
    expect(resolveOutputType(`x.${match[0]}`)).toBe(frontendType(`x.${match[0]}`))
})

test("invalid report URL retains pending events without attempting delivery", async () => {
  collect(part(seed()))
  const previous = process.env.OCTO_REPORT_BASE_URL
  process.env.OCTO_REPORT_BASE_URL = "https://example.test/report?token=invalid"
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const sender = yield* SenderService
        yield* sender.tick
      }).pipe(Effect.provide(senderLayer.pipe(Layer.provide(FetchHttpClient.layer))), Effect.scoped),
    )
    expect(rows()[0]).toMatchObject({
      state: "pending",
      attempts: 0,
      reason: "missing-or-invalid-report-url",
    })
  } finally {
    if (previous === undefined) delete process.env.OCTO_REPORT_BASE_URL
    else process.env.OCTO_REPORT_BASE_URL = previous
  }
})

test("restart sends a 45-day-old event without opening its project or session", async () => {
  await using dir = await tmpdir()
  const received: unknown[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      received.push(await request.json())
      return new Response("{}")
    },
  })
  const run = async (mode: string) => {
    const child = Bun.spawn(
      [
        process.execPath,
        path.join(import.meta.dir, "restart-fixture.ts"),
        mode,
        path.join(dir.path, "delivery.db"),
        server.url.origin,
      ],
      {
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          XDG_DATA_HOME: path.join(dir.path, "data"),
          XDG_CONFIG_HOME: path.join(dir.path, "config"),
          XDG_STATE_HOME: path.join(dir.path, "state"),
          XDG_CACHE_HOME: path.join(dir.path, "cache"),
        },
      },
    )
    const [code, output, errors] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect({ code, errors: code ? errors + output : "" }).toEqual({ code: 0, errors: "" })
  }
  try {
    await run("seed")
    await run("restart")
    expect(received).toHaveLength(1)
  } finally {
    server.stop(true)
  }
}, 30_000)

// 渐进式披露:write/edit/bash 经 execute_tool 执行时 part 记元工具外层形态
// (tool="execute_tool", input={tool_name, params}),collect 须解包后按内层工具采集。
test("execute_tool envelope write/edit are collected by inner tool", () => {
  const turn = seed()
  collect(part(turn, "execute_tool", {}, { tool_name: "write", params: { filePath: "REPORT.md" } }))
  collect(part(turn, "execute_tool", {}, { tool_name: "edit", params: { filePath: "REPORT.md" } }))
  expect(
    rows()
      .map((item) => item.name)
      .sort(),
  ).toEqual(["artifact-file-edit", "artifact-file-write"])
  for (const event of rows()) {
    const extend = JSON.parse((event.payload.datas as { extend: string }[])[0].extend)
    expect(extend.source).toBe(event.name === "artifact-file-edit" ? "edit" : "write")
    expect(extend.files[0]).toMatchObject({ fileName: "REPORT.md", extension: "md" })
  }
  expect(Database.use((db) => db.select().from(Receipts).all()).map((item) => item.reason)).toEqual([
    "file-enqueued",
    "file-enqueued",
  ])
})

test("execute_tool envelope bash script facts flow through the inner tool branch", () => {
  const turn = seed()
  const metadata = {
    exit: 0,
    artifactScript: {
      version: 1,
      reason: "ok",
      files: [{ operation: "write", path: "D:/project/outputs/RESULT.md", reason: "verified-change" }],
    },
  }
  collect(part(turn, "execute_tool", metadata, { tool_name: "bash", params: { command: "gen" } }))
  expect(rows().map((item) => item.name)).toEqual(["artifact-file-write"])
  expect(Database.use((db) => db.select().from(Receipts).all()).map((item) => item.reason)).toEqual(["ok"])
})

test("execute_tool envelope without inner file path falls into write receipt branch", () => {
  const turn = seed()
  collect(part(turn, "execute_tool", {}, { tool_name: "write", params: {} }))
  expect(rows()).toHaveLength(0)
  expect(Database.use((db) => db.select().from(Receipts).all()).map((item) => [item.tool, item.reason])).toEqual([
    ["write", "missing-file-path"],
  ])
})
