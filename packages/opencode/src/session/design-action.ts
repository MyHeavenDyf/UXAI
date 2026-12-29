import { createHmac, randomBytes } from "node:crypto"
import { traceErrno, traceKey, type DesignTraceEvent } from "@opencode-ai/core/design-preview-trace"
import { record } from "@/tracking/facts"

type Summary = Required<Pick<DesignTraceEvent, "tool">> &
  Pick<DesignTraceEvent, "action" | "target" | "targetKey" | "pathSource" | "toolKey">

// Paths and shell arguments may contain credentials. Correlate repeats only within this process.
const secret = randomBytes(32)
function targetKey(value: string) {
  return value ? "k_" + createHmac("sha256", secret).update(value).digest("hex").slice(0, 7) : undefined
}

function target(file: string, read: boolean) {
  if (!file) return undefined
  if (/(?:^|\/)skill\.md$/.test(file)) return "skill"
  if (/(?:^|\/)index\.html?$/.test(file)) return "index"
  if (/(?:^|\/)assets?(?:\/|$)/.test(file)) return "asset"
  if (/(?:^|\/)(?:\.env|[^/]*config[^/]*|package\.json)$/.test(file)) return "config"
  if (/\.(?:html?|xhtml)$/.test(file)) return "html"
  if (/\.(?:png|jpe?g|gif|svg|webp|avif|ico)$/.test(file)) return "image"
  if (/\.(?:[cm]?[jt]sx?|py|sh|ps1|bat|cmd)$/.test(file)) return "script"
  if (read && file.endsWith(".json")) return "json"
  if (read && /\.(?:css|scss|less)$/.test(file)) return "style"
  if (/(?:^|\/)outputs?(?:\/|$)/.test(file)) return "output"
  if (/(?:^|\/)\.octo(?:\/|$)/.test(file)) return "design"
  return "other"
}

// Keep the location separate from the file type. A literal UI placeholder in a tool
// argument is distinct from a real source path that will be redacted later by the UI.
function pathSource(file: string) {
  if (!file) return undefined
  if (/(?:^|\/)\[设计文件\](?:\/|$)/.test(file)) return "placeholder"
  if (/(?:^|\/)\.octo\/ses_[\w-]+\/outputs(?:\/|$)/.test(file)) return "session_output"
  if (/(?:^|\/)\.octo(?:\/|$)/.test(file)) return "design"
  if (/(?:^|\/)output(?:\/|$)/.test(file)) return "project_output"
  return "other"
}

// ReadTool reports missing files in its own message. The filesystem may instead
// return a Node error or an Effect PlatformError with the Node error as its cause.
export function readFailure(
  outcome: DesignTraceEvent["outcome"],
  error: unknown,
): Pick<DesignTraceEvent, "reason" | "errno"> {
  if (outcome === "denied") return { reason: "permission_denied" }
  if (outcome !== "failure") return {}
  const info = record(error)
  const tag = record(info.reason)._tag
  const errno = traceErrno(error) ?? traceErrno(info.cause)
  const message = typeof error === "string" ? error : typeof info.message === "string" ? info.message : ""
  if (errno === "ENOTDIR") return { reason: "not_directory", errno }
  if (errno === "EACCES" || errno === "EPERM" || tag === "PermissionDenied") {
    return { reason: "permission_denied", errno }
  }
  if (errno === "ENOENT" || tag === "NotFound" || /^file not found[:：]/i.test(message)) {
    return { reason: "file_not_found", errno }
  }
  if (message.startsWith("The read tool was called with invalid arguments:")) return { reason: "invalid_request" }
  return { reason: "read_failed", errno }
}

