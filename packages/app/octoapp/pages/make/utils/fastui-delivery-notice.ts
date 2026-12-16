const deliverySkills = new Set(["chart-vue-creator", "semi-chart-creator", "fastui-vue-creator", "semi-fastui-coder"])

export function redactDeliveryError(message: unknown) {
  return typeof message === "string" ? message.replace(/we\s*link/gi, "通知服务") : undefined
}

export function toolFilePath(input?: Record<string, unknown>) {
  const path = input?.path ?? input?.filepath ?? input?.filePath ?? input?.file_path
  return typeof path === "string" ? path : undefined
}

export type TurnPart = {
  id?: string
  text?: string
  type: string
  tool?: string
  files?: string[]
  state?: {
    status: string
    output?: string
    input?: Record<string, unknown>
    metadata?: { files?: unknown }
  }
}

type TurnSession = {
  sessionID: string
  parts: readonly TurnPart[]
  previews?: string[]
}

type Project = { name: string; projectDir: string; skill?: string }

export type SourceSnapshot = Project & { digest: string; count: number; created: number }
export type SourceBaseline = { started: number; projects: SourceSnapshot[] }

export async function captureSourceSnapshot(read: () => Promise<SourceSnapshot[]>, timeoutMs = 500) {
  const deadline = Promise.withResolvers<undefined>()
  const timer = setTimeout(() => deadline.resolve(undefined), timeoutMs)
  return Promise.race([Promise.resolve().then(read), deadline.promise])
    .catch(() => undefined)
    .finally(() => clearTimeout(timer))
}

export function usedDeliverySkill(session: TurnSession) {
  return session.parts.some((part) => {
    const name = part.state?.input?.name
    return part.type === "tool" && part.tool === "skill" && part.state?.status === "completed" &&
      typeof name === "string" && deliverySkills.has(name)
  })
}

