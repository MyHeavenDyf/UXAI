import { NamedError } from "@opencode-ai/core/util/error"
import matter from "gray-matter"
import { z } from "zod"
import { Filesystem } from "@/util/filesystem"

export const FILE_REGEX = /(?<![\w`])@("(?:[^"\\\r\n]|\\["\\bfnrt/]|\\u[\da-fA-F]{4})*"|\.?[^"\s`,.]+(?:\.[^"\s`,.]+)*)/g
export const SHELL_REGEX = /!`([^`]+)`/g

export function files(template: string) {
  return Array.from(template.matchAll(FILE_REGEX))
}

export function shell(template: string) {
  return Array.from(template.matchAll(SHELL_REGEX))
}

// other coding agents like claude code allow invalid yaml in their
// frontmatter, we need to fallback to a more permissive parser for those cases
export function fallbackSanitization(content: string): string {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return content

  const frontmatter = match[1]
  const lines = frontmatter.split(/\r?\n/)
  const result: string[] = []

  for (const line of lines) {
    // skip comments and empty lines
    if (line.trim().startsWith("#") || line.trim() === "") {
      result.push(line)
      continue
    }

    // skip lines that are continuations (indented)
    if (line.match(/^\s+/)) {
      result.push(line)
      continue
    }

    // match key: value pattern
    const kvMatch = line.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$/)
    if (!kvMatch) {
      result.push(line)
      continue
    }

    const key = kvMatch[1]
    const value = kvMatch[2].trim()

    // skip if value is empty, already quoted, or uses block scalar
    if (value === "" || value === ">" || value === "|" || value.startsWith('"') || value.startsWith("'")) {
      result.push(line)
      continue
    }

    // if value contains a colon, convert to block scalar
    if (value.includes(":")) {
      result.push(`${key}: |-`)
      result.push(`  ${value}`)
      continue
    }

    result.push(line)
  }

  const processed = result.join("\n")
  return content.replace(frontmatter, () => processed)
}

// matter 解析结果缓存:慢机(2026-12-21 用户机,AV 拦截每次文件操作)实测
// 156 个 command/skill .md 全量重建 18.6s,其中 YAML 解析段冻结主线程 4.4s
// (stall.stacks DURING=readPlainScalar/composeNode/readBlockMapping);而
// Command.refresh(invalidateAll) 在 skill 变化时即触发全量重建。mtime+size
// 命中即跳过读+解析——重建只剩异步 stat,主线程不再冻结。命中返回浅克隆,
// 防调用方改写污染缓存;解析失败不缓存。
const PARSE_CACHE_LIMIT = 4096
const parseCache = new Map<string, { mtimeMs: number; size: number; md: ReturnType<typeof matter> }>()

function parseFrontmatter(template: string, filePath: string) {
  try {
    return matter(template)
  } catch {
    try {
      return matter(fallbackSanitization(template))
    } catch (err) {
      throw new FrontmatterError(
        {
          path: filePath,
          message: `${filePath}: Failed to parse YAML frontmatter: ${err instanceof Error ? err.message : String(err)}`,
        },
        { cause: err },
      )
    }
  }
}

export async function parse(filePath: string) {
  const stats = await Filesystem.statAsync(filePath)
  const mtimeMs = stats ? Number(stats.mtimeMs) : 0
  const size = stats ? Number(stats.size) : 0
  const hit = stats ? parseCache.get(filePath) : undefined
  if (hit && stats && hit.mtimeMs === mtimeMs && hit.size === size) {
    // structuredClone:嵌套结构(tools/permissions 等)与缓存共享引用的话,
    // 调用方改写嵌套值会污染缓存;YAML frontmatter 恒为 JSON 兼容数据
    return { ...hit.md, data: structuredClone(hit.md.data) }
  }
  const md = parseFrontmatter(await Filesystem.readText(filePath), filePath)
  if (stats) {
    if (parseCache.size >= PARSE_CACHE_LIMIT) {
      for (const key of Array.from(parseCache.keys()).slice(0, 1024)) parseCache.delete(key)
    }
    parseCache.set(filePath, { mtimeMs, size, md })
  }
  return { ...md, data: structuredClone(md.data) }
}

export const FrontmatterError = NamedError.create(
  "ConfigFrontmatterError",
  z.object({
    path: z.string(),
    message: z.string(),
  }),
)

export * as ConfigMarkdown from "./markdown"
