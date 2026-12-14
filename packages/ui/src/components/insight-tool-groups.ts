import type { AssistantMessage, Part, ToolPart } from "@opencode-ai/sdk/v2"
import { unwrapMetaTool } from "./message-part-meta"

const labels: Record<string, string> = {
  bash: "执行命令",
  read: "读取",
  write: "写入",
  edit: "编辑",
  apply_patch: "应用补丁",
  grep: "检索内容",
  glob: "搜索文件",
  list: "列出目录",
  search_tools: "查找工具",
  websearch: "网络搜索",
  webfetch: "访问网页",
  knowledge_search: "检索知识库",
  extract_document: "提取文档正文",
  skill: "调用技能",
  task: "子任务",
}

export function insightCall(part: ToolPart) {
  const raw = part.state.input
  const inner = unwrapMetaTool(part.tool, raw)
  const name = inner?.tool ?? part.tool
  const input: Record<string, unknown> = inner?.input ?? (raw && typeof raw === "object" ? raw : {})
  const summary = [
    input.description,
    input.filePath,
    input.path,
    input.pattern,
    input.query,
    input.command,
    input.url,
    input.name,
    input.subagent_type,
  ].find((value): value is string => typeof value === "string" && !!value)
  return { name, input, label: labels[name] ?? name, summary }
}

export function insightStatus(part: ToolPart) {
  const state = part.state
  if (state.status === "error") {
    return /^(cancelled|canceled|tool execution aborted)$/i.test(state.error.trim()) ? "cancelled" : "failed"
  }
  if (state.status !== "completed") return "running"
  // Document extraction reports missing files and parse failures in a completed result.
  if (state.metadata?.error && insightCall(part).name === "extract_document") return "failed"
  const exit = state.metadata?.exit
  if (insightCall(part).name === "bash") {
    if (state.metadata?.aborted === true) return "cancelled"
    if (state.metadata?.timedOut === true) return "failed"
    // Older shell results only distinguish termination in the trailing metadata block.
    if (exit === null) {
      return /<shell_metadata>\s*User aborted the command\s*<\/shell_metadata>\s*$/.test(state.output)
        ? "cancelled"
        : "failed"
    }
  }
  return (typeof exit === "number" && exit !== 0) || state.metadata?.isError === true ? "failed" : "done"
}

export function belongsToSubtask(call: ToolPart, message: Pick<AssistantMessage, "parentID" | "time">) {
  const state = call.state
  if (state.status === "pending") return false
  const id = state.metadata?.childMessageID
  if (typeof id === "string") return message.parentID === id
  // Older calls only have the parent tool's execution window.
  return message.time.created >= state.time.start && (state.status === "running" || message.time.created <= state.time.end)
}

type Ref = { messageID: string; partID: string }
type Group = { type: "insight"; key: string; refs: Ref[] } | { type: "part"; key: string; ref: Ref }

export function insightToolGroups(entries: readonly { messageID: string; part: Part }[]) {
  const groups: Group[] = []
  let previous: string | undefined
  for (const { messageID, part } of entries) {
    const ref = { messageID, partID: part.id }
    const name = part.type === "tool" ? insightCall(part).name : undefined
    // Questions retain their interactive renderer. Each delegated task owns its own result.
    if (!name || name === "question") {
      previous = undefined
      groups.push({ type: "part", key: `part:${messageID}:${part.id}`, ref })
      continue
    }
    const last = groups.at(-1)
    if (last?.type === "insight" && previous === name && name !== "task") {
      last.refs.push(ref)
    } else {
      groups.push({ type: "insight", key: `insight:${part.id}`, refs: [ref] })
    }
    previous = name
  }
  return groups
}
