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

function isCollabChild(client: { session: { get: (args: { path: { id: string } }) => Promise<unknown> } }, sessionID: string): Promise<boolean> {
  const cached = CACHE.get(sessionID)
  if (cached !== undefined) return Promise.resolve(cached)

  const getSession = async (id: string) => {
    const res = await client.session.get({ path: { id } })
    return (res as { data?: { agent?: string; parentID?: string } }).data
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
      CACHE.set(sessionID, isCollab)
      return isCollab
    } catch {
      return false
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

      // 绝对路径原样尊重(用户/模型显式指定的位置不改)
      if (path.isAbsolute(filePath)) return

      // 相对路径:确认是协作子代理才重定向
      const isCollab = await isCollabChild(client, input.sessionID)
      if (!isCollab) return

      // 产物直接放当前工作目录(项目根):若模型自造了子目录前缀(如
      // music-player/requirement.md),剥掉首层目录用文件名(保留 pages/
      // 等规范要求的子目录)
      const segments = filePath.split("/")
      const KNOWN_SUBDIRS = new Set(["pages", "css", "js"])
      if (segments.length > 1 && !KNOWN_SUBDIRS.has(segments[0]!)) {
        const redirect = segments.slice(1).join("/")
        console.log(`[octo:collab-redirect] ${input.tool} ${filePath} → ${redirect}`)
        args.filePath = redirect
      }
    },
  }
}
