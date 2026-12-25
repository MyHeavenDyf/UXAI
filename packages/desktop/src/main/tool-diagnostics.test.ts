import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { open as openZip } from "yauzl"
import { exportBundle } from "./tool-diagnostics"

function contents(path: string) {
  return new Promise<Record<string, string>>((resolve, reject) => {
    openZip(path, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err)
      const entries: Record<string, string> = {}
      zip.on("error", reject).on("end", () => resolve(entries))
      zip.on("entry", (entry) => {
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) return reject(error)
          const chunks: Buffer[] = []
          stream.on("error", reject).on("data", (chunk) => chunks.push(chunk)).on("end", () => {
            entries[entry.fileName] = Buffer.concat(chunks).toString()
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

test("诊断 ZIP 关联失败调用，保留轮换记录，并排除配置、一般日志、残缺行与无关历史", async () => {
  const dir = await mkdtemp(join(tmpdir(), "octo-diagnostic-test-"))
  try {
    const time = new Date().toISOString()
    const file = join(dir, "report.zip")
    const row = { callID: "call_1", time, tool: "octo-d2c_get_design_data" }
    await writeFile(join(dir, "auth.json"), "secret")
    await writeFile(join(dir, "main.log"), "secret")
    await writeFile(join(dir, "tool-trace.1.jsonl"), JSON.stringify({ ...row, stage: "mcp.request" }) + "\n")
    await writeFile(join(dir, "tool-trace.jsonl"), [
      JSON.stringify({ ...row, stage: "old", time: "2020-01-01T00:00:00.000Z" }),
      JSON.stringify({
        ...row, stage: "client.callTool.response", isError: true, issue: "no such column: data",
        authorization: "secret", error: { message: "secret", code: -32602, stack: ["index.js:12:8"] },
      }),
      "{partial:secret",
    ].join("\n"))
    await exportBundle(file, { dir, since: time, version: "debug", events: [], callIDs: ["call_1", "not a valid id"] })
    const zip = await contents(file)
    expect(zip["tool-trace.jsonl"].trim().split("\n")).toHaveLength(2)
    expect(zip["summary.txt"]).toContain("client.callTool.response")
    expect(zip["summary.txt"]).toContain("no such column: data")
    expect(zip["tool-trace.jsonl"]).toContain("index.js:12:8")
    expect(JSON.parse(zip["manifest.json"]).callIDs).toEqual(["call_1"])
    expect(JSON.stringify(zip)).not.toContain("secret")
    expect(await readFile(join(dir, "auth.json"), "utf8")).toBe("secret")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