// A best-effort label for the leading command, never its arguments or the model's description.
function action(command: string) {
  const start = command
    .slice(0, 1024)
    .trim()
    .toLowerCase()
    .replace(/^cmd(?:\.exe)?\s+(?:\/[ds]\s+)*\/c\s+["']?\s*/, "")
    .replace(/^(?:ba|z)?sh\s+-l?c\s+["']?\s*/, "")
    .replace(
      /^(?:powershell|pwsh)(?:\.exe)?\s+(?:-(?:nologo|noprofile|noninteractive)\s+)*-(?:command|c)\s+["']?\s*/,
      "",
    )
    .replace(/^cd\s+[^;&\n]+(?:&&|;)\s*/, "")
  const token = /^"([^"]+)"|^'([^']+)'|^[^\s;|&"']+/.exec(start)
  const first = (token?.[1] ?? token?.[2] ?? token?.[0] ?? "").replace(/^.*[/\\]/, "").replace(/\.exe$/, "")
  if (/^(ls|dir|tree|get-childitem|gci)$/.test(first)) return "list"
  if (/^(pwd|get-location)$/.test(first)) return "pwd"
  if (/^(find|findstr|rg|grep|fd|where|select-string|sls|test-path)$/.test(first)) return "search"
  if (/^(cp|copy|copy-item|xcopy|robocopy|rsync)$/.test(first)) return "copy"
  if (/^(mv|move|move-item|rename|rename-item)$/.test(first)) return "move"
  if (/^(mkdir|md|new-item)$/.test(first)) return "mkdir"
  if (/^(cat|type|head|tail|more|less|get-content|gc)$/.test(first)) return "read"
  if (/^(unzip|zip|tar|7z|expand-archive|compress-archive)$/.test(first)) return "archive"
  if (/^(curl|wget|invoke-webrequest|invoke-restmethod)$/.test(first)) return "network"
  if (/^(make|gradle|mvn|vite|tsc)$/.test(first) || /^(npm|pnpm|yarn|bun)\s+(run\s+)?build\b/.test(start))
    return "build"
  if (
    /^(python[\d.]*|py|node|npm|pnpm|yarn|bun|deno|npx|bash|sh|zsh|pwsh|powershell|cmd)$|\.(?:ps1|sh|cmd|bat)$/.test(
      first,
    )
  )
    return "script"
  return "other"
}

export function describe(tool: string, input: unknown, group?: "builtin" | "plugin" | "mcp"): Summary {
  const outer = record(input)
  const wrapped = tool === "execute_tool" && typeof outer.tool_name === "string" ? outer.tool_name : undefined
  const name = wrapped || tool
  const args = wrapped ? record(outer.params) : outer
  if (group === "mcp" || name.startsWith("octo-d2c_")) {
    const id = name.replace(/^octo-d2c_/, "")
    if (id === "get_design_data" || id === "get_octoagent_design" || id === "arkui_dsl_to_arkts")
      return { tool: "mcp", action: id }
    if (id === "generate_arkui" || id === "generate_arkui_dsl") return { tool: "mcp", action: "generate_arkui_dsl" }
    return { tool: "mcp", toolKey: traceKey(name) }
  }
  if (group === "plugin") return { tool: "plugin", toolKey: traceKey(name) }
  if (name === "bash" || name === "shell") {
    const cmd = typeof args.command === "string" ? args.command : ""
    const cwd = typeof args.workdir === "string" ? args.workdir : ""
    return { tool: "bash", action: action(cmd), targetKey: targetKey(cmd && cwd + "\0" + cmd) }
  }
  if (name === "read" || name === "write" || name === "edit" || name === "glob" || name === "grep") {
    const file = args.filePath ?? args.path
    const path = typeof file === "string" ? file : ""
    const pattern = name === "glob" ? args.pattern : name === "grep" ? args.include : undefined
    const value = typeof pattern === "string" ? path + "/" + pattern : path
    const normalized = value.replace(/[/\\]+/g, "/").toLowerCase()
    return {
      tool: name,
      target: target(normalized, name === "read"),
      targetKey: targetKey(value),
      pathSource: name === "read" ? pathSource(normalized) : undefined,
    }
  }
  if (name === "apply_patch") return { tool: "edit" }
  if (
    name === "skill" ||
    name === "task" ||
    name === "question" ||
    name === "search_tools" ||
    name === "webfetch" ||
    name === "websearch"
  )
    return { tool: name }
  return { tool: "other", toolKey: traceKey(name) }
}

export * as DesignAction from "./design-action"
