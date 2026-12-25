import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import os from "os"
import path from "path"
import { Cause, Effect, Exit } from "effect"
import { Token } from "@/util/token"
import { Flag } from "@opencode-ai/core/flag/flag"
import * as Log from "@opencode-ai/core/util/log"
import type { SessionID } from "./schema"

const log = Log.create({ service: "session.compaction-debug" })

const analysisDir = () => path.join(os.homedir(), ".temp", "octo-compact-analysis")

const triggers = new Map<SessionID, { index: number; stamp: string }>()

const stamp = () => {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, "0")
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

// 一个 session 一个文件夹:<sessionID>_<首次落盘时间戳>;进程重启后按 sessionID 前缀复用已有文件夹。
const sessionDirs = new Map<SessionID, string>()

const sessionDir = (sessionID: SessionID) => {
  const cached = sessionDirs.get(sessionID)
  if (cached) return cached
  mkdirSync(analysisDir(), { recursive: true })
  const existing = readdirSync(analysisDir()).find((entry) => entry.startsWith(`${sessionID}_`))
  const dir = existing ?? `${sessionID}_${stamp()}`
  sessionDirs.set(sessionID, dir)
  return dir
}

const binaryReplacer = (_key: string, value: unknown) =>
  value instanceof Uint8Array
    ? `<Uint8Array ${value.byteLength} bytes>`
    : value instanceof ArrayBuffer
      ? `<ArrayBuffer ${value.byteLength} bytes>`
      : value

const stringifyTools = (tools: Record<string, unknown>) => {
  try {
    return JSON.stringify(tools, binaryReplacer, 2)
  } catch {
    return JSON.stringify(
      Object.entries(tools).map(([name, tool]) => ({
        name,
        description: (tool as { description?: unknown }).description ?? undefined,
      })),
      null,
      2,
    )
  }
}

type DumpInput = {
  sessionID: SessionID
  phase: "before" | "after"
  outcome?: "success" | "failed"
  note?: string
  model: string
  system: string[]
  modelMsgs: unknown[]
  activeTools: Record<string, unknown>
}

const write = Effect.fn("SessionCompactionDebug.write")(function* (input: DumpInput) {
  const trigger =
    input.phase === "before"
      ? { index: (triggers.get(input.sessionID)?.index ?? 0) + 1, stamp: stamp() }
      : (triggers.get(input.sessionID) ?? { index: 1, stamp: stamp() })
  triggers.set(input.sessionID, trigger)

  const content = [
    "================================================================================",
    `compact ${input.phase} dump`,
    "================================================================================",
    `phase:           ${
      input.phase === "before"
        ? "before compaction (context prepared for the AI, includes the /compact marker message)"
        : "after compaction (context prepared for the AI)"
    }`,
    ...(input.outcome ? [`outcome:         ${input.outcome}`] : []),
    ...(input.note ? [`note:            ${input.note}`] : []),
    `session:         ${input.sessionID}`,
    `trigger:         #${trigger.index} (per session)`,
    `time:            ${new Date().toISOString()}`,
    `model:           ${input.model}`,
    `tool count:      ${Object.keys(input.activeTools).length}`,
    `message count:   ${input.modelMsgs.length}`,
    `tokens system:   ${Token.estimateValue(input.system)}`,
    `tokens messages: ${Token.estimateValue(input.modelMsgs)}`,
    `tokens tools:    ${Token.estimateValue(input.activeTools)}`,
    `tokens total:    ${Token.estimateValue([input.system, input.modelMsgs, input.activeTools])}`,
    "================================================================================",
    "",
    "===== SYSTEM PROMPT =====",
    input.system.join("\n\n"),
    "",
    "===== TOOLS =====",
    stringifyTools(input.activeTools),
    "",
    "===== MESSAGES PREPARED FOR THE AI =====",
    JSON.stringify(input.modelMsgs, binaryReplacer, 2),
    "",
  ].join("\n")

  const dir = path.join(analysisDir(), sessionDir(input.sessionID))
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `compact_${trigger.stamp}_no${trigger.index}_${input.phase}.txt`)
  writeFileSync(file, content)
  log.info("compact debug dump written", { file, phase: input.phase, trigger: trigger.index })
})

export const dump = Effect.fn("SessionCompactionDebug.dump")(function* (input: DumpInput) {
  if (!Flag.OCTO_COMPACT_DEBUG) return
  const exit = yield* write(input).pipe(Effect.exit)
  if (Exit.isFailure(exit)) log.warn("compact debug dump failed", { cause: Cause.squash(exit.cause) })
})

export * as CompactionDebug from "./compaction-debug"
