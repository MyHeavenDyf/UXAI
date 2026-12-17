// SPEC-DES-013:「评估 → DMG预审」直接触发 octo_critic。
// 本文件只放不依赖界面的部分(快照路径与相对引用、发起参数、卡片状态判定、恢复过滤),便于单测;
// 接线在 make/index.tsx,卡片在 components/critic-review-card.tsx。

/** 评审代理名(packages/opencode/src/agent/agent.ts) */
export const CRITIC_AGENT = "octo_critic"
/** 评审命令名:skill 文件夹名别名(command/index.ts 注册),内网文件夹名须保持不变 */
export const CRITIC_SKILL = "DMG预审"
/** 快照根目录名,与历史版本的 .history 同级 */
export const CRITIC_DIR = ".critic"

/** 写在命令文本 part 的 metadata.criticReview 上,供卡片显示与「重新评审」 */
export type CriticReviewMeta = {
  /** 原页面路径(重新评审时对它重新拍快照) */
  source: string
  /** 本次评审的快照页面路径 */
  snapshot: string
  skill: string
}

function sepOf(filePath: string) {
  return filePath.includes("\\") ? "\\" : "/"
}

function splitPath(filePath: string) {
  const sep = sepOf(filePath)
  const parts = filePath.split(/[/\\]/)
  const fileName = parts.pop() ?? ""
  return { sep, dir: parts.join(sep), fileName }
}

