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

  test("old composer restores server new and session drafts even when V2 is disabled", () => {
    expect(PAGE).toContain("persistNewDraft")
    expect(PAGE).toContain("queueNewDraftSave")
    expect(PAGE).toContain("serverNewDraftGroupId")
    expect(PAGE).not.toContain('sidebar.enabled("make")')
  })
})

describe("M4 old composer server draft closure", () => {
  test("old MakePage syncs session/new draft attachments with the server draft", () => {
    expect(PAGE).toContain("syncServerAttachments")
    expect(PAGE).toContain("serverAttachmentToOld")
    expect(PAGE).toContain("addDraftAttachment")
    expect(PAGE).toContain("removeDraftAttachment")
    expect(PAGE).toContain("draft.attachments")
  })

  test("old Insight composer syncs session draft text and attachments with the server draft", () => {
    expect(INSIGHT).toContain("serverDraftId")
    expect(INSIGHT).toContain("syncServerAttachments")
    expect(INSIGHT).toContain("serverAttachmentToOld")
    expect(INSIGHT).toContain("addDraftAttachment")
    expect(INSIGHT).toContain("removeDraftAttachment")
    expect(INSIGHT).toContain("draft.attachments")
    expect(INSIGHT).toContain("useGlobalSidebar")
  })
})


describe("V1 new-draft project isolation and cleanup flush", () => {
  test("new draft localStorage is keyed by the current project directory", () => {
    expect(PAGE).toContain('__draft__:${projectDir() ?? ""}')
    expect(PAGE).toContain("defaultProject.path")
  })

  test("pending server drafts are flushed on unmount/switch", () => {
    expect(PAGE).toContain("persistNewDraft(json, serverDraftGeneration, project)")
    expect(PAGE).toContain("persistServerDraft(params.id, json, serverDraftGeneration)")
    expect(PAGE).toContain("serverDraftProjectPath")
    expect(PAGE).toContain("flushNewDraft(project, previousJson")
    expect(PAGE).toContain("flushServerDraft(prevId, previousJson")
  })
})
