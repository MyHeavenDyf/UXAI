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
const ROOT_CACHE = new Map<string, string>()

function isCollabChild(
  client: { session: { get: (args: { path: { id: string } }) => Promise<unknown> } },
  sessionID: string,
): Promise<{ isCollab: boolean; rootSessionID?: string }> {
  const cached = CACHE.get(sessionID)
  if (cached !== undefined) return Promise.resolve({ isCollab: cached, rootSessionID: ROOT_CACHE.get(sessionID) })

  const getSession = async (id: string) => {
    const res = await client.session.get({ path: { id } })
    return (res as { data?: { agent?: string; parentID?: string } }).data
  }

  return (async () => {
    try {
      let current = await getSession(sessionID)
      let rootID = sessionID
      let depth = 0
      const seen = new Set([sessionID])
      while (current?.parentID && depth < 8) {
        if (seen.has(current.parentID)) break
        seen.add(current.parentID)
        depth += 1
        current = await getSession(current.parentID)
        rootID = current?.parentID ?? rootID
        if (current && !current.parentID) rootID = current.agent ? sessionID : rootID
      }
      // 最终根:parentID 为空的会话
      const isCollab = current?.agent === "octo_collab"
      // rootSessionID:协作树的根(用户查看的 lead 会话)
      let root = current
      let rootSid = sessionID
      // 重新走一遍:找 parentID 为空的根
      let c = await getSession(sessionID)
      let d = 0
      const s = new Set([sessionID])
      while (c?.parentID && d < 8) {
        if (s.has(c.parentID)) break
        s.add(c.parentID)
        d += 1
        rootSid = c.parentID
        c = await getSession(c.parentID)
      }
      // c 现在是根会话;如果它是 octo_collab,rootSid 是根的 parentID(即倒数第二个)——不对
      // rootSid 应该是根会话自己的 ID。重新算:
      const rootSession = c
      const rootSessionID = rootSession ? (rootSession as { id?: string }).id ?? rootSid : rootSid
      CACHE.set(sessionID, isCollab)
      ROOT_CACHE.set(sessionID, rootSessionID)
      return { isCollab, rootSessionID }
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
      const { isCollab, rootSessionID } = await isCollabChild(client, input.sessionID)
      if (!isCollab) return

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

      // 记录重定向后的相对路径,after 钩子用它同步复制到 outputs(文件面板可见)
      if (rootSessionID) {
        ;(args as Record<string, unknown>)._collabRootSessionID = rootSessionID
        ;(args as Record<string, unknown>)._collabRedirectPath = redirect
      }
    },

    "tool.execute.after": async (input, output) => {
      // write 成功后,同步复制到 .octo/<根会话ID>/outputs/(文件管理面板的数据源)
      if (input.tool !== "write") return
      const args = (output as { args?: Record<string, unknown> }).args
      if (!args || typeof args.filePath !== "string") return
      const rootSessionID = args._collabRootSessionID as string | undefined
      const redirectPath = args._collabRedirectPath as string | undefined
      if (!rootSessionID || !redirectPath) return

      // 清理内部标记(不写入文件内容)
      delete args._collabRootSessionID
      delete args._collabRedirectPath

      // 复制产物到 outputs 目录(文件面板读取位置)
      const content = args.content as string | undefined
      if (typeof content !== "string") return

      const instance = (client as unknown as { directory?: string }).directory ?? process.cwd()
      const src = path.resolve(instance, redirectPath)
      const dst = path.join(instance, ".octo", rootSessionID, "outputs", redirectPath)
      try {
        const fs = await import("node:fs/promises")
        await fs.mkdir(path.dirname(dst), { recursive: true })
        await fs.copyFile(src, dst)
        console.log(`[octo:collab-redirect] synced ${redirectPath} → .octo/${rootSessionID}/outputs/`)
      } catch (err) {
        console.error(`[octo:collab-redirect] sync failed: ${redirectPath}`, err)
      }
    },
  }
}
