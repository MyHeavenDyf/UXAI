import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Effect, Fiber } from "effect"
import { Global } from "@opencode-ai/core/global"
import { Database } from "@/storage/db"
import { MessageTable, PartTable, SessionTable } from "@/session/session.sql"
import { ProjectTable } from "@/project/project.sql"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { MemoryScopeID } from "@/memory/persist"

const memoryDir = path.join(Global.Path.data, "memory")
const scopeKey = MemoryScopeID.make("mem_runtime_project")

// preload 对整个测试进程设置了 OCTO_DISABLE_MEMORY=1
beforeEach(() => {
  delete process.env.OCTO_DISABLE_MEMORY
  fs.rmSync(path.join(memoryDir, scopeKey), { recursive: true, force: true })
  fs.rmSync(path.join(memoryDir, "personal"), { recursive: true, force: true })
})

afterEach(() => {
  process.env.OCTO_DISABLE_MEMORY = "1"
})

describe("M01/M06: 只读快照与按条目预算注入", () => {
  test("外部手编与删除立即生效(快照按目录指纹校验,不依赖进程内缓存)", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(
      scopeKey,
      [
        { action: "create", type: "project", topic: "snap_a", content: "原始内容", summary: "摘要A" },
        { action: "create", type: "project", topic: "snap_b", content: "第二条", summary: "摘要B" },
      ] as never[],
      now,
    )
    expect(persist.buildMergedInjection(scopeKey, 2000, false)).toContain("snap_a")

    // 外部直接改写 topic 文件(文件即真相)
    const file = path.join(persist.paths(scopeKey).topics, "snap_a.md")
    const raw = fs.readFileSync(file, "utf8").replace("摘要A", "外部改写的摘要")
    fs.writeFileSync(file, raw)
    const afterEdit = persist.buildMergedInjection(scopeKey, 2000, false)
    expect(afterEdit).toContain("外部改写的摘要")
    expect(afterEdit).not.toContain("摘要A")

    // 外部删除:不得从旧快照复活
    fs.rmSync(file)
    const afterDelete = persist.buildMergedInjection(scopeKey, 2000, false)
    expect(afterDelete).not.toContain("snap_a")
    expect(afterDelete).toContain("snap_b")
  })

  test("空作用域同样命中快照(不重复重建)", async () => {
    const { persist } = await import("@/memory/persist")
    const empty = MemoryScopeID.make("mem_runtime_empty")
    expect(persist.buildMergedInjection(empty, 2000, false)).toBeUndefined()
    const before = persist.snapshotStats().misses
    expect(persist.buildMergedInjection(empty, 2000, false)).toBeUndefined()
    expect(persist.snapshotStats().misses).toBe(before)
    expect(persist.snapshotStats().hits).toBeGreaterThan(0)
  })

  test("预算截断按条目进行:不产生半条记忆,提示含未展示条数", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(
      scopeKey,
      Array.from({ length: 20 }, (_, i) => ({
        action: "create",
        type: "reference",
        topic: `budget_${i}`,
        content: "详情",
        summary: "摘要".repeat(60),
      })) as never[],
      now,
    )
    const injected = persist.buildMergedInjection(scopeKey, 200, false)!
    expect(injected).toContain("已截断")
    expect(injected).toContain("未展示")
    // 每一行都是完整条目(以 "- (" 开头),没有半行残片
    const lines = injected.split("\n").filter((line) => line.startsWith("- ("))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line).toMatch(/^- \((user|feedback|project|reference)\) budget_\d+: /)

    // 单条就超预算:裁剪该行但保持一行一条的结构
    const tight = persist.buildMergedInjection(scopeKey, 5, false)!
    expect(tight).toContain("已截断")
    expect(tight.split("\n").filter((line) => line.startsWith("- (")).length).toBe(1)
  })
})

