import { afterEach, expect, test } from "bun:test"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"
import { MCPDiagnostics } from "../../src/mcp/diagnostics"
import { Database } from "../../src/storage/db"

const previous = process.env.OCTO_DIAGNOSTICS_DIR
afterEach(() => {
  if (previous === undefined) delete process.env.OCTO_DIAGNOSTICS_DIR
  else process.env.OCTO_DIAGNOSTICS_DIR = previous
})

const ids = { sessionID: "ses_1", messageID: "msg_2", callID: "call_3", tool: "octo-d2c_get_design_data", modelID: "test/model" }

test("disabled or unwritable tracing never changes tool execution", async () => {
  await using dir = await tmpdir()
  delete process.env.OCTO_DIAGNOSTICS_DIR
  expect(MCPDiagnostics.start(ids, {})).toBeUndefined()
  const file = path.join(dir.path, "file")
  await Bun.write(file, "unchanged")
  process.env.OCTO_DIAGNOSTICS_DIR = file
  const trace = MCPDiagnostics.start(ids, {})
  expect(MCPDiagnostics.run(trace, () => 123)).toBe(123)
  expect(await Bun.file(file).text()).toBe("unchanged")
})

test("MCP trace links concurrent calls and records SQLite diagnostics without payloads", async () => {
  await using dir = await tmpdir()
  process.env.OCTO_DIAGNOSTICS_DIR = dir.path
  const secret = "PRIVATE_VALUE"
  const args = { fileKey: secret, nodeId: "2:3", prompt: secret, apiKey: secret, [secret]: secret }
  const message = 'no such column: "data" ' + secret
  const failure = new Error(secret, { cause: new Error(message) })
  failure.stack = "Error: " + secret + "\n    at fn (/user/" + secret + "/node-AG2zF891.js:100:28)"
  MCPDiagnostics.schema(Database.Client())
  await Promise.all(["call_3", "call_4"].map(async (callID) => {
    const trace = MCPDiagnostics.start({ ...ids, callID }, args)
    await MCPDiagnostics.run(trace, async () => {
      await Bun.sleep(1)
      const actual = callID === "call_3" ? args : { ...args, nodeId: "8:9" }
      MCPDiagnostics.send("octo-d2c", "get_design_data", actual, { required: ["fileKey", "nodeId", "url"] })
      if (callID === "call_3") MCPDiagnostics.receive({ isError: true, content: [{ type: "text", text: message }] })
      else MCPDiagnostics.clientError(failure)
    })
  }))
  MCPDiagnostics.stderr("octo-d2c", Buffer.from(message))
  MCPDiagnostics.stderr("octo-d2c", Buffer.from("normal chatter " + secret))
  const raw = await Bun.file(path.join(dir.path, "tool-trace.jsonl")).text()
  expect(raw).not.toContain(secret)
  const rows = raw.trim().split("\n").map((line) => JSON.parse(line))
  expect(rows.find((row) => row.stage === "sqlite.schema").tables.part.hasData).toBe(true)
  const requests = rows.filter((row) => row.stage === "client.callTool.request")
  const request = requests.find((row) => row.callID === "call_3")
  expect(request).toMatchObject({ ...ids, missing: ["url"], argsUnchanged: true })
  expect(requests.find((row) => row.callID === "call_4").argsUnchanged).toBe(false)
  expect(request.time).toEndWith("Z")
  expect(rows.find((row) => row.stage === "client.callTool.response")).toMatchObject({
    callID: "call_3", isError: true, issue: "no such column: data",
  })
  const error = rows.find((row) => row.stage === "client.callTool.error")
  expect(error.callID).toBe("call_4")
  expect(error.error.cause.issue).toBe("no such column: data")
  expect(error.error.stack).toEqual(["node-AG2zF891.js:100:28"])
  expect(rows.filter((row) => row.stage === "mcp.stderr")).toHaveLength(1)
})

test("startup captures versions and tool names without URLs and detects unflagged SQL failures", async () => {
  await using dir = await tmpdir()
  process.env.OCTO_DIAGNOSTICS_DIR = dir.path
  MCPDiagnostics.connecting("octo-d2c", ["npx", "-y", "https://PRIVATE_VALUE/octo-mcp-1.0.12.tgz"], 60000)
  MCPDiagnostics.startupError("octo-d2c", "mcp.connect.error", new Error("spawn npx ENOENT"))
  MCPDiagnostics.connected("octo-d2c", () => "1.0.12-PRIVATE_VALUE")
  MCPDiagnostics.tools("octo-d2c", [{ name: "get_design_data" }])
  MCPDiagnostics.receive({ isError: false, content: [{ type: "text", text: 'no such column: "data"' }] })
  MCPDiagnostics.receive({ isError: false, content: [{ type: "text", text: "error or failed in a design" }] })
  const raw = await Bun.file(path.join(dir.path, "tool-trace.jsonl")).text()
  expect(raw).not.toContain("PRIVATE_VALUE")
  const rows = raw.trim().split("\n").map((line) => JSON.parse(line))
  expect(rows[0]).toMatchObject({ packageVersion: "1.0.12", npx: true })
  expect(rows[1].error.issue).toBe("ENOENT")
  expect(rows[2].version).toBe("1.0.12")
  expect(rows[3].tools).toEqual(["get_design_data"])
  expect(rows[4]).toMatchObject({ isError: false, issue: "no such column: data" })
  expect(rows[5].issue).toBeUndefined()
})

test("trace file rotates at 2 MiB and ignores unrecognized response data", async () => {
  await using dir = await tmpdir()
  process.env.OCTO_DIAGNOSTICS_DIR = dir.path
  const file = path.join(dir.path, "tool-trace.jsonl")
  await Bun.write(file, " ".repeat(2 * 1024 * 1024))
  MCPDiagnostics.receive({ content: [{ type: "text", text: "PRIVATE_VALUE".repeat(100_000) }] })
  const raw = await Bun.file(file).text()
  expect(raw).not.toContain("PRIVATE_VALUE")
  expect(raw.length).toBeLessThan(4096)
  expect(Bun.file(path.join(dir.path, "tool-trace.1.jsonl")).size).toBe(2 * 1024 * 1024)
})
