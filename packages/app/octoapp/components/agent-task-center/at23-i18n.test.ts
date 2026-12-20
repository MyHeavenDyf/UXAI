import { describe, expect, test } from "bun:test"
import { dict as en } from "@/i18n/en"
import { dict as zh } from "@/i18n/zh"
import { formatElapsed } from "@/context/agent-task"

const CJK = /[\u4e00-\u9fff]/

const newKeys = [
  "task.elapsed.second",
  "task.elapsed.minute",
  "task.elapsed.hour",
  "task.file.title",
  "task.file.type.upload",
  "task.file.type.download",
  "task.file.type.archive",
  "task.file.status.upload.pending",
  "task.file.status.upload.in_progress",
  "task.file.status.upload.paused",
  "task.file.status.upload.completed",
  "task.file.status.upload.error",
  "task.file.status.upload.cancelled",
  "task.file.status.download.pending",
  "task.file.status.download.in_progress",
  "task.file.status.download.paused",
  "task.file.status.download.completed",
  "task.file.status.download.error",
  "task.file.status.download.cancelled",
  "task.file.status.archive.pending",
  "task.file.status.archive.in_progress",
  "task.file.status.archive.paused",
  "task.file.status.archive.completed",
  "task.file.status.archive.error",
  "task.file.status.archive.cancelled",
  "task.file.pause",
  "task.file.resume",
  "task.file.cancel",
  "task.file.remove",
  "task.file.close",
  "contextUsage.tooltip.title",
  "contextUsage.tooltip.used",
  "contextUsage.tooltip.unavailable",
  "contextUsage.aria.used",
  "contextUsage.aria.unavailable",
  "session.insights.title",
  "session.insights.tab.usage",
  "session.insights.tab.outline",
  "session.insights.tab.changes",
  "session.insights.loading",
  "session.insights.usage.empty",
  "session.insights.usage.turns",
  "session.insights.usage.steps",
  "session.insights.usage.llmMs",
  "session.insights.usage.toolMs",
  "session.insights.usage.ttft",
  "session.insights.usage.decodeMs",
  "session.insights.usage.decodeTokens",
  "session.insights.outline.empty",
  "session.insights.outline.turn",
  "session.insights.outline.noPrompt",
  "session.insights.changes.empty",
  "session.insights.changes.dshHint",
  "session.insights.export.markdown",
  "session.insights.export.zip",
  "session.insights.export.zipDone",
  "session.insights.export.markdownDone",
  "session.insights.export.failed",
  "session.insights.turnNotLoaded.title",
  "session.insights.turnNotLoaded.description",
  "session.insights.close",
  "session.header.newSession",
  "session.header.renameFailed",
  "session.header.moreActions",
  "session.schedule.title",
  "session.schedule.view",
  "session.insights.entry.title",
  "session.insights.entry.label",
  "session.insights.entry.button",
  "session.menu.rename",
  "session.menu.unpin",
  "session.menu.pin",
  "session.menu.share",
  "session.menu.exportZip",
  "session.menu.copyMarkdown",
  "session.menu.delete",
  "session.menu.deleteCanvas",
  "session.menu.deleteConversation",
  "session.menu.moveToGroup",
  "session.menu.noGroups",
  "session.menu.newGroup",
  "session.menu.removeFromGroup",
  "session.menu.exportZipDone",
  "session.menu.exportMarkdownDone",
  "session.menu.exportFailed",
  "toast.sendFailed",
  "toast.reasoningEffort.title",
  "toast.reasoningEffort.description",
  "toast.reasoningEffort.none",
  "toast.insight.errorCopied",
  "toast.insight.tryAgain",
  "toast.insight.compact.done",
  "toast.insight.compact.failed",
  "toast.insight.attached",
  "toast.insight.attachmentLimit.title",
  "toast.insight.attachmentLimit.description",
  "toast.insight.attachmentAdded",
  "toast.insight.addFailed",
  "toast.insight.originalReadFailed",
  "toast.insight.imageCompressFailed",
  "toast.insight.imageCompressReadFailed",
  "toast.insight.imageTooLarge.title",
  "toast.insight.imageTooLarge.description",
  "toast.insight.imageCompressWriteFailed",
  "toast.insight.createSessionFailed",
  "toast.insight.assetMigrateFailed",
  "toast.insight.skillFailed.title",
  "toast.insight.skillFailed.description",
  "toast.insight.compactInProgress.title",
  "toast.insight.compactInProgress.description",
  "toast.insight.noCompactSession",
  "toast.insight.compactUnavailable.title",
  "toast.insight.compactUnavailable.description",
  "toast.insight.maxUploadFiles",
  "toast.insight.fileNotFound",
  "toast.insight.uploadFailed",
  "toast.insight.desktopCapabilityMissing.title",
  "toast.insight.desktopCapabilityMissing.description",
  "toast.insight.openFileFailed.title",
  "toast.insight.openFileFailed.description",
  "toast.insight.noApp.description",
  "toast.insight.revealFailed.title",
  "toast.insight.revealFailed.description",
  "toast.insight.openOrRevealFailed.description",
  "toast.insight.uploadUnavailable.title",
  "toast.insight.uploadUnavailable.description",
  "toast.insight.uploadDone.title",
  "toast.insight.uploadDone.description",
  "toast.insight.uploadPartial.title",
  "toast.insight.uploadPartial.description",
  "toast.insight.materializeFailed.title",
  "toast.insight.materializeFailed.description",
  "toast.insight.saved",
  "toast.insight.downloadFailed.title",
  "insight.file.fallback",
  "toast.insight.copiedToClipboard",
  "toast.insight.savedAs",
  "toast.insight.convertFailed.title",
  "toast.insight.convertFailed.description",
  "actionBar.openLocal",
  "actionBar.folder",
  "actionBar.copy",
  "actionBar.refreshPreview",
  "actionBar.download",
  "actionBar.fullscreen",
  "actionBar.exitFullscreen",
  "actionBar.preview",
  "actionBar.code",
  "actionBar.archive",
  "actionBar.archivePreviewOnly",
  "actionBar.originalFormat",
  "actionBar.octoWhiteboardFormat",
  "resultViewer.loading",
  "resultViewer.loadFailed",
  "resultViewer.retry",
  "resultViewer.copyLink",
  "resultViewer.copyFailed.title",
  "resultViewer.copyFailed.description",
  "resultViewer.readLocalFailed",
  "resultViewer.readBufferUnavailable",
  "resultViewer.doneHint",
  "resultViewer.noFileAddress",
  "resultViewer.opening",
  "resultViewer.revealInFolder",
  "resultViewer.locating",
  "resultViewer.saving",
  "resultViewer.empty.title",
  "resultViewer.empty.hint",
  "fileManager.title",
  "fileManager.refresh",
  "fileManager.filterByKind",
  "fileManager.selectedKinds",
  "fileManager.clear",
  "fileManager.noKinds",
  "fileManager.downloadCount",
  "fileManager.deleteCount",
  "fileManager.upload",
  "fileManager.uploadFile",
  "fileManager.uploadFolder",
  "fileManager.dropToUpload",
  "fileManager.loadFailed",
  "fileManager.retry",
  "fileManager.emptyTitle",
  "fileManager.emptyHint",
  "fileManager.noSession",
  "fileManager.column.name",
  "fileManager.column.kind",
  "fileManager.column.modified",
  "fileManager.section.generated",
  "fileManager.section.uploaded",
  "fileManager.section.today",
  "fileManager.section.yesterday",
  "fileManager.section.previous7Days",
  "fileManager.section.previous30Days",
  "fileManager.section.older",
  "fileManager.menu.addToSession",
  "fileManager.menu.openInTab",
  "fileManager.menu.openFolder",
  "fileManager.menu.download",
  "fileManager.menu.archive",
  "fileManager.menu.delete",
  "fileManager.deleteTitle",
  "fileManager.deleteConfirmFile",
  "fileManager.deleteConfirmSelected",
  "fileManager.kind.folder",
  "fileManager.kind.html",
  "fileManager.kind.markdown",
  "fileManager.kind.json",
  "fileManager.kind.image",
  "fileManager.kind.pdf",
  "fileManager.kind.word",
  "fileManager.kind.ppt",
  "fileManager.kind.excel",
  "fileManager.kind.code",
  "fileManager.kind.text",
  "fileManager.kind.video",
  "fileManager.kind.other",
  "fileManager.toast.uploadDone",
  "fileManager.toast.uploadPartial",
  "fileManager.toast.uploadFailed",
  "fileManager.toast.uploadFailedWithName",
  "fileManager.toast.folderUploadDone",
  "fileManager.toast.folderUploadPartial",
  "fileManager.toast.errors",
  "fileManager.toast.downloadDone",
  "fileManager.toast.downloadFailed",
  "fileManager.toast.deleted",
  "fileManager.toast.deletedCount",
  "fileManager.toast.deleteFailed",
  "fileManager.toast.folderNameUnknown",
  "fileManager.toast.readFileFailed",
  "fileManager.toast.uploaded",
  "fileManager.tooLarge",
  "designFiles.openFailed",
  "designFiles.unsupported",
  "designFiles.pullDone",
  "designFiles.pullFailed",
  "designFiles.commitFailed",
  "designFiles.commitDone",
  "designFiles.pushFailed",
  "designFiles.uploadFailed",
  "designFiles.uploaded",
  "designFiles.uploadedFolder",
  "designFiles.pathUnavailable",
  "designFiles.fileCount",
  "designFiles.folderNameUnknown",
  "designFiles.externalNoFolderUpload",
  "designFiles.deleteUploadedOnly",
  "designFiles.gitUnavailable",
  "designFiles.tooLargeToPreview",
  "designFiles.downloadForFullContent",
  "insightTurn.status.deepThinking",
  "insightTurn.status.generating",
  "insightTurn.status.thinking",
  "insightTurn.status.tool",
  "insightTurn.files",
  "insightTurn.collapse",
  "insightTurn.expandRemaining",
  "insightTurn.thinkingProcess",
  "insightTurn.durationLabel",
  "insightTurn.artifact.htmlFragment",
  "insightTurn.task.subtask",
  "insightTurn.moduleList",
  "insightTurn.patternMatch",
  "insightTurn.contextCompressed",
  "insightTurn.preview",
  "insightTurn.copied",
  "insightTurn.copyMessage",
  "insightTurn.revertToBeforeTurn",
  "insightTurn.revertConfirmTitle",
  "insightTurn.revertConfirmDescription",
  "insightTurn.revertWillDelete",
  "insightTurn.revertWillModify",
  "insightTurn.confirm",
  "insightTurn.revertPending",
  "insightTurn.compacting",
  "insightTurn.compactFailed",
  "insightTurn.compactIncomplete",
  "insightTurn.task.running",
  "insightTurn.task.done",
  "insightTurn.task.cancelled",
  "insightTurn.task.error",
  "insightTurn.task.outputs",
  "insightTurn.task.outputResult",
  "insightTurn.error.auth",
  "insightTurn.error.contextLimit",
  "insightTurn.error.generate",
  "insightTurn.error.capacity",
  "insightTurn.error.capacityBefore",
  "insightTurn.error.compact",
  "insightTurn.error.capacityAfter",
  "insightTurn.copyReply",
  "insightTurn.regenerate",
  "insightTurn.regenerateNotice",
  "insightTurn.waitingContent",
  "insightTurn.generatingEllipsis",
  "insightTurn.queued",
  "insightTurn.executed",
  "insightTurn.retrying",
  "insightTurn.slow",
  "insightTurn.slowHint",
  "insightTurn.abort",
  "insightTurn.duration.seconds",
  "insightTurn.duration.minutesSeconds",
  "sidebar.newChat",
  "sidebar.schedule",
  "sidebar.designSystem",
  "sidebar.skills",
  "sidebar.assets",
  "sidebar.bestPractices",
  "sidebar.settings",
  "sidebar.groups",
  "sidebar.noGroups",
  "sidebar.recent",
  "sidebar.noChats",
  "sidebar.noScheduledTasks",
  "sidebar.pinned",
  "sidebar.canvas",
  "sidebar.conversation",
  "sidebar.untitled",
  "sidebar.moveGroupFailed",
  "sidebar.removeGroupFailed",
  "sidebar.renameFailed",
  "sidebar.selectProjectDir",
  "sidebar.dragHere",
  "sidebar.loadingMore",
  "sidebar.loadMore",
  "sidebar.viewMore",
  "sidebar.editGroup",
  "sidebar.createGroup",
  "sidebar.groupRename",
  "sidebar.groupRemove",
  "sidebar.currentVersion",
  "onboarding.tagline",
  "onboarding.selectProjectVersion",
  "onboarding.localFolder",
  "onboarding.repo",
  "onboarding.repoFailed",
  "onboarding.noLocalFolder",
  "onboarding.confirm",
  "onboarding.selectFolderFirst",
  "onboarding.detectingRepo",
  "onboarding.currentRepo",
  "onboarding.repoAddress",
  "onboarding.repoPlaceholder",
  "onboarding.invalidRepo",
  "onboarding.cancel",
  "onboarding.associating",
  "onboarding.closed",
  "onboarding.noData",
  "onboarding.loading",
  "onboarding.selectVersion",
  "onboarding.selectFolder",
  "session.delete.kindTitle",
  "session.delete.kindConfirm",
  "session.delete.failed",
  "studio.emptyCanvas",
  "studio.removedFromGroup",
  "studio.newGroup",
  "studio.boardListFailed",
  "studio.loadMoreConversations",
  "studio.resizeAria",
  "studio.retry",
  "studio.loadMoreBoards",
  "studio.conversationListFailed",
  "studio.conversationList",
  "studio.loadingConversations",
  "studio.noConversations",
  "uploadError.empty",
  "uploadError.tooLarge",
  "uploadError.filenameEmpty",
  "uploadError.unsupported",
  "uploadError.externalUnsupported",
  "insight.crash.title",
  "insight.crash.copied",
  "insight.crash.copy",
  "insight.crash.retry",
  "eventStream.lost",
  "eventStream.restored",
  "eventStream.offline",
  "voice.dictation",
  "voice.stopDictation",
  "insight.tool.read",
  "insight.tool.grep",
  "insight.tool.glob",
  "insight.tool.write",
  "insight.tool.agent",
  "insight.tool.agentDefault",
  "insight.tool.extractDocument",
  "insight.composer.placeholder",
] as const

