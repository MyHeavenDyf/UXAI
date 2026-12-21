/**
 * Resolve and validate the directory used for a first message. The returned
 * target is captured before session creation so later project switches cannot
 * retarget the session or its artifacts.
 */
export type ConversationSendTarget = {
  directory: string
  projectId?: string
  groupId?: string
  draftId?: string
}

export type ConversationSendTargetInput = {
  target?: {
    directory?: string
    projectId?: string
    groupId?: string
    draftId?: string
    explicit?: boolean
  }
  currentDirectory: string
  projectByPath: (path: string) => { id: string } | undefined
  probeProject: (id: string) => Promise<{ available: boolean; reason?: string }>
  /** Whether the project index has hydrated. When true, an explicit target must resolve. */
  hasProjectIndex?: boolean
}

export type ConversationSendTargetResult =
  | { ok: true; target: ConversationSendTarget }
  | { ok: false; reason: string }

export async function resolveConversationSendTarget(
  input: ConversationSendTargetInput,
): Promise<ConversationSendTargetResult> {
  const directory = input.target?.directory ?? input.currentDirectory
  if (!directory) {
    return { ok: false, reason: "项目目录未就绪，请重新选择项目目录" }
  }
  if (input.target?.directory && input.currentDirectory !== input.target.directory) {
    return { ok: false, reason: "目标项目尚未切换完成，请稍后重试" }
  }
  const project = input.projectByPath(directory)
  const projectId = input.target?.projectId ?? project?.id
  if (input.target?.explicit && input.hasProjectIndex && !project) {
    return { ok: false, reason: "目标项目归属校验失败，请重新选择项目" }
  }
  if (input.target?.explicit && projectId) {
    if (!project || project.id !== projectId) {
      return { ok: false, reason: "目标项目归属校验失败，请重新选择项目" }
    }
    try {
      const probe = await input.probeProject(project.id)
      if (!probe.available) {
        return { ok: false, reason: probe.reason ?? "目标项目目录不可访问，请重新定位后再试" }
      }
    } catch {
      return { ok: false, reason: "无法确认目标项目目录是否可用" }
    }
  }
  return {
    ok: true,
    target: {
      directory,
      projectId,
      groupId: input.target?.groupId,
      draftId: input.target?.draftId,
    },
  }
}
