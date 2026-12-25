import archiver from "archiver"
import { createWriteStream } from "node:fs"
import { lstat, readFile } from "node:fs/promises"
import { join } from "node:path"
import { pipeline } from "node:stream/promises"

type Snapshot = {
  dir: string
  since: string
  version: string
  events: { time: string; stage: string; code?: number }[]
  callIDs?: string[]
}

type RecordLine = {
  time: string
  stage: string
  callID?: string
  tool?: string
  issue?: string
  error?: { issue?: string }
  isError?: boolean
  mcpIsError?: boolean
  status?: string
}

// The writer strips arguments and error bodies. Keep this second boundary so a
// future change to the writer cannot inadvertently include new fields in exports.
const fields = new Set([
  "time", "pid", "stage", "sessionID", "messageID", "callID", "tool", "modelID", "providerID", "omitted",
  "server", "name", "timeout", "npx", "packageVersion", "version", "tools", "count", "args", "argsUnchanged",
  "missing", "fields", "type", "length", "blank", "items", "textLengths", "structured", "status", "truncated",
  "bytes", "issue", "error", "code", "stack", "cause", "isError", "mcpIsError", "tables", "columns", "hasData",
])

function clean(key: string, value: unknown) {
  if (!key || /^\d+$/.test(key) || fields.has(key)) return value
  if (value && typeof value === "object") {
    // Dynamic names of database tables and argument fields only carry shape information.
    const shape = value as Record<string, unknown>
    if (typeof shape.hasData === "boolean" && typeof shape.columns === "number") {
      return { hasData: shape.hasData, columns: shape.columns }
    }
    if (typeof shape.type === "string") return { type: shape.type, length: shape.length, blank: shape.blank }
  }
}

// Only files produced by the bounded diagnostic writer. Don't include raw Electron
// or sidecar logs, environment variables, user configuration or the SQLite database.
async function rows(dir: string, filename: string, since: string): Promise<RecordLine[]> {
  const file = join(dir, filename)
  const stat = await lstat(file).catch(() => undefined)
  if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) return []
  const text = await readFile(file, "utf8").catch(() => "")
  return text.split("\n").flatMap((line) => {
    if (!line || line.length > 4096) return []
    try {
      const row = JSON.parse(line, clean)
      return typeof row?.time === "string" && row.time >= since && typeof row.stage === "string" ? [row] : []
    } catch {
      return [] // The writer may be appending the last line.
    }
  })
}

export async function exportBundle(path: string, snapshot: Snapshot) {
  const records = (await Promise.all(
    ["tool-trace.1.jsonl", "tool-trace.jsonl"].map((name) => rows(snapshot.dir, name, snapshot.since)),
  )).flat()
  const callIDs = Array.isArray(snapshot.callIDs)
    ? snapshot.callIDs.slice(0, 100).filter((id) => typeof id === "string" && /^[\w.:-]{1,128}$/.test(id) &&
        records.some((record) => record.callID === id))
    : []
  const manifest = {
    format: 1,
    version: snapshot.version,
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    electron: process.versions.electron,
    sqlite: process.versions.sqlite,
    startedAt: snapshot.since,
    exportedAt: new Date().toISOString(),
    callIDs,
    records: records.length,
    events: snapshot.events,
  }
  const problems = records.filter((r) => r.issue || r.error || r.isError || r.mcpIsError ||
    r.status === "error" || r.stage.endsWith(".error") || (r.callID && callIDs.includes(r.callID)))
  const summary = [
    "Octo Agent · 工具诊断",
    `本次启动时间 ${manifest.startedAt} (UTC)    诊断记录 ${records.length} 条`,
    `选中调用 ${callIDs.join(", ") || "无匹配记录"}`,
    "按调用 ID 在 tool-trace.jsonl 中查看全部阶段。缺少记录可能是未触发、日志已轮换或写入失败。",
    "",
    ...problems.map((r) => [r.time, r.callID, r.tool, r.stage, r.issue ?? r.error?.issue, r.status].filter(Boolean).join("  ")),
  ]
  const zip = archiver("zip", { zlib: { level: 6 } })
  const complete = pipeline(zip, createWriteStream(path, { mode: 0o600 }))
  zip.append(JSON.stringify(manifest, null, 2), { name: "manifest.json" })
  zip.append(summary.join("\r\n"), { name: "summary.txt" })
  zip.append(records.map((row) => JSON.stringify(row)).join("\n"), { name: "tool-trace.jsonl" })
  await Promise.all([complete, zip.finalize()])
}
