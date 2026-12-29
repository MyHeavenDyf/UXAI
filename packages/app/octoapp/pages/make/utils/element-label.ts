// 语义名推导：hover 标签 / 上下文工具条 / 图层树 / 撤销 toast 共用的「元素叫什么」规则。
// ★ 优先级表与 bridge（packages/core/src/bridge-scripts/model-edit-bridge.ts 的 me_buildTarget
// 内 label 字段）保持一致——bridge 内是同逻辑的 JS 内联版（bridge 无法 import 本文件），
// 改这里必须同步改 bridge。

export type LabelSource = {
  /** 元素属性字典（computed/attributes 的子集，含 data-name/data-od-label/aria-label/alt/title） */
  attributes?: Record<string, string>
  /** 元素文本内容（已截断） */
  text?: string
  /** 小写标签名，如 "button" */
  tagName?: string
  /** 桥接判定的元素类型（text/link/image/container/mixed），用于标签名兜底措辞 */
  elementKind?: string
}

/** 标签名兜底表：无任何语义信息时的「这是什么」 */
const TAG_LABELS: Record<string, string> = {
  a: "链接",
  img: "图片",
  svg: "图标",
  button: "按钮",
  input: "输入框",
  select: "下拉框",
  h1: "标题",
  h2: "标题",
  h3: "标题",
  h4: "标题",
  h5: "标题",
  h6: "标题",
  p: "段落",
  span: "文本",
  li: "列表项",
  ul: "列表",
  ol: "列表",
  table: "表格",
  video: "视频",
  audio: "音频",
  canvas: "画布",
  form: "表单",
  nav: "导航",
  header: "页头",
  footer: "页脚",
  section: "区块",
  article: "文章",
  aside: "侧栏",
  label: "标签",
}

const MAX_TEXT_LEN = 12

/** 文本 → 标签：截断到 12 字，去掉换行与首尾空白 */
export function textToLabel(text: string | undefined): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim()
  if (!clean) return ""
  return clean.length > MAX_TEXT_LEN ? clean.slice(0, MAX_TEXT_LEN) + "…" : clean
}

/** 显式命名截断：20 字 + 省略号 */
function clipExplicit(value: string): string {
  const t = value.trim()
  return t.length > 20 ? t.slice(0, 20) + "…" : t
}

/** 语义名推导主入口（父窗口 TS 版） */
export function deriveElementLabel(source: LabelSource): string {
  const a = source.attributes ?? {}
  // 1. 显式语义属性（生成器写的 data-name 最高优先）
  const named = a["data-name"] ?? a["data-od-label"] ?? a["aria-label"] ?? a["title"]
  if (named && named.trim()) return clipExplicit(named)
  // 2. 图片 alt
  const alt = a["alt"]
  if (alt && alt.trim()) return clipExplicit(alt)
  // 3. 文本内容截断（对 text/mixed 元素最有意义）
  const fromText = textToLabel(source.text)
  if (fromText) return fromText
  // 4. 标签名兜底
  const tag = (source.tagName ?? "").toLowerCase()
  if (TAG_LABELS[tag]) return TAG_LABELS[tag]
  if (tag) return `<${tag}>`
  return "元素"
}

/** 语义路径：祖先链 label 用 " · " 连接，最多取 3 层（评论/节点引用的 path 字段） */
export function joinElementPath(labels: string[]): string {
  return labels.filter(Boolean).slice(-3).join(" · ")
}
