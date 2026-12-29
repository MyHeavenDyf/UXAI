// Only accept a complete download request. Leave quoted examples, questions, paths and
// unrelated instructions to the model, even when they contain a valid-looking token.
export function detect(text: string): string | undefined {
  const message = text.replace(/(?:传送口令|分享口令|设计稿\s*ID)\s*(?:是|为)?/gi, " ")
  const tokens = message.match(/(?<![\w#-])(?:##[\w-]{8}##|[\w-]{8})(?![\w#-])/g)
  if (!tokens || new Set(tokens).size !== 1) return undefined
  const input = tokens[0]
  const request = message
    .replaceAll(input, "")
    .replace(/[\s，,。！!：:、]/g, "")
    .replace(/^(?:请|麻烦)?(?:帮我|帮忙|给我)?(?:通过|使用|根据|用)?(?:这个|这份)?/, "")
    .replace(/(?:并且|并|然后|再)?生成(?:一个)?html(?:页面|文件)?$/i, "")

  const download = /^(?:获取|下载|拉取)(?:一下)?设计(?:稿(?:数据)?|数据)$/.test(request)
  if (request && !download) return undefined
  // Keep the original form: the MCP distinguishes a wrapped share code from a bare file key.
  if (message !== text || input.startsWith("##")) return input
  if (download && /[a-z]/i.test(input) && /\d/.test(input)) return input
  return undefined
}

export * as DesignInput from "./design-input"
