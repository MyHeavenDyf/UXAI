// Each phrase must describe a step already satisfied by the original design preview.
// Never consume free-form text here: leftover instructions need the normal agent loop.
const download = /^(?:获取|下载|拉取|导入)(?:一下|下)?(?:这个|这份)?设计(?:稿(?:数据)?|数据)/
const convert = /^(?:并且|并|然后|再)?(?:直接)?(?:按(?:照)?(?:原稿|设计稿|原图))?(?:原样)?(?:生成|转为|转成|转换为|转换成|还原为|还原成)(?:一个|一份)?html(?:页面|文件)?/i
const preview = /^(?:并且|并|然后|再)?(?:直接)?(?:在?右侧)?(?:打开)?预览(?:一下)?(?:设计稿|原稿|页面|html(?:页面|文件)?)?$/i

export function detect(text: string): string | undefined {
  const message = text.replace(/(?:传送口令|分享口令|设计稿口令|设计稿\s*ID)\s*(?:是|为)?/gi, " ")
  const tokens = message.match(/(?<![\w#-])(?:##[\w-]{8}##|[\w-]{8})(?![\w#-])/g)
  if (!tokens || new Set(tokens).size !== 1) return undefined
  const input = tokens[0]
  const request = message
    .replaceAll(input, "")
    .replace(/[\s，,。！!：:、;；]/g, "")
    .replace(/\.$/, "")
    .replace(/^(?:请|麻烦)?(?:帮我|帮忙|给我)?(?:先)?(?:通过|使用|根据|用)?(?:这个|这份)?/, "")
  const explicit = message !== text || input.startsWith("##")
  if (!explicit) {
    // A bare alphanumeric ID needs a design-specific verb. "AbCd1234 生成 HTML"
    // by itself could refer to an existing project artifact.
    if (!/[a-z]/i.test(input) || !/\d/.test(input)) return undefined
    if (!download.test(request) && !/^预览(?:一下)?设计稿$/.test(request)) return undefined
  }
  const action = request.replace(download, "").replace(/^(?:下载|获取)(?=$|并|然后|再)/, "")
  const tail = action.replace(convert, "")
  // Keep the original form: the MCP distinguishes a wrapped share code from a bare file key.
  return !tail || preview.test(tail) ? input : undefined
}

export function isResourceLibrary(value: unknown) {
  if (typeof value !== "string") return false
  const name = value.toLowerCase().replace(/[-_\s]/g, "")
  return name === "octoagentdesignresourcelibrary" || name === "resourcelibrary"
}

export * as DesignInput from "./design-input"