function stamp(ts: Date) {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}-${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}`
}

/** 快照位置:<页面目录>/.critic/<页面名>-<YYYYMMDD-HHmmss>/<原文件名> */
export function criticSnapshotPaths(filePath: string, now: Date) {
  const { sep, dir, fileName } = splitPath(filePath)
  const dot = fileName.lastIndexOf(".")
  const baseName = dot > 0 ? fileName.slice(0, dot) : fileName
  const snapshotDir = [dir, CRITIC_DIR, `${baseName}-${stamp(now)}`].join(sep)
  return { pageDir: dir, sep, fileName, snapshotDir, snapshotFile: snapshotDir + sep + fileName }
}

const REF_PATTERNS = [
  /\b(?:src|href|poster|data)\s*=\s*"([^"]*)"/gi,
  /\b(?:src|href|poster|data)\s*=\s*'([^']*)'/gi,
  /url\(\s*"([^"]*)"\s*\)/gi,
  /url\(\s*'([^']*)'\s*\)/gi,
  /url\(\s*([^"')\s][^)\s]*)\s*\)/gi,
]

/** 把相对引用规整成页面目录内的相对路径;越出页面目录(../)或不是本地相对路径时返回 null */
export function normalizeRelativeRef(raw: string): string | null {
  let ref = raw.trim()
  if (!ref) return null
  // 带协议(http: data: file: mailto: javascript: blob: 及 Windows 盘符 C:)、协议相对(//)、根路径(/)、锚点、模板占位
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("/") || ref.startsWith("\\") || ref.startsWith("#")) return null
  if (ref.includes("${") || ref.includes("{{")) return null
  ref = ref.split(/[?#]/)[0]
  try {
    ref = decodeURIComponent(ref)
  } catch {
    // 非法转义按原样处理
  }
  const out: string[] = []
  for (const seg of ref.split(/[/\\]/)) {
    if (!seg || seg === ".") continue
    if (seg === "..") {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(seg)
  }
  return out.length > 0 ? out.join("/") : null
}

/** 页面 HTML 里以相对路径引用、位于页面目录之内的本地资源(src / href / poster / data / CSS url()),去重 */
export function extractRelativeRefs(html: string): string[] {
  const refs = new Set<string>()
  for (const pattern of REF_PATTERNS) {
    for (const m of html.matchAll(pattern)) {
      const rel = normalizeRelativeRef(m[1] ?? "")
      if (rel) refs.add(rel)
    }
  }
  return [...refs]
}

type SnapshotApi = {
  copyFileTo?: (src: string, dest: string) => Promise<void>
  readFileBuffer?: (path: string, strict?: boolean) => Promise<ArrayBuffer | null>
  fileExists?: (path: string) => Promise<boolean>
}

export type CriticSnapshot = {
  snapshotDir: string
  snapshotFile: string
  /** 一并拷过去的相对资源 */
  copied: string[]
  /** 页面引用了但不存在 / 拷贝失败的相对资源(副本里同样缺失,与原页面一致) */
  skipped: string[]
}

/**
 * 拍快照:拷被评审的 HTML,再按原相对路径拷它引用的页面目录内本地资源,保证副本渲染与原页面一致。
 * 不用 <base> 指回原目录:原型页常见 <a href="#">,加 base 后快检点击探测会跳走、产生误报。
 * HTML 本身拷贝失败时抛错(评审无从开始);单个资源失败只记录,不中断。
 */
export async function createCriticSnapshot(api: SnapshotApi, filePath: string, now = new Date()): Promise<CriticSnapshot> {
  if (!api.copyFileTo || !api.readFileBuffer) throw new Error("当前环境不支持页面快照")
  const paths = criticSnapshotPaths(filePath, now)
  await api.copyFileTo(filePath, paths.snapshotFile)
  const buffer = await api.readFileBuffer(filePath)
  const html = buffer ? new TextDecoder().decode(buffer) : ""
  const copied: string[] = []
  const skipped: string[] = []
  for (const rel of extractRelativeRefs(html)) {
    const native = rel.split("/").join(paths.sep)
    const src = paths.pageDir + paths.sep + native
    try {
      if (api.fileExists && !(await api.fileExists(src))) {
        skipped.push(rel)
        continue
      }
      await api.copyFileTo(src, paths.snapshotDir + paths.sep + native)
      copied.push(rel)
    } catch {
      skipped.push(rel)
    }
  }
  return { snapshotDir: paths.snapshotDir, snapshotFile: paths.snapshotFile, copied, skipped }
}

/** 命令参数:沿用按钮原先发给模型的说法(skill 以此为输入调过),路径换成快照 */
export function criticCommandArguments(snapshot: { snapshotDir: string; snapshotFile: string }) {
  const file = snapshot.snapshotFile.replace(/\\/g, "/")
  const dir = snapshot.snapshotDir.replace(/\\/g, "/")
  return `评估下这个页面: ${file}, 评估结果保存到目录: ${dir}/`
}

// ── 恢复:打开对话时找回本对话的评审子会话 ─────────────────────────────────

type ChildSession = { id: string; parentID?: string; agent?: string; time?: { created?: number; archived?: number } }

export function selectCriticChildren<T extends ChildSession>(sessionID: string, children: readonly T[] | undefined): T[] {
  return (children ?? [])
    .filter((c) => !!c?.id && c.parentID === sessionID && c.agent === CRITIC_AGENT && !c.time?.archived)
    .sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0))
}

// ── 卡片状态判定(只看 critic 会话自身) ───────────────────────────────────

type MessageLike = {
  id: string
  role: string
  time: { created: number; completed?: number }
  error?: { name?: string; data?: { message?: string } } | null
}
type PartLike = { type: string; text?: string; synthetic?: boolean; metadata?: Record<string, unknown> }

export type CriticState =
  | { kind: "running" }
  | { kind: "done"; summary: string }
  | { kind: "failed"; reason: string; aborted: boolean }

const ARTIFACT_BLOCK = /<artifact\b[\s\S]*?(?:<\/artifact>|\/>)/gi

/** critic 回复里的最后一句(去掉 artifact 块),作为卡片上的结论 / 未完成原因 */
export function criticLastSentence(texts: string[]): string {
  for (let i = texts.length - 1; i >= 0; i--) {
    const lines = texts[i]
      .replace(ARTIFACT_BLOCK, "")
      .split("\n")
      .map((l) => l.replace(/^[#>*\-\s]+/, "").trim())
      .filter(Boolean)
    const last = lines.at(-1)
    if (last) return last.length > 120 ? last.slice(0, 120) + "…" : last
  }
  return ""
}

export function deriveCriticState(input: {
  /** critic 会话的 busy / retry / idle */
  status?: string
  /** 本端刚发起、命令请求尚未返回 */
  starting?: boolean
  /** 发起失败的错误信息(命令请求直接报错时) */
  startError?: string
  messages: readonly MessageLike[]
  parts: (messageID: string) => readonly PartLike[] | undefined
}): CriticState {
  if (input.status === "busy" || input.status === "retry" || input.starting) return { kind: "running" }
  const assistants = input.messages.filter((m) => m.role === "assistant")
  const last = assistants.at(-1)
  if (!last) {
    return { kind: "failed", reason: input.startError || "评审未能开始", aborted: false }
  }
  if (last.error) {
    if (last.error.name === "MessageAbortedError") return { kind: "failed", reason: "已中止", aborted: true }
    return { kind: "failed", reason: last.error.data?.message || last.error.name || "评审出错", aborted: false }
  }
  const texts: string[] = []
  for (const m of assistants) {
    for (const p of input.parts(m.id) ?? []) {
      if (p.type === "text" && !p.synthetic && p.text?.trim()) texts.push(p.text)
    }
  }
  const sentence = criticLastSentence(texts)
  if (typeof last.time.completed !== "number") {
    return { kind: "failed", reason: "评审已中断", aborted: false }
  }
  const hasReport = texts.some((t) => /<artifact\b/i.test(t))
  if (hasReport) return { kind: "done", summary: sentence }
  return { kind: "failed", reason: sentence || "评审结束，但未生成报告", aborted: false }
}

/** 从 critic 会话第一条用户消息的 parts 里读评审元数据 */
export function readCriticMeta(parts: readonly PartLike[] | undefined): CriticReviewMeta | undefined {
  for (const p of parts ?? []) {
    const meta = p.metadata?.criticReview as Partial<CriticReviewMeta> | undefined
    if (meta?.source && meta.snapshot) return { source: meta.source, snapshot: meta.snapshot, skill: meta.skill ?? CRITIC_SKILL }
  }
  return undefined
}

export function fileNameOf(filePath: string) {
  return filePath.split(/[/\\]/).pop() ?? filePath
}