describe("M02: 有界增量读取", () => {
  const sessionID = SessionID.make("ses_memory_reader_probe")
  const projectID = "prj_memory_reader_probe" as never

  const seed = (input: { count: number; sameTime?: boolean; withToolParts?: boolean }) => {
    const now = Date.now()
    Database.use((db) =>
      db
        .insert(ProjectTable)
        .values({
          id: projectID,
          worktree: "/tmp",
          sandboxes: [],
          time_created: now,
          time_updated: now,
        })
        .onConflictDoNothing()
        .run(),
    )
    Database.use((db) =>
      db
        .insert(SessionTable)
        .values({
          id: sessionID,
          project_id: projectID,
          slug: "memory-reader",
          directory: "/tmp",
          title: "memory-reader",
          version: "1",
          time_created: now,
          time_updated: now,
        })
        .onConflictDoNothing()
        .run(),
    )
    Database.use((db) => db.delete(MessageTable).where(Database.eq(MessageTable.session_id, sessionID)).run())
    const ids: MessageID[] = []
    for (let i = 0; i < input.count; i++) {
      const id = MessageID.ascending()
      ids.push(id)
      const created = input.sameTime ? now : now + i
      Database.use((db) =>
        db
          .insert(MessageTable)
          .values({
            id,
            session_id: sessionID,
            time_created: created,
            time_updated: created,
            data: {
              role: i % 2 === 0 ? "user" : "assistant",
              time: { created },
              agent: "test",
              model: { providerID: "test", modelID: "test" },
            } as never,
          })
          .run(),
      )
      Database.use((db) =>
        db
          .insert(PartTable)
          .values({
            id: PartID.ascending(),
            session_id: sessionID,
            message_id: id,
            time_created: created,
            time_updated: created,
            data: { type: "text", text: `m${i}` } as never,
          })
          .run(),
      )
      if (input.withToolParts) {
        Database.use((db) =>
          db
            .insert(PartTable)
            .values({
              id: PartID.ascending(),
              session_id: sessionID,
              message_id: id,
              time_created: created,
              time_updated: created,
              data: { type: "tool", tool: "bash", state: { status: "completed", output: "x".repeat(5000) } } as never,
            })
            .run(),
        )
      }
    }
    return ids
  }

  test("无游标:有界回填窗口,升序,只投影 text parts", async () => {
    const { MemoryReader } = await import("@/memory/reader")
    seed({ count: 150, withToolParts: true })
    const page = MemoryReader.read({ sessionID, limit: 40, backfillLimit: 100 })
    expect(page.cursorStatus).toBe("initial")
    expect(page.messages.length).toBe(100)
    expect(page.hasMore).toBe(true)
    expect(page.enoughMessages).toBe(true)
    // 升序
    const times = page.messages.map((m) => m.info.time.created)
    expect([...times].sort((a, b) => a - b)).toEqual(times)
    // 工具输出不进内存(SQL 层只投影 text)
    for (const message of page.messages) expect(message.parts.every((p) => p.type === "text")).toBe(true)
    expect(page.latestUser?.role).toBe("user")
  })

  test("有效游标:只读游标之后的消息,窗口受 limit 约束", async () => {
    const { MemoryReader } = await import("@/memory/reader")
    const ids = seed({ count: 30 })
    const page = MemoryReader.read({ sessionID, cursor: ids[9], limit: 5, backfillLimit: 100 })
    expect(page.cursorStatus).toBe("valid")
    expect(page.messages.length).toBe(5)
    expect(page.hasMore).toBe(true)
    expect(page.messages[0]?.info.id).toBe(ids[10])
    expect(page.messages.at(-1)?.info.id).toBe(ids[14])
  })

  test("游标指向的消息已删除:有界回填恢复,不回退全量扫描", async () => {
    const { MemoryReader } = await import("@/memory/reader")
    seed({ count: 120 })
    const page = MemoryReader.read({ sessionID, cursor: "msg_deleted_cursor", limit: 40, backfillLimit: 100 })
    expect(page.cursorStatus).toBe("missing")
    expect(page.messages.length).toBe(100)
  })

  test("相同时间戳:keyset 不丢不重", async () => {
    const { MemoryReader } = await import("@/memory/reader")
    const ids = seed({ count: 12, sameTime: true })
    const first = MemoryReader.read({ sessionID, cursor: ids[4], limit: 4, backfillLimit: 100 })
    expect(first.messages.map((m) => m.info.id)).toEqual(ids.slice(5, 9))
    const second = MemoryReader.read({ sessionID, cursor: ids[8], limit: 4, backfillLimit: 100 })
    expect(second.messages.map((m) => m.info.id)).toEqual(ids.slice(9, 12).concat())
  })

  test("会话消息不足两条:enoughMessages=false(提取直接结束)", async () => {
    const { MemoryReader } = await import("@/memory/reader")
    seed({ count: 1 })
    const page = MemoryReader.read({ sessionID, limit: 40, backfillLimit: 100 })
    expect(page.enoughMessages).toBe(false)
  })
})

describe("M03: 进程级调度器", () => {
  test("全局并发上限 + 槽位归还(成功/失败/中断都不泄漏)", async () => {
    const { MemoryScheduler } = await import("@/memory/scheduler")
    MemoryScheduler.configure({ max: 1, maxWaiters: 8 })
    const first = await Effect.runPromise(MemoryScheduler.acquire())
    expect(first).toBeDefined()
    expect(MemoryScheduler.stats().active).toBe(1)

    // 第二个必须排队
    let secondAcquired = false
    const fiber = Effect.runFork(
      Effect.gen(function* () {
        const release = yield* MemoryScheduler.acquire()
        secondAcquired = true
        return release
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(secondAcquired).toBe(false)
    expect(MemoryScheduler.stats().pending).toBe(1)

    // 释放后排队者被唤醒
    first!()
    const second = await Effect.runPromise(Fiber.join(fiber))
    expect(secondAcquired).toBe(true)
    expect(MemoryScheduler.stats().active).toBe(1)
    second!()
    expect(MemoryScheduler.stats().active).toBe(0)
  })

  test("排队中被中断:不占槽位、不残留 waiter", async () => {
    const { MemoryScheduler } = await import("@/memory/scheduler")
    MemoryScheduler.configure({ max: 1, maxWaiters: 8 })
    const held = await Effect.runPromise(MemoryScheduler.acquire())
    const fiber = Effect.runFork(MemoryScheduler.acquire())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(MemoryScheduler.stats().pending).toBe(1)
    await Effect.runPromise(Fiber.interrupt(fiber))
    expect(MemoryScheduler.stats().pending).toBe(0)
    held!()
    expect(MemoryScheduler.stats().active).toBe(0)
  })

  test("队列满:返回 undefined 推迟(不静默丢弃)", async () => {
    const { MemoryScheduler } = await import("@/memory/scheduler")
    MemoryScheduler.configure({ max: 1, maxWaiters: 1 })
    const held = await Effect.runPromise(MemoryScheduler.acquire())
    const queued = Effect.runFork(MemoryScheduler.acquire())
    await new Promise((resolve) => setTimeout(resolve, 20))
    const deferred = await Effect.runPromise(MemoryScheduler.acquire())
    expect(deferred).toBeUndefined()
    held!()
    const release = await Effect.runPromise(Fiber.join(queued))
    release!()
    MemoryScheduler.configure({ max: 2, maxWaiters: 128 })
    expect(MemoryScheduler.stats().active).toBe(0)
  })
})
