import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

// 回归防线:design(make)侧栏最近列表分页必须请求 order=sort_order。
// 服务端默认按 time desc 分页,而 AgentSidebar.recentSessions 按 sort_order
// asc + time desc 显示;顺序不一致时,后续页含 sort_order 更小的会话会被客户端
// 重排到已显示条目之上,把列表第一条顶下去(详见 opencode 侧
// global-session-list.test.ts 的排序用例)。参数一旦丢失,行为会静默退回
// time desc——typecheck 不报错,只能靠源码扫描锁住。
// 同属源码扫描式回归防线(octoapp 测试按需运行,不被 packages/app 的
// test:unit——其只跑 ./src——收集)。
const SRC = readFileSync(join(import.meta.dir, "sidebar.tsx"), "utf8")
const PAGE = readFileSync(join(import.meta.dir, "index.tsx"), "utf8")
const INSIGHT = readFileSync(join(import.meta.dir, "../insight/index.tsx"), "utf8")

describe("make 侧栏最近列表分页按显示顺序请求", () => {
  test("fetchSessionPage 传 order: \"sort_order\"", () => {
    expect(SRC).toMatch(/order:\s*"sort_order"/)
  })

  test("分页请求限定 agent + directory(防止 order 参数加错到 pinned/grouped 拉取上)", () => {
    const fetcher = SRC.slice(SRC.indexOf("fetchSessionPage"), SRC.indexOf("fetchPinnedSessions"))
    expect(fetcher).toMatch(/directory:\s*dir/)
    expect(fetcher).toMatch(/agent:\s*"octo_make"/)
  })
})

describe("M4 old sidebar compatibility bridge", () => {
  test("old sidebar exposes only the default workspace entry, not project creation", () => {
    expect(SRC).toContain("默认工作区")
    expect(SRC).toContain("server.projects.touch")
    expect(SRC).not.toContain("＋ 新建项目")
    expect(SRC).not.toContain("openDirectoryPickerDialog")
    expect(SRC).not.toContain("associateProject")
    expect(SRC).not.toContain("usePlatform")
  })

  test("old composer restores new and session drafts through the shared draft queue even when V2 is disabled", () => {
    expect(PAGE).toContain("enqueueDraftSave")
    expect(PAGE).toContain("draftSaver")
    expect(PAGE).toContain("setDraftQueueState")
    expect(PAGE).not.toContain('sidebar.enabled("make")')
  })
})

describe("M4 old composer server draft closure", () => {
  test("old MakePage syncs session/new draft attachments with the server draft", () => {
    expect(PAGE).toContain("syncServerAttachments")
    expect(PAGE).toContain("serverAttachmentToOld")
    expect(PAGE).toContain("addDraftAttachment")
    expect(PAGE).toContain("removeDraftAttachment")
    expect(PAGE).toContain("snapshot.attachments")
  })

  test("old Insight composer syncs session draft text and attachments with the server draft", () => {
    expect(INSIGHT).toContain("enqueueDraftSave")
    expect(INSIGHT).toContain("draftSaver")
    expect(INSIGHT).toContain("syncServerAttachments")
    expect(INSIGHT).toContain("serverAttachmentToOld")
    expect(INSIGHT).toContain("addDraftAttachment")
    expect(INSIGHT).toContain("removeDraftAttachment")
    expect(INSIGHT).toContain("snapshot.attachments")
    expect(INSIGHT).toContain("useGlobalSidebar")
  })
})

describe("V1 draft identity, local compatibility and cleanup flush", () => {
  test("new draft storage uses the explicit draft id, not the latest project draft", () => {
    expect(PAGE).toContain("draftStorageKey")
    expect(PAGE).toContain("readLastDraftId")
    expect(PAGE).toContain("readLegacyDraft")
    expect(PAGE).not.toContain("projectId: project.id, limit: 1")
    expect(INSIGHT).not.toContain("projectId: project.id, limit: 1")
  })

  test("pending server drafts are flushed on unmount/switch", () => {
    expect(PAGE).toContain("onCleanup(() => {")
    expect(PAGE).toContain("flushDraft(draftStorageKey")
    expect(PAGE).toContain("enqueueDraftSave(snapshot, draftSaver, 0)")
    expect(INSIGHT).toContain("flushDraft(draftStorageKey")
    expect(INSIGHT).toContain("enqueueDraftSave(snapshot, draftSaver, 0)")
  })
})

describe("T35 V1 compatibility when the V2 switch is off", () => {
  const MAKE_SIDEBAR = readFileSync(join(import.meta.dir, "sidebar.tsx"), "utf8")
  const INSIGHT_SIDEBAR = readFileSync(join(import.meta.dir, "../insight/sidebar.tsx"), "utf8")
  const GROUPED = readFileSync(join(import.meta.dir, "../../components/grouped-sidebar.tsx"), "utf8")

  test("V1 make/insight sidebars use the shared explicit-entry hook", () => {
    expect(MAKE_SIDEBAR).toContain('useConversationEntry("make", "/make")')
    expect(INSIGHT_SIDEBAR).toContain('useConversationEntry("insight", "/insight")')
    expect(MAKE_SIDEBAR).toContain("onNewSessionInGroup")
    expect(INSIGHT_SIDEBAR).toContain("onNewSessionInGroup")
  })

  test("V1 group menu delegates to the shared entry before its legacy fallback", () => {
    expect(GROUPED).toContain("props.onNewSessionInGroup?.(group) === true")
    expect(GROUPED).toContain("setNewConversation(")
    expect(GROUPED).toContain("setPendingGroup(")
  })
})
