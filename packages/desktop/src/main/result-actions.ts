// 通用能力：结果页外部动作。按配置在 Make 结果页的操作栏上显示按钮，点了弹出平台网页（内嵌页），
// 网页向宿主要当前原型（单文件 HTML，本地样式表已内联）自行处理——例如设计系统平台的「导入 Pixso」。不含业务逻辑。
//
// 配置：<配置目录>/result-actions.json，或环境变量 OCTO_RESULT_ACTIONS（同样的 JSON，优先）：
//   { "actions": [ {
//       "id": "pixso-import",                                 动作名
//       "label": "导入 Pixso", "tooltip": "导入 Pixso（带设计组件）",
//       "url": "https://ds.intra/ds/?view=pixso-import",       弹出的网页
//       "types": ["html"],                                     哪些结果类型显示（缺省 html）
//       "match": "data-pixso-node-id=",                        结果内容里包含这段（正则）才显示（可选）
//       "width": 420, "height": 600                            弹窗大小（可选）
//   } ] }
import log from "electron-log/main.js"
import { existsSync, readFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { octoConfigDir } from "./storage"

export type ResultAction = { id: string; label: string; tooltip?: string; url: string; types?: string[]; match?: string; width?: number; height?: number }

export function resultActions(configDir = octoConfigDir()): ResultAction[] {
  try {
    const file = join(configDir, "result-actions.json")
    const raw = process.env.OCTO_RESULT_ACTIONS ?? (existsSync(file) ? readFileSync(file, "utf8") : "")
    if (!raw.trim()) return []
    const list = (JSON.parse(raw) as { actions?: ResultAction[] }).actions ?? []
    return list.filter((a) => a && typeof a.id === "string" && typeof a.label === "string" && /^https?:\/\//.test(a.url ?? ""))
  } catch (err) {
    log.warn("result actions: bad config", err)
    return []
  }
}

/** 原型 HTML 内联成单文件：<link rel=stylesheet href=本地相对路径> 换成 <style>；外部地址、读不到的保留原样 */
export async function inlineHtml(htmlPath: string, read: (file: string) => Promise<string> = (f) => readFile(f, "utf8")) {
  if (!/\.html?$/i.test(htmlPath)) throw new Error("只支持 HTML 文件")
  const dir = dirname(resolve(htmlPath))
  const source = await read(resolve(htmlPath))
  const tags = [...source.matchAll(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi)].map((m) => m[0])
  const parts = await Promise.all(
    tags.map(async (tag) => {
      const href = tag.match(/href=["']([^"']+)["']/i)?.[1]
      if (!href || /^(?:[a-z]+:)?\/\//i.test(href) || /^data:/i.test(href)) return tag
      const css = await read(resolve(dir, decodeURI(href.split(/[?#]/)[0]))).catch(() => "")
      return css ? `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>` : tag
    }),
  )
  let i = 0
  return source.replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, () => parts[i++])
}