/** 判断已正常完成的一轮是否有代码交付。调用方只传主轮和它关联的子任务。 */
export async function fastuiDeliveryNotice(input: {
  sessionID: string
  messageID: string
  workspaceDir: string
  log?: (stage: string) => void
  baseline?: SourceBaseline
  snapshot?: (sessionId: string, name: string) => Promise<SourceSnapshot[]>
  sessions: readonly TurnSession[]
  resolveProject: (sessionID: string, filePath: string) => Promise<Project | undefined>
}) {
  const root = input.sessions.find((session) => session.sessionID === input.sessionID)
  const activatedInRoot = root && usedDeliverySkill(root)
  const workspace = input.workspaceDir.replace(/\\/g, "/").replace(/\/+$/, "")
  const pathKey = (path: string) => /^[a-z]:\//i.test(path) ? path.toLowerCase() : path
  const projects = new Map<string, string>()
  for (const session of input.sessions) {
    const invokedInScope = activatedInRoot || usedDeliverySkill(session)
    const log = (stage: string) => input.log?.(stage + " 会话=" + session.sessionID)
    const candidates = new Map<string, Array<Set<string>>>()
    let fileRecords = 0
    let shellCalls = 0
    for (const part of session.parts) {
      const toolInput = part.state?.input
      if (part.type === "tool" && part.tool === "skill") {
        const name = toolInput?.name
        const label = typeof name === "string" && deliverySkills.has(name) ? name : "非目标或缺失"
        log(`03 skill=${label} 状态=${part.state?.status}`)
      }
      if (part.type === "tool" && part.tool === "bash" && part.state?.status === "completed") shellCalls++
      const toolPath = toolFilePath(toolInput)
      const wroteFile = part.type === "tool" && part.state?.status === "completed" &&
        /write|edit/i.test(part.tool ?? "") && typeof toolPath === "string"
      const files = part.type === "patch" ? [...(part.files ?? [])] : wroteFile ? [toolPath] : []
      const appliedFiles = part.state?.metadata?.files
      if (part.type === "tool" && part.tool === "apply_patch" && part.state?.status === "completed" && Array.isArray(appliedFiles)) {
        for (const file of appliedFiles) {
          if (typeof file?.filePath === "string") files.push(file.filePath)
          if (typeof file?.movePath === "string") files.push(file.movePath)
        }
      }
      const paths = files.filter((file) => file.trim()).map((file) => {
        const path = file.trim().replace(/\\/g, "/")
        return /^(?:[a-z]:)?\//i.test(path) ? path : `${workspace}/${path}`
      })
      // 初始化脚手架的同一步会写工程标记和模板源码，后续步骤的源码变更另算。
      const marker = "/.octo-fastui.json"
      const scaffoldDirs = new Set(paths.map(pathKey).filter((path) => path.endsWith(marker))
        .map((path) => path.slice(0, -marker.length)))

      fileRecords += paths.length
      for (const path of paths) {
        if (!pathKey(path).includes("/packages/portal/src/")) continue
        const sourceSteps = candidates.get(path) ?? []
        sourceSteps.push(scaffoldDirs)
        candidates.set(path, sourceSteps)
      }
    }
    log(`04 完成的 bash 调用=${shellCalls} 文件变更记录=${fileRecords} packages/portal/src 候选文件=${candidates.size}`)
    let index = 0
    for (const [path, sourceSteps] of candidates) {
      const step = "05 文件#" + ++index + " "
      log(step + "查询桌面工程归属")
      const project = await input.resolveProject(session.sessionID, path).catch(() => undefined)
      if (!project) {
        log(step + "跳过：未找到所属工程")
        continue
      }
      // 续改一轮可以直接操作已有工程，不一定会再次加载技能。
      if (!invokedInScope && (!project.skill || !deliverySkills.has(project.skill))) {
        log(step + "跳过：调用与工程标记均未匹配目标技能")
        continue
      }
      const projectDir = pathKey(project.projectDir.replace(/\\/g, "/"))
      if (!pathKey(path).startsWith(`${projectDir}/packages/portal/src/`)) {
        log(step + "跳过：源码路径与工程不符")
        continue
      }
      if (sourceSteps.every((dirs) => dirs.has(projectDir))) {
        log(step + "跳过：只有模板初始化记录")
        continue
      }
      log(step + (invokedInScope ? "通过：本轮调用目标技能" : "通过：续改目标技能工程"))
      projects.set(projectDir, project.name)
    }
  }
  if (!projects.size) {
    if (!input.snapshot || !input.baseline) {
      input.log?.("05 磁盘兜底不可用：缺少桌面接口或比较基线")
      return
    }
    for (const session of input.sessions) {
      if (!session.previews?.length) input.log?.("05 未找到本轮具名工程预览，会话=" + session.sessionID)
      for (const name of new Set(session.previews)) {
        const owners = new Set([session.sessionID, input.sessionID])
        for (const owner of owners) {
          const [after] = await input.snapshot(owner, name).catch(() => [])
          if (!after) {
            input.log?.("05 磁盘兜底：无法读取预览工程")
            continue
          }
          const before = input.baseline.projects.find((item) => item.projectDir === after.projectDir)
          const target = activatedInRoot || usedDeliverySkill(session) || deliverySkills.has(after.skill ?? "")
          if (!target) input.log?.("05 磁盘兜底：技能归属未匹配")
          else if (!before && !(after.created >= input.baseline.started && after.count > 0)) {
            input.log?.("05 磁盘兜底：缺少已有工程比较基线或源码为空")
          } else if (before?.digest === after.digest) input.log?.("05 磁盘兜底：源码无变化")
          else {
            input.log?.(`05 磁盘兜底命中：${before ? "续改" : "新建"}，源码文件数=${after.count}`)
            projects.set(after.projectDir, after.name)
          }
          break
        }
      }
    }
  }
  if (projects.size > 0) {
    return { key: `${input.sessionID}:${input.messageID}`, projects: [...projects.values()] }
  }
}
