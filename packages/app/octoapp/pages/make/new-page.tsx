import type { GlobalSidebarDraftsGetResponse, SidebarProject } from "@opencode-ai/sdk/v2/client"
import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { useNavigate, useSearchParams } from "@solidjs/router"
import { encodeFilePath } from "@/context/file/path"
import { useGlobalSDK } from "@/context/global-sdk"
import { Identifier } from "@/utils/id"
import { useGlobalSidebar } from "@/context/global-sidebar"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { showOctoToast } from "./components/octo-toast"

function projectName(project: SidebarProject) {
  if (project.kind === "default") return project.displayName ?? "默认工作区"
  return project.displayName ?? project.path.split(/[\\/]/).filter(Boolean).at(-1) ?? project.id
}

function draftText(content: unknown) {
  if (typeof content === "string") return content
  if (content && typeof content === "object") {
    const value = content as { text?: unknown; prompt?: unknown }
    if (typeof value.text === "string") return value.text
    if (typeof value.prompt === "string") return value.prompt
  }
  return ""
}

type DraftAttachment = GlobalSidebarDraftsGetResponse["attachments"][number]

function errorText(error: unknown) {
  if (error && typeof error === "object" && "data" in error) {
    const data = (error as { data?: { message?: unknown } }).data
    if (typeof data?.message === "string") return data.message
  }
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown) {
  if (error && typeof error === "object" && "data" in error) {
    const data = (error as { data?: { code?: unknown } }).data
    if (typeof data?.code === "string") return data.code
  }
  return undefined
}

