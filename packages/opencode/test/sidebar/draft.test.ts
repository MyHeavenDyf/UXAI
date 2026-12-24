import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { GlobalBus } from "@/bus/global"
import { ProjectTable } from "@/project/project.sql"
import { ProjectID } from "@/project/schema"
import { SessionTable } from "@/session/session.sql"
import { SessionGroupTable } from "@/session/session-group.sql"
import { SessionID } from "@/session/schema"
import { SidebarDraftTable } from "@/sidebar/draft.sql"
import { SidebarDraft } from "@/sidebar/draft"
import { SidebarProjectPathTable, SidebarProjectTable } from "@/sidebar/project.sql"
import { normalizeSidebarPath } from "@/sidebar/path"
import { InstanceLoadMonitor } from "@/project/instance-load-monitor"
import { resetDatabase } from "../fixture/db"

const projectID = ProjectID.make("proj-draft")
const sessionID = SessionID.make("ses_draft")
const projectPath = "/tmp/octo-draft-project"

function seed() {
  const now = Date.now()
  Database.use((db) => {
    db.insert(ProjectTable)
      .values({ id: projectID, worktree: projectPath, name: "Draft Project", time_created: now, time_updated: now, sandboxes: [] })
      .run()
    db.insert(SidebarProjectTable)
      .values({
        id: "sbp-draft",
        kind: "linked",
        base_project_id: projectID,
        display_name: "Draft Project",
        pinned: 0,
        position: 0,
        hidden_at: null,
        time_created: now,
        time_updated: now,
      })
      .run()
    db.insert(SidebarProjectPathTable)
      .values({
        sidebar_project_id: "sbp-draft",
        path: projectPath,
        path_key: normalizeSidebarPath(projectPath).pathKey,
        is_primary: 1,
        time_created: now,
      })
      .run()
    db.insert(SessionGroupTable)
      .values({
        id: "grp-draft",
        project_id: projectID,
        directory: projectPath,
        namespace: "make",
        sidebar_project_id: "sbp-draft",
        name: "Draft Group",
        position: 0,
        time_created: now,
        time_updated: now,
      })
      .run()
    db.insert(SessionTable)
      .values({
        id: sessionID,
        project_id: projectID,
        slug: "draft-session",
        directory: projectPath,
        title: "Draft Session",
        version: "test",
        agent: "octo_make",
        scope: "make",
        sidebar_project_id: "sbp-draft",
        pinned: 0,
        sort_order: 0,
        time_created: now,
        time_updated: now,
      })
      .run()
  })
}

beforeEach(async () => {
  await resetDatabase()
  seed()
})
afterEach(async () => {
  await resetDatabase()
})

