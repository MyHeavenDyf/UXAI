// Only these actions are satisfied by an unmodified HTML preview.
const download = /^(?:获取|下载|拉取|导入)(?:一下|下)?(?:这个|这份)?设计(?:稿(?:数据)?|数据)/
const convert = /^(?:并且|并|然后|再)?(?:直接)?(?:按(?:照)?(?:原稿|设计稿|原图))?(?:原样)?(?:生成|转为|转成|转换为|转换成|还原为|还原成)(?:一个|一份)?html5?(?:页面|文件)?/i
const preview = /^(?:并且|并|然后|再|和)?(?:直接)?(?:在?右侧)?(?:打开)?预览(?:一下)?(?:设计稿|原稿|页面|html5?(?:页面|文件)?)?/i
const separators = /[\s，,。！!：:、;；]/g
const uncertain = /[?？]|什么|为何|怎么|如何|能否|可否|是否|不要|别|只要|仅需|无需|\[附件\]/

export type Request = { input: string; remaining: string; direct: boolean }

// Match the original user's key only. A possible source alone never forces a download.
export function detect(text: string): Request | undefined {
  const message = text.replace(/(?:传送口令|分享口令|设计稿口令|设计稿\s*ID)\s*(?:是|为)?/gi, " ")
  const tokens = message.match(/(?<![\w#/\\-])(?:##[\w-]{8}##|[\w-]{8}|[\w-]{16}|_[a-z\d]{16})(?![\w#/\\-]|\.\w)/gi)
  if (!tokens) return
  const bare = (value: string) => /[a-z]/i.test(value) && /\d/.test(value)
  const keys = message === text ? tokens.filter((t) => t.startsWith("##") || bare(t)) : tokens
  if (new Set(keys).size !== 1) return
  // Keep the original form: wrapped share codes and bare file keys differ in MCP.
  const input = keys[0]
  const explicit = message !== text || input.startsWith("##")
  if (!explicit && !/设计|原稿/.test(message)) return
  const raw = message.replaceAll(input, "").trim().replace(/\.$/, "")
  const request = raw.replace(separators, "")
    .replace(/^(?:请|麻烦)?(?:帮我|帮忙|给我)?(?:先)?(?:通过|使用|根据|用)?(?:这个|这份)?/, "")
  const action = request.replace(download, "").replace(/^(?:下载|获取)(?=$|并|然后|再)/, "")
  const tail = action.replace(convert, "").replace(preview, "")
  const known = explicit || download.test(request) || /^预览(?:一下)?设计稿$/.test(request)
  if (known && !tail) return { input, remaining: "", direct: true }

  // A question, negative instruction, or free-form request must stay with the agent.
  // Only an actual matching MCP call can then create a confirmation.
  if (!known || tail === request || uncertain.test(raw)) {
    return { input, remaining: raw, direct: false }
  }
  // Map the unmatched suffix back to the original text so CSS values, spaces and
  // punctuation in the user's instructions survive normalization.
  const start = Array.from(raw.matchAll(/[^\s，,。！!：:、;；]/g)).at(-tail.length)?.index
  const boundary = /[，,。！!、;；\n]\s*$/.test(raw.slice(0, start)) || /^(?:并|然后|再)/.test(tail)
  const remaining = raw.slice(start).replace(/^(?:并且|并|然后|再)(?=.+)/, "").trim()
  return { input, remaining, direct: boundary }
}

// For free-form requests the model may omit one introductory preview clause,
// never an earlier edit, a negation or a second instruction.
function previewClause(value: string) {
  const clause = value.trim().replace(/(?:然后|并且|再|并)$/, "").replace(/[，,。！!、;；\s]+$/, "")
  return /设计稿|原稿|设计数据/.test(clause) && !uncertain.test(clause)
    && !/[，,。！!、;；\n]|不|然后|并且|再|修改|增加|删除/.test(clause)
}

// Use the model's verbatim split only when it accounts for all remaining instructions.
// Missing, rewritten or invented tasks must not silently change what the user approves.
export function tasks(match: Request, proposed: unknown): string[] {
  const raw = match.remaining
  if (!raw) return []
  const fallback = [raw]
  if (!Array.isArray(proposed) || !proposed.every((t) => typeof t === "string" && t.trim())) return fallback
  if (!match.direct && proposed.length === 0 && previewClause(raw)) return []
  let rest = raw
  for (const [i, task] of proposed.entries()) {
    const at = rest.indexOf(task)
    if (at < 0) return fallback
    const gap = rest.slice(0, at)
    if (!/^(?:并且|并|然后|再)?$/.test(gap.replace(separators, "")) &&
      (match.direct || i > 0 || !previewClause(gap))) return fallback
    rest = rest.slice(at + task.length)
  }
  if (rest.replace(separators, "")) return fallback
  return proposed
}

export function isResourceLibrary(value: unknown) {
  if (typeof value !== "string") return false
  const name = value.toLowerCase().replace(/[-_\s]/g, "")
  return name === "octoagentdesignresourcelibrary" || name === "resourcelibrary"
}

export * as DesignInput from "./design-input"
