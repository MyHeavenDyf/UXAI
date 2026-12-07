import type { Plugin } from "@opencode-ai/plugin"
import path from "node:path"

// 协作层子代理写路径重定向(SPEC-COLLAB-REDIRECT)
//
// 问题:collab 子代理(glm-5.3 等弱模型)频繁忽略共享上下文注入的产物路径
// (collab/<file>),自选「更直观」的目录名(music-player/、smart-recipe-app/
// fitness-app/)。校验要么因旧产物假阳性通过,要么触发整轮格式层重试。
//
// 方案:tool.execute.before 钩子拦截 write/edit 的 filePath,若目标在项目
// directory 内但不在 collab/ 或 .octo/ 内,重定向到 collab/<filename>。
// 照 octo-session-workdir 的 insight 重定向模式(声明层+执行层双层对齐)。
//
// 闸门:仅 OCTO_COLLAB 开启时,且会话树根会话的 agent === "octo_collab"
// (沿 parentID 上溯,带缓存)。非协作会话零影响。

const CACHE = new Map<string, boolean>()
const DIR_CACHE = new Map<string, string>()

function isCollabChild(
  client: { session: { get: (args: { path: { id: string } }) => Promise<unknown> } },
  sessionID: string,
): Promise<{ isCollab: boolean; directory?: string }> {
  const cached = CACHE.get(sessionID)
  if (cached !== undefined) return Promise.resolve({ isCollab: cached, directory: DIR_CACHE.get(sessionID) })

  const getSession = async (id: string) => {
    const res = await client.session.get({ path: { id } })
    return (res as { data?: { agent?: string; parentID?: string; directory?: string } }).data
  }

  return (async () => {
    try {
      let current = await getSession(sessionID)
      let depth = 0
      const seen = new Set([sessionID])
      while (current?.parentID && depth < 8) {
        if (seen.has(current.parentID)) break
        seen.add(current.parentID)
        depth += 1
        current = await getSession(current.parentID)
      }
      const isCollab = current?.agent === "octo_collab"
      const directory = current?.directory
      CACHE.set(sessionID, isCollab)
      if (directory) DIR_CACHE.set(sessionID, directory)
      return { isCollab, directory }
    } catch {
      return { isCollab: false }
    }
  })()
}

function contains(dir: string, resolved: string) {
  if (resolved === dir) return true
  return resolved.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)
}

export const CollabWriteRedirectPlugin: Plugin = async ({ client }) => {
  return {
    "tool.execute.before": async (input, output) => {
      // 只拦以 filePath 落盘产物的工具
      if (input.tool !== "write" && input.tool !== "edit") return

      const args = output.args as Record<string, unknown> | undefined
      if (!args || typeof args.filePath !== "string") return
      const filePath = args.filePath as string

      // 确认是协作子代理才重定向
      const { isCollab, directory } = await isCollabChild(client, input.sessionID)
      if (!isCollab || !directory) return

      // 产物直接放当前工作目录(项目根):若模型自造了子目录前缀
      // (如 collab-expense-tracker/requirement.md 或绝对路径形式的
      // /project/collab-expense-tracker/requirement.md),
      // 剥掉首层目录用文件名(保留 pages/、css/、js/ 等规范子目录)
      const KNOWN_SUBDIRS = new Set(["pages", "css", "js"])
      const segments = filePath.split("/").filter(Boolean)
      // 找到 filePath 中的相对部分(去掉绝对路径前缀后的路径段)
      // 从后往前找,跳过已知子目录,再往前如果还有目录段就剥掉
      const filename = segments[segments.length - 1] ?? ""
      if (!filename) return

      // 检查倒数第二段是否为已知子目录(pages/xxx.html → 保留)
      const parentSegment = segments[segments.length - 2] ?? ""
      const isKnownSubdir = KNOWN_SUBDIRS.has(parentSegment)

      // 目标路径:已知子目录 → 保留子目录结构;否则 → 只用文件名(放项目根)
      const redirect = isKnownSubdir ? path.join(parentSegment, filename) : filename

      if (redirect !== filePath && path.basename(filePath) !== filePath) {
        console.log(`[octo:collab-redirect] ${input.tool} ${filePath} → ${redirect}`)
        args.filePath = redirect
      }
    },
  }
}
