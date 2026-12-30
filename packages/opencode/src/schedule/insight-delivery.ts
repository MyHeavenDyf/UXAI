import { createHash } from "node:crypto"
import { constants, createReadStream } from "node:fs"
import { copyFile, lstat, mkdir, realpath } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import * as Log from "@opencode-ai/core/util/log"
import type { Session } from "@/session/session"
import type { MessageV2 } from "@/session/message-v2"
import { unwrapMetaTool } from "@/tool/tool-search"
import { resolveOutputType } from "@/tracking/output-type"
import { record } from "@/tracking/facts"
import { copyReportBundle } from "./insight-assets"
import { deliverResources } from "./insight-resources"

const log = Log.create({ service: "schedule.insight-delivery" })

// 不沿 .octo、会话目录或 outputs 的链接向其他位置写入。
async function outputDirectory(session: Session.Info) {
  const root = await realpath(session.directory)
  const outputs = path.join(root, ".octo", session.id, "outputs")
  for (const dir of [path.join(root, ".octo"), path.dirname(outputs), outputs]) {
    await mkdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error
    })
    if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid Insight output directory")
  }
  return { root, outputs }
}

// 仅接受内置工具完成后返回的真实落点，不把模型输入、文本链接或第三方工具的同名字段当作读文件授权。
function cardSource(part: MessageV2.ToolPart) {
  if (part.state.status !== "completed") return
  const tool = unwrapMetaTool(part.tool, part.state.input)?.tool ?? part.tool
  const meta = part.state.metadata
  if (tool !== "write" && tool !== "edit") return
  const file =
    meta.filepath ??
    (tool === "edit" ? record(meta.filediff).file : undefined) ??
    (typeof meta.path === "string" ? meta.path : undefined)
  if (typeof file !== "string" || !path.isAbsolute(file)) return
  const type = resolveOutputType(file)
  if (type === "markdown" || type === "html") return path.resolve(file)
}

async function digest(file: string) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}

async function copyCard(session: Session.Info, paths: { root: string; outputs: string }, file: string) {
  if (!AppFileSystem.contains(session.directory, file)) throw new Error("External card source")
  const relative = path.relative(session.directory, file)
  const segments = relative.split(path.sep)
  if (segments[0].toLowerCase() === ".octo" && /^ses_/i.test(segments[1]) && segments[1] !== session.id)
    throw new Error("Another session's card source")
  const source = await realpath(file)
  const info = await lstat(file)
  if (path.relative(path.join(paths.root, relative), source) || !info.isFile() || info.nlink !== 1)
    throw new Error("Invalid card source")
  if (
    AppFileSystem.contains(paths.outputs, source) &&
    !path
      .relative(paths.outputs, source)
      .split(path.sep)
      .some((part) => part.startsWith("."))
  )
    return file
  const parsed = path.parse(source)
  const stem = parsed.name.replace(/^\.+/, "") || "output"
  const bundle = await copyReportBundle(source, paths.outputs, stem)
  if (bundle) return path.join(session.directory, path.relative(paths.root, bundle))
  for (let index = 1; ; index++) {
    const name = stem + (index === 1 ? "" : ` (${index})`) + parsed.ext
    const target = path.join(paths.outputs, name)
    const copied = await copyFile(source, target, constants.COPYFILE_EXCL).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error
        return false
      },
    )
    const destination = path.join(session.directory, ".octo", session.id, "outputs", name)
    if (copied) return destination
    // 第一层提示可能已让模型在归档之外交付了同名副本。内容一致时两张卡共用它。
    const existing = await lstat(target)
    if (existing.isFile() && existing.size === info.size && (await digest(source)) === (await digest(target)))
      return destination
  }
}

export const deliverInsightCards = Effect.fn("ScheduleWorker.deliverInsightCards")(function* (
  sessions: Session.Interface,
  session: Session.Info,
  resources: Map<string, string>,
) {
  // 一个 run 独占一个新会话。prompt 返回的只有最后一条消息，写入和后续编辑可能在此前多个步骤中。
  const messages = yield* sessions.messages({ sessionID: session.id })
  const cards = new Map<string, { file: string; parts: MessageV2.ToolPart[] }>()
  for (const message of messages) {
    if (message.info.role !== "assistant") continue
    for (const part of message.parts) {
      if (part.type !== "tool") continue
      const file = cardSource(part)
      if (!file) continue
      const key = process.platform === "win32" ? file.toLowerCase() : file
      const group = cards.get(key) ?? { file, parts: [] }
      group.parts.push(part)
      cards.set(key, group)
    }
  }
  if (!cards.size && !resources.size) return
  const paths = yield* Effect.promise(() => outputDirectory(session))
  for (const { file, parts } of cards.values()) {
    const target = yield* Effect.promise(() =>
      copyCard(session, paths, file).catch((error) => {
        log.warn("card copy skipped", { sessionID: session.id, partID: parts[0].id, error })
      }),
    )
    if (!target) continue
    for (const part of parts) {
      if (part.state.status !== "completed" || part.state.metadata.filepath === target) continue
      // 卡片、刷新和重开会话都读取 metadata.filepath。保留原始写入位置和工具入参。
      yield* sessions.updatePart({
        ...part,
        state: { ...part.state, metadata: { ...part.state.metadata, scheduleSource: file, filepath: target } },
      })
    }
  }
  if (resources.size) yield* Effect.promise(() => deliverResources(session.directory, session.id, resources))
})

/**
 * DSH variant: the event log is projected into MessageV2 rows, and there is no
 * product-side part store to rewrite. Copying still matters for absolute
 * write/edit targets and MCP resource links; the projected card keeps its
 * original path, while the delivery copy appears under this session's outputs
 * for the file manager and the personal-assistant push.
 */
export const deliverRuntimeInsightCards = Effect.fn("ScheduleWorker.deliverRuntimeInsightCards")(
  function* (
    session: Session.Info,
    messages: readonly MessageV2.WithParts[],
    resources: Map<string, string>,
  ) {
    const files = new Set<string>()
    for (const message of messages) {
      if (message.info.role !== "assistant") continue
      for (const part of message.parts) {
        if (part.type !== "tool") continue
        const file = cardSource(part)
        if (file !== undefined) files.add(file)
      }
    }
    if (files.size === 0 && resources.size === 0) return
    const paths = yield* Effect.promise(() => outputDirectory(session))
    for (const file of files) {
      yield* Effect.promise(() =>
        copyCard(session, paths, file).catch((error) => {
          log.warn("runtime card copy skipped", { sessionID: session.id, file, error })
        }),
      )
    }
    if (resources.size) yield* Effect.promise(() => deliverResources(session.directory, session.id, resources))
  },
)