export function MakeV2NewPage(props: { scope?: "make" | "insight"; routeBase?: string; agent?: string } = {}) {
  const scope = () => props.scope ?? "make"
  const routeBase = () => props.routeBase ?? "/make"
  const agent = () => props.agent ?? (scope() === "insight" ? "octo_insight" : "octo_make")
  const sidebar = useGlobalSidebar()
  const globalSDK = useGlobalSDK()
  const layout = useLayout()
  const platform = usePlatform()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams<{ draft?: string; projectId?: string; groupId?: string }>()
  const [draftId] = createSignal(searchParams.draft ?? crypto.randomUUID())
  const [text, setText] = createSignal("")
  const [projectId, setProjectId] = createSignal<string | undefined>(searchParams.projectId)
  const [groupId, setGroupId] = createSignal<string | undefined>(searchParams.groupId)
  const [revision, setRevision] = createSignal<number>()
  const [loaded, setLoaded] = createSignal(!searchParams.draft)
  const [loading, setLoading] = createSignal(!!searchParams.draft)
  const [attachments, setAttachments] = createSignal<DraftAttachment[]>([])
  const [loadError, setLoadError] = createSignal<string>()
  const [abandoning, setAbandoning] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [saveError, setSaveError] = createSignal<string>()
  const [selectorOpen, setSelectorOpen] = createSignal(!searchParams.projectId)
  const [sending, setSending] = createSignal(false)
  const [sendError, setSendError] = createSignal<string>()
  const [submissionId, setSubmissionId] = createSignal<string>()
  const [firstMessageId, setFirstMessageId] = createSignal<string>()
  const [submittedText, setSubmittedText] = createSignal<string>()
  const [submittedFileParts, setSubmittedFileParts] = createSignal<
    Array<{ type: "file"; mime: string; filename: string; url: string }>
  >()
  const [lockedSessionId, setLockedSessionId] = createSignal<string>()
  const [busyProject, setBusyProject] = createSignal(false)
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let targetGeneration = 0
  let savingPromise: Promise<void> | undefined

  const boot = () => sidebar.bootstrap()
  const projects = () => {
    const current = boot()
    if (!current) return []
    const seen = new Set<string>()
    const all = [current.defaultProject, ...current.projects].filter((project): project is SidebarProject => {
      if (!project || seen.has(project.id)) return false
      seen.add(project.id)
      return true
    })
    const defaultProject = all.find((project) => project.kind === "default")
    const rest = all.filter((project) => project.id !== defaultProject?.id)
    const recent = sidebar.recentProjects()
    const recentSet = new Set(recent)
    const recentItems = recent
      .map((id) => rest.find((project) => project.id === id))
      .filter((project): project is SidebarProject => !!project)
    const otherItems = rest.filter((project) => !recentSet.has(project.id))
    return [...(defaultProject ? [defaultProject] : []), ...recentItems, ...otherItems]
  }
  const target = () => projects().find((project) => project.id === projectId())
  const targetGroup = () => (groupId() ? sidebar.groupSessions(groupId()!, scope())?.data?.group : undefined)
  const targetLabel = () => {
    const project = target()
    if (!project) return "选择工作位置"
    if (project.kind === "default") return scope() === "insight" ? "默认工作区" : `默认工作区 · 应用管理`
    const group = targetGroup()
    return group ? `${projectName(project)} / ${group.name}` : projectName(project)
  }
  const targetPath = () => {
    const project = target()
    if (!project) return ""
    return project.kind === "default" && scope() !== "insight" ? `${project.path} · 应用管理` : project.path
  }
  const canSend = () => !!target() && (!!text().trim() || !!attachments().length) && !sending() && !saving()
  const selectProject = (id: string) => {
    targetGeneration += 1
    setProjectId(id)
    setGroupId(undefined)
    setSelectorOpen(false)
    sidebar.markProjectRecent(id)
    scheduleSave()
  }
  const sendableAttachments = () => attachments().filter((attachment) => !!attachment.originalPath)
  const fileUrl = (attachment: DraftAttachment) => `file://${encodeFilePath(attachment.originalPath!)}`
  const fileParts = () =>
    sendableAttachments().map((attachment) => ({
      type: "file" as const,
      mime: attachment.mime ?? "application/octet-stream",
      filename: attachment.filename,
      url: fileUrl(attachment),
    }))

  async function persist(force = false) {
    while (savingPromise) {
      await savingPromise
    }
    if (!force && !text().trim() && !projectId() && !attachments().length && revision() === undefined) return
    setSaving(true)
    setSaveError(undefined)
    const promise = (async () => {
      try {
        const result = await sidebar.saveDraft(draftId(), {
          scope: scope(),
          projectId: projectId(),
          groupId: groupId(),
          content: {
            text: text(),
            files: sendableAttachments().map((attachment) => ({
              filename: attachment.filename,
              mime: attachment.mime ?? "application/octet-stream",
              url: fileUrl(attachment),
            })),
          },
          previewText: text().slice(0, 200) || attachments()[0]?.filename || "",
          baseRevision: revision(),
          nonEmpty: text().trim().length > 0 || attachments().length > 0,
        })
        setRevision(Number(result.revision))
      } catch (err) {
        setSaveError(errorText(err))
      } finally {
        setSaving(false)
        savingPromise = undefined
      }
    })()
    savingPromise = promise
    await promise
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      void persist()
    }, 500)
  }

  async function loadDraft(id: string) {
    setLoading(true)
    setLoadError(undefined)
    try {
      const draft = await sidebar.getDraft(id)
      setText(draftText(draft.content))
      setProjectId(draft.projectId ?? undefined)
      setGroupId(draft.groupId ?? undefined)
      setRevision(Number(draft.revision))
      setAttachments(draft.attachments ?? [])
      if (draft.sessionId) {
        navigate(`${routeBase()}/${draft.sessionId}`)
        return
      }
      if (draft.pendingSubmissionId) {
        setSubmissionId(draft.pendingSubmissionId)
        try {
          const submission = await sidebar.getSubmission(draft.pendingSubmissionId)
          setFirstMessageId(submission.firstMessageId ?? undefined)
          if (submission.sessionId) setLockedSessionId(submission.sessionId)
        } catch {
          setSaveError("待发送提交暂时无法对账")
        }
      }
    } catch (err) {
      setLoadError(errorText(err))
    } finally {
      setLoading(false)
      setLoaded(true)
    }
  }

  onMount(() => {
    const query = {
      draft: searchParams.draft ?? draftId(),
      projectId: projectId(),
      groupId: groupId(),
    }
    if (!searchParams.draft) setSearchParams(query)
    if (searchParams.draft) {
      void loadDraft(searchParams.draft)
      return
    }
    if (projectId()) void persist()
  })

  createEffect(() => {
    const id = groupId()
    if (id) void sidebar.loadGroupSessions(id, scope())
  })

  createEffect(() => {
    const id = projectId()
    if (!id) return
    sidebar.markProjectRecent(id)
    void sidebar.loadSummary(id, scope())
  })

  onCleanup(() => {
    if (saveTimer) clearTimeout(saveTimer)
  })

  async function addProject() {
    if (busyProject()) return
    const generation = targetGeneration
    if (!platform.openDirectoryPickerDialog) {
      showOctoToast({ title: "无法选择文件夹", description: "当前环境不支持目录选择", variant: "error" })
      return
    }
    setBusyProject(true)
    try {
      const result = await platform.openDirectoryPickerDialog({ title: "新建项目", multiple: false })
      if (typeof result !== "string" || !result) return
      const associated = await sidebar.associateProject(result)
      if (generation !== targetGeneration) return
      if (associated.status === "hidden") {
        showOctoToast({ title: "项目已移除", description: "请先在侧栏恢复该项目", variant: "error" })
        return
      }
      selectProject(associated.project.id)
    } catch (err) {
      showOctoToast({ title: "无法关联项目", description: errorText(err), variant: "error" })
    } finally {
      setBusyProject(false)
    }
  }

  async function addAttachments() {
    if (!platform.openFilePickerDialog) {
      showOctoToast({ title: "无法选择附件", description: "当前环境不支持文件选择", variant: "error" })
      return
    }
    const remaining = 5 - attachments().length
    if (remaining <= 0) {
      showOctoToast({ title: "附件数量已达上限", description: "最多 5 个附件", variant: "error" })
      return
    }
    try {
      const picked = await platform.openFilePickerDialog({ title: "添加附件", multiple: true })
      if (!picked) return
      const paths = (typeof picked === "string" ? [picked] : picked).slice(0, remaining)
      if (revision() === undefined) await persist(true)
      const added: DraftAttachment[] = []
      for (const filePath of paths) {
        try {
          added.push(await sidebar.addDraftAttachment(draftId(), { source: "local", path: filePath }))
        } catch (err) {
          showOctoToast({ title: "附件添加失败", description: errorText(err), variant: "error" })
        }
      }
      if (added.length) {
        setAttachments([...attachments(), ...added])
        await persist()
      }
    } catch (err) {
      showOctoToast({ title: "附件添加失败", description: errorText(err), variant: "error" })
    }
  }

  async function removeAttachment(id: string) {
    try {
      await sidebar.removeDraftAttachment(draftId(), id)
      setAttachments(attachments().filter((attachment) => attachment.id !== id))
      await persist()
    } catch (err) {
      showOctoToast({ title: "附件移除失败", description: errorText(err), variant: "error" })
    }
  }

  async function preserveDuringSend(
    sessionId: string,
    sentText: string,
    sentParts: Array<{ type: "file"; mime: string; filename: string; url: string }>,
    project: SidebarProject,
  ) {
    const latestText = text()
    const latestParts = fileParts()
    if (latestText === sentText && JSON.stringify(latestParts) === JSON.stringify(sentParts)) return
    while (savingPromise) await savingPromise
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = undefined
    }
    const files = latestParts.map((part) => ({
      filename: part.filename,
      mime: part.mime,
      url: part.url,
    }))
    const previewText = latestText.slice(0, 200) || sendableAttachments()[0]?.filename || ""
    const nonEmpty = latestText.trim().length > 0 || sendableAttachments().length > 0
    const currentDraft = await sidebar.getDraft(draftId()).catch(() => undefined)
    if (currentDraft?.pendingSubmissionId) {
      try {
        await sidebar.saveDraft(draftId(), {
          scope: scope(),
          projectId: project.id,
          groupId: groupId(),
          content: { text: latestText, files },
          previewText,
          baseRevision: Number(currentDraft.revision),
          nonEmpty,
        })
        return
      } catch (err) {
        if (errorCode(err) !== "DRAFT_REVISION_CONFLICT") throw err
      }
    }
    const list = await sidebar.listDrafts({
      scope: scope(),
      sessionId,
      includeEmpty: true,
      limit: 1,
    })
    const existing = list.items[0]
    const id = existing?.id ?? crypto.randomUUID()
    await sidebar.saveDraft(id, {
      scope: scope(),
      projectId: project.id,
      groupId: groupId(),
      sessionId,
      content: { text: latestText, files },
      previewText,
      baseRevision: existing ? Number(existing.revision) : undefined,
      nonEmpty,
    })
  }

  async function abandonPending() {
    const id = submissionId()
    if (!id || abandoning()) return
    setAbandoning(true)
    try {
      await sidebar.abandonSubmission(id)
      setSubmissionId(undefined)
      setFirstMessageId(undefined)
      setSubmittedText(undefined)
      setSubmittedFileParts(undefined)
      setLockedSessionId(undefined)
      setSendError(undefined)
      setSelectorOpen(true)
      showOctoToast({ title: "已放弃空会话", description: "可以重新选择工作位置" })
    } catch (err) {
      setSendError(errorText(err))
    } finally {
      setAbandoning(false)
    }
  }

  async function send() {
    if (sending()) return
    setSending(true)
    const project = target()
    const currentText = text()
    const existingSession = lockedSessionId()
    const body = existingSession ? submittedText() ?? currentText : currentText
    const currentFileParts = fileParts()
    const sentFileParts = existingSession ? submittedFileParts() ?? currentFileParts : currentFileParts
    if (!project) {
      setSendError("请选择工作位置后再发送")
      setSending(false)
      return
    }
    if (!body.trim() && !sentFileParts.length) {
      setSending(false)
      return
    }
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = undefined
    }
    await persist()
    if (saveError()) {
      setSendError("草稿保存失败，请重试")
      setSending(false)
      return
    }
    const draftRevision = revision()
    if (draftRevision === undefined && !existingSession) {
      setSendError("草稿尚未保存")
      setSending(false)
      return
    }
    let submission = submissionId()
    let message = firstMessageId()
    if (!submission) {
      submission = crypto.randomUUID()
      setSubmissionId(submission)
    }
    if (!message) {
      message = Identifier.ascending("message")
      setFirstMessageId(message)
    }
    const client = globalSDK.createClient({ directory: project.path, throwOnError: true })
    let sessionID = existingSession
    setSendError(undefined)
    try {
      if (!sessionID) {
        const created = await client.session.create({
          directory: project.path,
          agent: agent(),
          scope: scope(),
          submissionId: submission,
          draftId: draftId(),
          draftRevision: draftRevision!,
          firstMessageId: message,
        })
        const session = created.data
        if (!session) throw new Error("创建会话失败")
        const createdSession = session.id
        sessionID = createdSession
        setSubmittedText(body)
        setSubmittedFileParts(currentFileParts)
        setLockedSessionId(createdSession)
        const targetGroupId = groupId()
        const retryGroup = async () => {
          if (!targetGroupId) return
          try {
            await sidebar.moveSessionToGroup(project.id, scope(), createdSession, targetGroupId)
            showOctoToast({ title: "已移入分组" })
          } catch (err) {
            showOctoToast({
              title: "移入分组失败",
              description: errorText(err),
              variant: "error",
              action: { label: "重试", onClick: () => void retryGroup() },
            })
          }
        }
        if (targetGroupId) {
          try {
            await sidebar.moveSessionToGroup(project.id, scope(), createdSession, targetGroupId)
          } catch (err) {
            showOctoToast({
              title: "会话已保存在项目中",
              description: `${errorText(err)}；仅需重试分组`,
              variant: "error",
              action: { label: "重试移入分组", onClick: () => void retryGroup() },
            })
          }
        }
      }
      await client.session.promptAsync({
        sessionID,
        agent: agent(),
        messageID: message,
        submissionId: submission,
        parts: [...sentFileParts, { type: "text" as const, text: body }],
      })
      try {
        await preserveDuringSend(sessionID, body, sentFileParts, project)
      } catch (err) {
        showOctoToast({
          title: "发送期间的新输入未能保存",
          description: errorText(err),
          variant: "error",
        })
      }
      layout.lastSessionPerTab.setNewConversation(scope(), true)
      navigate(`${routeBase()}/${sessionID}`)
    } catch (err) {
      if (sessionID && submission) {
        const state = await sidebar.getSubmission(submission).catch(() => undefined)
        if (state && ["message_accepted", "running", "completed"].includes(state.state)) {
          layout.lastSessionPerTab.setNewConversation(scope(), true)
          navigate(`${routeBase()}/${sessionID}`)
          return
        }
      }
      setSendError(errorText(err))
    } finally {
      setSending(false)
    }
  }

  return (
    <div class="flex h-full min-h-0 w-full flex-col items-center overflow-auto px-6 py-10" style={{ background: "#fff" }}>
      <div class="flex w-full max-w-[760px] flex-col gap-4">
        <div class="flex items-center justify-between gap-3">
          <div class="text-[20px] font-medium" style={{ color: "#191919" }}>新建会话</div>
          <button
            type="button"
            class="flex max-w-[420px] items-center gap-2 rounded-[10px] border border-black/10 px-3 py-2 text-left text-[12px] hover:bg-black/5 disabled:opacity-50"
            disabled={!!lockedSessionId()}
            onClick={() => setSelectorOpen((value) => !value)}
          >
            <span class="min-w-0 flex-1 truncate">{targetLabel()}</span>
            <span class="shrink-0 text-[10px]" style={{ color: "#777" }}>{selectorOpen() ? "▾" : "▸"}</span>
          </button>
        </div>
        <Show when={targetPath()}>
          <div class="truncate text-[11px]" style={{ color: "#777" }} title={targetPath()}>{targetPath()}</div>
        </Show>
        <Show when={lockedSessionId() && submissionId()}>
          <div class="flex flex-wrap items-center gap-2 rounded-[10px] px-3 py-2 text-[11px]" style={{ background: "rgba(245,166,35,0.12)", color: "#8A5A00" }}>
            <span class="min-w-0 flex-1">上次发送结果尚未确认；已创建会话，但首条消息可能还未被接受。</span>
            <button
              type="button"
              class="shrink-0 hover:underline"
              style={{ color: "#0A59F7" }}
              onClick={() => navigate(`${routeBase()}/${lockedSessionId()}`)}
            >
              打开会话
            </button>
            <button
              type="button"
              class="shrink-0 hover:underline"
              style={{ color: "#C7254E" }}
              disabled={abandoning()}
              onClick={() => void abandonPending()}
            >
              放弃空会话
            </button>
          </div>
        </Show>
        <Show when={!lockedSessionId() && selectorOpen()}>
          <div class="flex flex-col rounded-[12px] border border-black/10 p-2">
            <For each={projects()}>
              {(project) => (
                <button
                  type="button"
                  class="flex h-[36px] items-center gap-2 rounded-[8px] px-3 text-left text-[12px] hover:bg-black/5"
                  onClick={() => selectProject(project.id)}
                >
                  <span class="min-w-0 flex-1 truncate">{projectName(project)}</span>
                  <span class="max-w-[280px] truncate text-[10px]" style={{ color: "#999" }}>{project.path}</span>
                </button>
              )}
            </For>
            <button
              type="button"
              class="flex h-[34px] items-center rounded-[8px] px-3 text-left text-[12px] hover:bg-black/5"
              style={{ color: "#0A59F7" }}
              disabled={busyProject()}
              onClick={() => void addProject()}
            >
              ＋ 新建项目
            </button>
          </div>
        </Show>
        <Show when={sidebar.error()}>
          <div class="text-[12px]" style={{ color: "#C7254E" }}>{sidebar.error()}</div>
        </Show>
        <Show when={loadError()}>
          <div class="text-[12px]" style={{ color: "#C7254E" }}>{loadError()}</div>
        </Show>
        <Show when={loading()}>
          <div class="text-[12px]" style={{ color: "#999" }}>正在恢复草稿…</div>
        </Show>
        <textarea
          class="min-h-[220px] w-full resize-y rounded-[12px] border border-black/10 p-4 text-[14px] leading-6 outline-none focus:border-[#0A59F7]"
          placeholder="描述你想完成的任务…"
          value={text()}
          onInput={(event) => {
            setText(event.currentTarget.value)
            scheduleSave()
          }}
        />
        <div class="flex flex-wrap items-center gap-2">
          <For each={attachments()}>
            {(attachment) => (
              <span class="flex max-w-[260px] items-center gap-1 rounded-[8px] border border-black/10 px-2 py-1 text-[11px]">
                <span class="min-w-0 flex-1 truncate" title={attachment.filename}>{attachment.filename}</span>
                <button
                  type="button"
                  class="shrink-0 rounded px-1 text-[12px] hover:bg-black/5"
                  title="移除附件"
                  aria-label={`移除附件 ${attachment.filename}`}
                  disabled={sending()}
                  onClick={() => void removeAttachment(attachment.id)}
                >
                  ×
                </button>
              </span>
            )}
          </For>
          <button
            type="button"
            class="h-[28px] rounded-[8px] border border-dashed border-black/15 px-2 text-[11px] hover:bg-black/5 disabled:opacity-40"
            disabled={sending() || attachments().length >= 5}
            onClick={() => void addAttachments()}
          >
            ＋ 添加附件
          </button>
        </div>
        <div class="flex items-center justify-between gap-3">
          <div class="min-w-0 text-[11px]" style={{ color: saveError() ? "#C7254E" : "#999" }}>
            <Show when={saveError()} fallback={saving() ? "保存中…" : text().trim() ? "已保存" : ""}>
              {saveError()}
            </Show>
          </div>
          <button
            type="button"
            class="flex h-[38px] min-w-[84px] items-center justify-center rounded-[10px] px-4 text-[13px] font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
            style={{ background: "#0A59F7" }}
            disabled={!canSend()}
            onClick={() => void send()}
          >
            {sending() ? "发送中…" : "发送"}
          </button>
        </div>
        <Show when={sendError()}>
          <div class="text-[12px]" style={{ color: "#C7254E" }}>{sendError()}</div>
        </Show>
        <Show when={loaded() && !target() && !loading()}>
          <div class="text-[12px]" style={{ color: "#999" }}>请选择一个工作位置后发送。</div>
        </Show>
      </div>
    </div>
  )
}