describe("M11-0-7 AT-23", () => {
  test("新增 i18n key 在 en/zh 都存在，英文值不含中文", () => {
    for (const key of newKeys) {
      const englishValue = (en as Record<string, string>)[key]
      const chineseValue = (zh as Record<string, string>)[key]
      expect(typeof englishValue, `en.ts 缺少 ${key}`).toBe("string")
      expect(typeof chineseValue, `zh.ts 缺少 ${key}`).toBe("string")
      expect(englishValue, `en.ts 的 ${key} 仍是中文`).not.toMatch(CJK)
      expect(chineseValue, `zh.ts 的 ${key} 为空`).not.toBe("")
    }
  })

  test("运行中步骤按英文单位渲染（Running for 5 s）", () => {
    const parts = formatElapsed(5_000)
    expect(parts).toEqual({ value: 5, unit: "second" })
    const elapsed = en["task.elapsed.second"].replace("{{value}}", String(parts.value))
    expect(en["task.step.elapsed"].replace("{{elapsed}}", elapsed)).toBe("Running for 5 s")
    expect(JSON.stringify(parts)).not.toMatch(CJK)
  })

  test("原先硬编码的中文已改走 i18n", async () => {
    const sources: Array<[string, string[]]> = [
      [
        "../task-list/task-list.tsx",
        ['language.t("task.file.title")', 'language.t("task.file.close")'],
      ],
      [
        "../task-list/task-item.tsx",
        ['language.t("task.file.cancel")', 'aria-live="polite"', "aria-label={language.t("],
      ],
      ["../../components/context-usage-trigger.tsx", ['language.t("contextUsage.']],
      ["../../pages/insight/components/session-insights.tsx", ['language.t("session.insights.title")']],
      [
        "../../pages/insight/components/conversation-header.tsx",
        ['language.t("session.insights.entry.title")', 'language.t("session.header.moreActions")'],
      ],
      ["../../components/session-context-menu.tsx", ['language.t("session.menu.rename")']],
      [
        "../../pages/make/index.tsx",
        ['language.t("toast.sendFailed")'],
      ],
      [
        "../../pages/insight/index.tsx",
        ['language.t("toast.sendFailed")'],
      ],
      [
        "../../pages/make/components/design-files/design-files-panel.tsx",
        [
          'language.t("designFiles.uploadFailed")',
          'language.t("fileManager.dropToUpload")',
          'props.language.t("fileManager.menu.openInTab")',
          'language.t("fileManager.toast.folderUploadDone",',
        ],
      ],
      [
        "../../pages/make/components/design-files/design-files-toolbar.tsx",
        ['language.t("designFiles.gitUnavailable")'],
      ],
      [
        "../../pages/make/components/design-files/preview-pane.tsx",
        ['language.t("designFiles.tooLargeToPreview",', "timeAgoLabel("],
      ],
      [
        "../../pages/make/components/insight-turn.tsx",
        [
          'language.t("insightTurn.status.deepThinking")',
          'language.t("insightTurn.contextCompressed")',
          'language.t("insightTurn.copyReply")',
          'language.t("insightTurn.error.capacityBefore")',
        ],
      ],
      [
        "../../components/sidebar-shell.tsx",
        ['language.t("sidebar.schedule")', 'language.t("sidebar.settings")', 'language.t("sidebar.newChat")'],
      ],
      [
        "../../components/agent-sidebar.tsx",
        ['language.t("sidebar.schedule")', 'language.t("sidebar.newChat")', 'language.t("sidebar.untitled")'],
      ],
      [
        "../../components/session-list.tsx",
        ['language.t("sidebar.noChats")', 'language.t("sidebar.loadMore")'],
      ],
      [
        "../../components/grouped-sidebar.tsx",
        ['language.t("sidebar.groups")', 'language.t("sidebar.noGroups")'],
      ],
      [
        "../../components/group-context-menu.tsx",
        ['language.t("sidebar.groupRename")'],
      ],
      [
        "../../components/collapsed-sidebar-icons.tsx",
        ['language.t("sidebar.skills")'],
      ],
      [
        "../../components/project-info.tsx",
        ['language.t("sidebar.currentVersion"'],
      ],
      [
        "../../components/dialog-project-onboarding/dialog-project-onboarding.tsx",
        ['language.t("onboarding.selectProjectVersion")', 'language.t("onboarding.localFolder")'],
      ],
      [
        "../../components/dialog-project-onboarding/dialog-repo-associate.tsx",
        ['language.t("onboarding.repo")', 'language.t("onboarding.detectingRepo")'],
      ],
      [
        "../../components/dialog-project-onboarding/project-info-dialog-content.tsx",
        ['language.t("onboarding.selectVersion")'],
      ],
      [
        "../../components/workspace-switcher.tsx",
        ['language.t("onboarding.selectFolder")'],
      ],
      [
        "../../pages/_shell/sidebar.tsx",
        ['language.t("sidebar.newChat")'],
      ],
      [
        "../../pages/make/sidebar.tsx",
        ['language.t("sidebar.recent")'],
      ],
      [
        "../../pages/insight/sidebar.tsx",
        ['language.t("sidebar.recent")'],
      ],
      [
        "../../pages/studio/sidebar.tsx",
        [
          'language.t("studio.boardListFailed")',
          'language.t("studio.loadMoreConversations")',
          'language.t("studio.retry")',
        ],
      ],
      [
        "../../pages/studio/studio-session-gallery.tsx",
        [
          'language.t("studio.conversationListFailed")',
          'language.t("studio.noConversations")',
        ],
      ],
      [
        "../../pages/make/components/result-viewer/tab-bar.tsx",
        ['language.t("fileManager.title")'],
      ],
      [
        "../../pages/insight/index.tsx",
        ['language.t("fileManager.title")'],
      ],
      [
        "../../pages/studio/studio-conversation.tsx",
        ['language.t("fileManager.title")'],
      ],
      [
        "../../pages/make/components/voice-input.tsx",
        ['language.t("voice.dictation")', 'language.t("voice.stopDictation")'],
      ],
      [
        "../../pages/insight/components/result-viewer/tab-bar.tsx",
        ['language.t("fileManager.title")'],
      ],
      [
        "../../pages/insight/index.tsx",
        ['language.t("insight.composer.placeholder")'],
      ],
      [
        "../../pages/insight/components/insight-turn.tsx",
        ["withInsightToolTitles(i18n, language.t)", '"insight.tool.read"'],
      ],
      [
        "../../../../ui/src/components/message-part.tsx",
        ['i18n.t("ui.message.expand")', 'i18n.t("ui.message.collapse")'],
      ],
      [
        "../../../../ui/src/components/markdown.tsx",
        ['i18n.t("ui.markdown.expandCode")', 'i18n.t("ui.markdown.collapseCode")'],
      ],
      [
        "../../../../ui/src/components/message-part.tsx",
        [
          'i18n.t("ui.messagePart.reasoning.thinking")',
          'i18n.t("ui.messagePart.reasoning.thought")',
          'i18n.t("ui.messagePart.reasoning.duration"',
        ],
      ],
    ]
    for (const [path, needles] of sources) {
      const source = await Bun.file(new URL(path, import.meta.url)).text()
      for (const needle of needles) expect(source, `${path} 缺少 ${needle}`).toContain(needle)
    }
    const taskItem = await Bun.file(new URL("../task-list/task-item.tsx", import.meta.url)).text()
    expect(taskItem).not.toContain('upload: "上传"')
    const contextUsage = await Bun.file(
      new URL("../../components/context-usage-trigger.tsx", import.meta.url),
    ).text()
    expect(contextUsage).not.toContain("上下文用量暂不可用，点击压缩上下文")
    const insights = await Bun.file(
      new URL("../../pages/insight/components/session-insights.tsx", import.meta.url),
    ).text()
    expect(insights).not.toContain('title="会话信息"')
    const designPanel = await Bun.file(
      new URL("../../pages/make/components/design-files/design-files-panel.tsx", import.meta.url),
    ).text()
    expect(designPanel).not.toContain('showInsightNotice("info", "外网模型')
    expect(designPanel).not.toContain('title: "Upload failed"')
    const designToolbar = await Bun.file(
      new URL("../../pages/make/components/design-files/design-files-toolbar.tsx", import.meta.url),
    ).text()
    expect(designToolbar).not.toContain('title="当前仅支持')
    const makeTabBar = await Bun.file(
      new URL("../../pages/make/components/result-viewer/tab-bar.tsx", import.meta.url),
    ).text()
    expect(makeTabBar).not.toContain(">文件管理<")
    const makeVoiceInput = await Bun.file(
      new URL("../../pages/make/components/voice-input.tsx", import.meta.url),
    ).text()
    expect(makeVoiceInput).not.toContain('"听写"')
    expect(makeVoiceInput).not.toContain('"停止听写"')
    const insightPage = await Bun.file(new URL("../../pages/insight/index.tsx", import.meta.url)).text()
    expect(insightPage).not.toContain('title="文件管理"')
    const studioConversation = await Bun.file(
      new URL("../../pages/studio/studio-conversation.tsx", import.meta.url),
    ).text()
    expect(studioConversation).not.toContain(">文件管理<")
    const insightTabBar = await Bun.file(
      new URL("../../pages/insight/components/result-viewer/tab-bar.tsx", import.meta.url),
    ).text()
    expect(insightTabBar).not.toContain(">文件管理<")
    expect(insightPage).not.toContain('"请描述您的需求..."')
    const insightTurn = await Bun.file(
      new URL("../../pages/insight/components/insight-turn.tsx", import.meta.url),
    ).text()
    expect(insightTurn).not.toContain('"读取文件"')
    expect(insightTurn).not.toContain('"子任务分析"')
    const uiMessagePart = await Bun.file(
      new URL("../../../../ui/src/components/message-part.tsx", import.meta.url),
    ).text()
    expect(uiMessagePart).not.toContain("<span>展开</span>")
    expect(uiMessagePart).not.toContain("<span>收起</span>")
    const uiMarkdown = await Bun.file(new URL("../../../../ui/src/components/markdown.tsx", import.meta.url)).text()
    expect(uiMarkdown).not.toContain('label.textContent = "展开"')
    expect(uiMarkdown).not.toContain('label.textContent = "收起"')
    expect(uiMessagePart).not.toContain('<TextShimmer text="深度思考" />')
    expect(uiMessagePart).not.toContain(">已深度思考<")
    expect(uiMessagePart).not.toContain("（用时{duration()}）")
  })

  test("insight-turn 关键中文标签已改走 i18n", async () => {
    const source = await Bun.file(new URL("../../pages/make/components/insight-turn.tsx", import.meta.url)).text()
    for (const needle of [
      '"生成中"',
      '"复制消息"',
      '"涉及文件"',
      '"上下文已自动压缩，继续生成"',
      '"回退到本轮对话前"',
      '"认证失败"',
      '"中止对话"',
      '"HTML 片段"',
      '"子任务"',
    ]) {
      expect(source, `insight-turn 仍含硬编码 ${needle}`).not.toContain(needle)
    }
    expect(source).toContain('language.t("insightTurn.status.generating")')
    expect(source).toContain('language.t("insightTurn.copyMessage")')
    expect(source).toContain('language.t("insightTurn.files")')
  })

  test("主壳/侧栏/onboarding 关键中文标签已改走 i18n", async () => {
    const checks: Array<[string, string[]]> = [
      [
        "../../components/sidebar-shell.tsx",
        ['label: "定时任务"', '>新建对话<', 'title="设置"', '<span class="truncate">设置</span>'],
      ],
      [
        "../../components/agent-sidebar.tsx",
        ['title="定时任务"', 'emptyText="暂无定时任务"', 'title="置顶"', '"无标题"'],
      ],
      [
        "../../components/session-list.tsx",
        ['?? "暂无对话"', '"请先选择项目目录"', '"拖拽到此处"', '"加载中…"', '"加载更多"'],
      ],
      [
        "../../components/grouped-sidebar.tsx",
        ['"暂无对话分组"', 'title="分组"', 'emptyText="暂无对话"'],
      ],
      [
        "../../components/group-context-menu.tsx",
        ['>新建对话<', '>重命名<', '>移除对话分组<'],
      ],
      [
        "../../components/collapsed-sidebar-icons.tsx",
        ['?? "新建对话"', '?? "技能库"', '?? "设置"'],
      ],
      ["../../components/project-info.tsx", ["当前版本："]],
      [
        "../../components/dialog-project-onboarding/dialog-project-onboarding.tsx",
        ['>选择项目&版本<', '>关联本地文件夹<', '>未选择关联本地文件夹<', '>确定<'],
      ],
      [
        "../../components/dialog-project-onboarding/dialog-repo-associate.tsx",
        [
          '"关联代码仓失败"',
          'placeholder="请输入代码仓地址"',
          '>请先选择关联本地文件夹<',
          '>正在检测代码仓...<',
          '>地址格式不正确，请输入有效的代码仓地址<',
          '>取消<',
          '>关联中...<',
        ],
      ],
      ["../../pages/make/sidebar.tsx", ['newButtonText="新建对话"', 'sectionTitle="最近"']],
      ["../../pages/insight/sidebar.tsx", ['newButtonText="新建对话"', 'sectionTitle="最近"']],
    ]
    for (const [path, needles] of checks) {
      const source = await Bun.file(new URL(path, import.meta.url)).text()
      for (const needle of needles) {
        expect(source, `${path} 仍含硬编码 ${needle}`).not.toContain(needle)
      }
    }
  })

  test("studio 侧栏/列表关键中文已改走 i18n", async () => {
    const checks: Array<[string, string[]]> = [
      [
        "../../pages/studio/sidebar.tsx",
        [
          'title="空白画布"',
          '"已移出分组"',
          '"新分组"',
          '"画布列表加载失败，请重试"',
          '"加载更多对话"',
          'aria-label="调整对话和画布区域高度"',
          '"加载更多画布"',
        ],
      ],
      [
        "../../pages/studio/studio-session-gallery.tsx",
        [
          '"对话列表加载失败，请重试"',
          'aria-label="对话列表"',
          '"正在加载对话…"',
          '"加载更多对话"',
          '"暂无对话"',
        ],
      ],
    ]
    for (const [path, needles] of checks) {
      const source = await Bun.file(new URL(path, import.meta.url)).text()
      for (const needle of needles) {
        expect(source, `${path} 仍含硬编码 ${needle}`).not.toContain(needle)
      }
    }
  })

  test("定时任务 schedule.* 文案 en/zh 齐全且英文无中文", async () => {
    const keys = Object.keys(en as Record<string, string>).filter((key) => key.startsWith("schedule."))
    expect(keys.length).toBeGreaterThan(80)
    for (const key of keys) {
      const englishValue = (en as Record<string, string>)[key]
      const chineseValue = (zh as Record<string, string>)[key]
      expect(typeof chineseValue, `zh.ts 缺少 ${key}`).toBe("string")
      expect(chineseValue, `zh.ts 的 ${key} 为空`).not.toBe("")
      expect(englishValue, `en.ts 的 ${key} 仍是中文`).not.toMatch(CJK)
    }
  })

  test("定时任务组件已接 i18n（不再硬编码关键中文）", async () => {
    const content = await Bun.file(
      new URL("../../components/schedule-content.tsx", import.meta.url),
    ).text()
    const history = await Bun.file(
      new URL("../../components/schedule-history.tsx", import.meta.url),
    ).text()
    const dialog = await Bun.file(
      new URL("../../components/schedule-create-dialog.tsx", import.meta.url),
    ).text()
    expect(content).toContain('language.t("schedule.title")')
    expect(content).not.toContain('>定时任务</h1>')
    expect(history).toContain('language.t("schedule.history.statusFilter")')
    expect(dialog).toContain('language.t("schedule.form.name")')
    expect(dialog).not.toContain('aria-label="任务名称"')
  })

  test("/insight 页附件、压缩、上下文提示已走 i18n（无硬编码中文 toast）", async () => {
    const source = await Bun.file(new URL("../../pages/insight/index.tsx", import.meta.url)).text()
    for (const key of [
      "toast.insight.errorCopied",
      "toast.insight.compact.done",
      "toast.insight.compact.failed",
      "toast.insight.attachmentAdded",
      "toast.insight.imageTooLarge.title",
      "toast.insight.skillFailed.title",
      "toast.insight.maxUploadFiles",
      "toast.insight.uploadFailed",
    ]) {
      expect(source, `insight 页缺少 ${key}`).toContain(`language.t("${key}"`)
    }
    expect(source).not.toContain('title: "错误信息已复制"')
    expect(source).not.toContain('showToast({ title: "已添加附件"')
    expect(source).not.toContain("请保持上传文件不超过10个")
    expect(source).not.toContain("上传失败：")
  })
})