describe("sidebar drafts", () => {
  test("saves, pages, updates by revision, and discards non-empty drafts without an instance", () => {
    const events: string[] = []
    const listener = (event: { payload: { type: string } }) => {
      if (event.payload.type === "sidebar.draft.changed") events.push(event.payload.type)
    }
    GlobalBus.on("event", listener)
    InstanceLoadMonitor.reset()

    const created = SidebarDraft.save({
      id: "draft-one",
      scope: "make",
      content: { text: "hello draft" },
      previewText: "hello draft",
    })
    expect(created.revision).toBe(1)
    expect(created.projectId).toBeUndefined()
    expect(created.previewText).toBe("hello draft")
    expect(created.nonEmpty).toBe(true)
    expect(SidebarDraft.list({ scope: "make" }).items.map((draft) => draft.id)).toEqual(["draft-one"])

    const updated = SidebarDraft.save({
      id: "draft-one",
      scope: "make",
      projectId: "sbp-draft",
      groupId: "grp-draft",
      content: { text: "updated draft" },
      previewText: "updated draft",
      baseRevision: 1,
    })
    expect(updated.revision).toBe(2)
    expect(updated.projectId).toBe("sbp-draft")
    expect(updated.groupId).toBe("grp-draft")
    expect(SidebarDraft.list({ scope: "make", projectId: "sbp-draft", groupId: "grp-draft" }).items).toHaveLength(1)
    expect(() =>
      SidebarDraft.save({
        id: "draft-one",
        scope: "make",
        content: { text: "stale" },
        previewText: "stale",
        baseRevision: 1,
      }),
    ).toThrow("Draft revision changed")
    expect(() =>
      SidebarDraft.save({
        id: "draft-missing",
        scope: "make",
        content: { text: "recreated" },
        previewText: "recreated",
        baseRevision: 1,
      }),
    ).toThrow("Draft was removed")
    expect(() =>
      SidebarDraft.save({
        id: "draft-blank",
        scope: "make",
        content: { text: "" },
        previewText: "",
      }),
    ).not.toThrow()
    expect(SidebarDraft.get("draft-blank")?.nonEmpty).toBe(false)
    expect(SidebarDraft.list({ scope: "make" }).items.map((draft) => draft.id)).toEqual(["draft-one"])

    SidebarDraft.remove("draft-one")
    expect(SidebarDraft.get("draft-one")).toBeUndefined()
    expect(events.length).toBeGreaterThanOrEqual(3)
    expect(InstanceLoadMonitor.snapshot()).toEqual({ loads: 0, bootstraps: 0 })
    GlobalBus.off("event", listener)
  })

  test("validates project, group, and session ownership", () => {
    expect(() =>
      SidebarDraft.save({
        id: "bad-project",
        scope: "make",
        projectId: "missing",
        content: { text: "x" },
      }),
    ).toThrow("Draft project is missing")
    expect(() =>
      SidebarDraft.save({
        id: "bad-group",
        scope: "make",
        projectId: "sbp-draft",
        groupId: "grp-missing",
        content: { text: "x" },
      }),
    ).toThrow("Draft group belongs")
    expect(() =>
      SidebarDraft.save({
        id: "bad-session",
        scope: "insight",
        sessionId: sessionID,
        content: { text: "x" },
      }),
    ).toThrow("Draft session scope mismatch")

    const sessionDraft = SidebarDraft.save({
      id: "draft-session",
      scope: "make",
      sessionId: sessionID,
      content: { text: "session draft" },
    })
    expect(sessionDraft.projectId).toBe("sbp-draft")
    expect(SidebarDraft.get("draft-session")?.sessionId).toBe(sessionID)
    expect(() =>
      SidebarDraft.save({
        id: "draft-session-2",
        scope: "make",
        sessionId: sessionID,
        content: { text: "duplicate" },
      }),
    ).toThrow("A draft already exists for this session")
  })

  test("hides empty session drafts from default lists but allows explicit composer lookup", () => {
    SidebarDraft.save({
      id: "draft-empty-session",
      scope: "make",
      projectId: "sbp-draft",
      sessionId: sessionID,
      content: { text: "", files: [] },
      previewText: "",
      nonEmpty: false,
    })
    expect(SidebarDraft.list({ scope: "make", projectId: "sbp-draft", sessionId: sessionID }).items).toHaveLength(0)
    const explicit = SidebarDraft.list({
      scope: "make",
      projectId: "sbp-draft",
      sessionId: sessionID,
      includeEmpty: true,
    })
    expect(explicit.items).toHaveLength(1)
    expect(explicit.items[0].id).toBe("draft-empty-session")
  })

  test("imports a legacy draft exactly once and preserves its target", () => {
    const input = {
      legacyKey: "octo:make:prompt:ses_draft",
      scope: "make" as const,
      projectId: "sbp-draft",
      groupId: "grp-draft",
      sessionId: sessionID,
      content: { text: "legacy", files: [] },
      previewText: "legacy",
    }
    const imported = SidebarDraft.importLegacy(input)
    expect(imported.legacyKey).toBe(input.legacyKey)
    expect(imported.projectId).toBe("sbp-draft")
    expect(imported.groupId).toBe("grp-draft")
    expect(imported.sessionId).toBe(sessionID)
    const duplicate = SidebarDraft.importLegacy({
      ...input,
      content: { text: "changed", files: [] },
      previewText: "changed",
    })
    expect(duplicate.id).toBe(imported.id)
    expect(duplicate.content).toEqual({ text: "legacy", files: [] })
    expect(SidebarDraft.list({ scope: "make", projectId: "sbp-draft", sessionId: sessionID }).items).toHaveLength(1)
  })

  test("stores attachment bytes and blocks removal while a submission is pending", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sidebar-attachment-"))
    const file = path.join(dir, "hello.txt")
    await fs.writeFile(file, "hello")
    try {
      SidebarDraft.save({
        id: "draft-attachment",
        scope: "make",
        projectId: "sbp-draft",
        content: { text: "attachment" },
        previewText: "attachment",
      })
      const added = await SidebarDraft.addAttachment("draft-attachment", { source: "local", path: file })
      expect(added.filename).toBe("hello.txt")
      expect(added.size).toBe(5)
      expect(added.originalPath).toBe(file)
      expect(SidebarDraft.get("draft-attachment")?.attachments).toHaveLength(1)

      SidebarDraft.bindSubmission("draft-attachment", "sub-attachment")
      await expect(SidebarDraft.removeAttachment("draft-attachment", added.id)).rejects.toMatchObject({
        code: "DRAFT_PENDING_SUBMISSION",
      })

      SidebarDraft.save({
        id: "draft-attachment-remove",
        scope: "make",
        projectId: "sbp-draft",
        content: { text: "remove" },
        previewText: "remove",
      })
      const removable = await SidebarDraft.addAttachment("draft-attachment-remove", { source: "local", path: file })
      await SidebarDraft.removeAttachment("draft-attachment-remove", removable.id)
      expect(SidebarDraft.get("draft-attachment-remove")?.attachments).toHaveLength(0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  test("binds submissions and consumes only the submitted revision", () => {
    SidebarDraft.save({
      id: "draft-bind",
      scope: "make",
      projectId: "sbp-draft",
      content: { text: "first" },
      previewText: "first",
    })
    SidebarDraft.bindSubmission("draft-bind", "sub-one")
    expect(SidebarDraft.get("draft-bind")?.pendingSubmissionId).toBe("sub-one")
    const newer = SidebarDraft.save({
      id: "draft-bind",
      scope: "make",
      projectId: "sbp-draft",
      content: { text: "typed while sending" },
      previewText: "typed while sending",
      baseRevision: 1,
    })
    expect(newer.revision).toBe(2)
    const kept = SidebarDraft.consume("draft-bind", {
      revision: 1,
      submissionId: "sub-one",
      sessionId: sessionID,
    })
    expect(kept?.revision).toBe(2)
    expect(kept?.sessionId).toBe(sessionID)
    expect(kept?.pendingSubmissionId).toBeUndefined()
    SidebarDraft.bindSubmission("draft-bind", "sub-two")
    expect(SidebarDraft.consume("draft-bind", { revision: 2, submissionId: "sub-two" })).toBeUndefined()
    expect(SidebarDraft.get("draft-bind")).toBeUndefined()
  })

  test("refuses to discard a draft with a pending submission", () => {
    SidebarDraft.save({
      id: "draft-pending",
      scope: "make",
      content: { text: "pending" },
    })
    Database.use((db) =>
      db
        .update(SidebarDraftTable)
        .set({ pending_submission_id: "submission-1" })
        .where(eq(SidebarDraftTable.id, "draft-pending"))
        .run(),
    )
    expect(() => SidebarDraft.remove("draft-pending")).toThrow("pending submission")
    expect(SidebarDraft.get("draft-pending")?.pendingSubmissionId).toBe("submission-1")
  })

  test("T31/T34/T38: multiple drafts in the same project and group stay independently addressable", () => {
    const first = SidebarDraft.save({
      id: "draft-multi-a",
      scope: "make",
      projectId: "sbp-draft",
      groupId: "grp-draft",
      content: { text: "draft A" },
      previewText: "draft A",
    })
    const second = SidebarDraft.save({
      id: "draft-multi-b",
      scope: "make",
      projectId: "sbp-draft",
      groupId: "grp-draft",
      content: { text: "draft B" },
      previewText: "draft B",
    })
    const third = SidebarDraft.save({
      id: "draft-multi-c",
      scope: "make",
      projectId: "sbp-draft",
      groupId: "grp-draft",
      content: { text: "draft C" },
      previewText: "draft C",
    })
    expect(new Set([first.id, second.id, third.id]).size).toBe(3)
    const list = SidebarDraft.list({ scope: "make", projectId: "sbp-draft", groupId: "grp-draft", limit: 10 })
    expect(list.total).toBe(3)
    expect(list.items.map((item) => item.id).sort()).toEqual(["draft-multi-a", "draft-multi-b", "draft-multi-c"])
    expect(SidebarDraft.get("draft-multi-b")).toMatchObject({
      id: "draft-multi-b",
      projectId: "sbp-draft",
      groupId: "grp-draft",
      previewText: "draft B",
    })
    expect(SidebarDraft.get("draft-multi-b")?.content).toEqual({ text: "draft B" })
    expect(SidebarDraft.get("draft-multi-a")?.content).toEqual({ text: "draft A" })
  })

  test("T36: a stale revision is rejected instead of overwriting newer content", () => {
    SidebarDraft.save({
      id: "draft-conflict",
      scope: "make",
      projectId: "sbp-draft",
      content: { text: "v1" },
      previewText: "v1",
    })
    SidebarDraft.save({
      id: "draft-conflict",
      scope: "make",
      projectId: "sbp-draft",
      content: { text: "v2" },
      previewText: "v2",
      baseRevision: 1,
    })
    expect(() =>
      SidebarDraft.save({
        id: "draft-conflict",
        scope: "make",
        projectId: "sbp-draft",
        content: { text: "stale v1 retry" },
        previewText: "stale v1 retry",
        baseRevision: 1,
      }),
    ).toThrow("Draft revision changed")
    expect(SidebarDraft.get("draft-conflict")).toMatchObject({
      revision: 2,
      previewText: "v2",
      content: { text: "v2" },
    })
  })

  test("T31/T38: exact getDraft does not fall back to another draft in the same project", () => {
    SidebarDraft.save({
      id: "draft-exact-a",
      scope: "make",
      projectId: "sbp-draft",
      content: { text: "first" },
      previewText: "first",
    })
    SidebarDraft.save({
      id: "draft-exact-b",
      scope: "make",
      projectId: "sbp-draft",
      content: { text: "second" },
      previewText: "second",
    })
    expect(SidebarDraft.get("draft-exact-a")?.previewText).toBe("first")
    expect(SidebarDraft.get("draft-exact-b")?.previewText).toBe("second")
    expect(SidebarDraft.get("draft-missing")).toBeUndefined()
  })
})
