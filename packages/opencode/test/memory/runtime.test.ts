import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Effect, Fiber } from "effect"
import { Global } from "@opencode-ai/core/global"
import { Database } from "@/storage/db"
import { MessageTable, PartTable, SessionTable } from "@/session/session.sql"
import { ProjectTable } from "@/project/project.sql"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { MessageV2 } from "@/session/message-v2"
import { Token } from "@/util/token"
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

  test("外部同长度改写(恢复 mtime)仍被 ctime/ino/mode 指纹检出", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "sig_probe", content: "正文", summary: "AAAA" }] as never[],
      now,
    )
    expect(persist.buildMergedInjection(scopeKey, 2000, false)).toContain("AAAA")
    const file = path.join(persist.paths(scopeKey).topics, "sig_probe.md")
    const original = fs.readFileSync(file, "utf8")
    const stat = fs.statSync(file)
    // 同长度内容替换,并把 mtime 复原成旧值(旧实现只看 mtime+size 会漏检)
    fs.writeFileSync(file, original.replace("summary: AAAA", "summary: BBBB"))
    fs.utimesSync(file, stat.atime, stat.mtime)
    const after = persist.buildMergedInjection(scopeKey, 2000, false)
    expect(after).toContain("BBBB")
    expect(after).not.toContain("AAAA")
  })

  test("applyActions 删除使快照失效(已删除内容不复活)", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(
      scopeKey,
      [
        { action: "create", type: "project", topic: "del_a", content: "保留", summary: "SA" },
        { action: "create", type: "project", topic: "del_b", content: "删除我", summary: "SB" },
      ] as never[],
      now,
    )
    expect(persist.buildMergedInjection(scopeKey, 2000, false)).toContain("del_b")
    await persist.applyActions(
      scopeKey,
      [{ action: "delete", topic: "del_b" }] as never[],
      now + 1000,
    )
    const after = persist.buildMergedInjection(scopeKey, 2000, false)
    expect(after).not.toContain("del_b")
    expect(after).toContain("del_a")
  })

  test("权限变更后不返回过期快照(读取失败安全降级为不注入);clear 后不再注入", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "perm_probe", content: "权限探针", summary: "SP" }] as never[],
      now,
    )
    expect(persist.buildMergedInjection(scopeKey, 2000, false)).toContain("perm_probe")
    expect(await persist.clear(scopeKey)).toBe(true)
    expect(persist.buildMergedInjection(scopeKey, 2000, false)).toBeUndefined()

    // 重新写入并缓存后,把 topics 目录改为不可读:必须安全降级为空,不得吐出缓存内容
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "perm_probe2", content: "权限探针2", summary: "SP2" }] as never[],
      now + 1000,
    )
    expect(persist.buildMergedInjection(scopeKey, 2000, false)).toContain("perm_probe2")
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const dir = persist.paths(scopeKey).topics
      fs.chmodSync(dir, 0o000)
      try {
        expect(persist.buildMergedInjection(scopeKey, 2000, false)).toBeUndefined()
      } finally {
        fs.chmodSync(dir, 0o755)
      }
      expect(persist.buildMergedInjection(scopeKey, 2000, false)).toContain("perm_probe2")
    }
  })

  test("硬预算:包装文本计入总预算,输出估算 token 不超过 budget", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(
      scopeKey,
      Array.from({ length: 30 }, (_, i) => ({
        action: "create",
        type: "project",
        topic: `hard_budget_${i}`,
        content: `内容${i}`,
        summary: `摘要${"长".repeat(40)}`,
      })) as never[],
      now,
    )
    for (const budget of [300, 500, 1000, 2000]) {
      const injected = persist.buildMergedInjection(scopeKey, budget, false)!
      expect(Token.estimate(injected)).toBeLessThanOrEqual(budget)
    }
    expect(persist.buildMergedInjection(scopeKey, 300, false)!).toContain("已截断")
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

  test("EXPLAIN QUERY PLAN:游标查询用 (time_created,id) 复合列范围直接定位索引区间", async () => {
    seed({ count: 20 })
    const details = MessageV2.explainReadWindow({
      sessionID,
      after: { id: "msg_cursor", time: 1000 },
      limit: 40,
    })
    const joined = details.join("\n")
    expect(joined).toContain("message_session_time_created_id_idx")
    // 复合列范围比较:直接定位到 (time_created,id) > (?,?) 的索引区间
    expect(joined.replace(/\s+/g, "")).toContain("(time_created,id)>(?,?)")
    // 不得退化为会话级全量扫描或临时排序
    expect(details.some((detail) => detail.trim() === "SCAN message")).toBe(false)
    expect(details.some((detail) => detail.includes("USE TEMP B-TREE"))).toBe(false)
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

  test("100 轮取消压测(排队中 / 授予瞬间 / 执行中):无槽位与 waiter 泄漏", async () => {
    const { MemoryScheduler } = await import("@/memory/scheduler")
    MemoryScheduler.configure({ max: 1, maxWaiters: 16 })
    for (let round = 0; round < 100; round++) {
      const holder = Effect.runFork(MemoryScheduler.withPermit(Effect.sleep("3 millis")))
      const waiters = Array.from({ length: 3 }, () =>
        Effect.runFork(MemoryScheduler.withPermit(Effect.sleep("2 millis"))),
      )
      // 在占用 3ms 左右的授予瞬间附近取消不同 waiter
      await new Promise((resolve) => setTimeout(resolve, 1 + (round % 4)))
      await Effect.runPromise(Fiber.interrupt(waiters[round % 3]!))
      if (round % 5 === 0) await Effect.runPromise(Fiber.interrupt(holder))
      await Promise.all([holder, ...waiters].map((fiber) => Effect.runPromise(Fiber.await(fiber))))
    }
    expect(MemoryScheduler.stats().active).toBe(0)
    expect(MemoryScheduler.stats().pending).toBe(0)
    MemoryScheduler.configure({ max: 2, maxWaiters: 128 })
  }, 30_000)

  test("1500 个并发任务(30 目录 × 50 会话):全局并发不超过上限,队列无残留", async () => {
    const { MemoryScheduler } = await import("@/memory/scheduler")
    MemoryScheduler.configure({ max: 2, maxWaiters: 2000 })
    let active = 0
    let peak = 0
    let done = 0
    const results = await Effect.runPromise(
      Effect.all(
        Array.from({ length: 1500 }, () =>
          MemoryScheduler.withPermit(
            Effect.sync(() => {
              active++
              peak = Math.max(peak, active)
            }).pipe(
              Effect.andThen(Effect.sleep("1 millis")),
              Effect.ensuring(
                Effect.sync(() => {
                  active--
                  done++
                }),
              ),
            ),
          ),
        ),
        { concurrency: "unbounded" },
      ),
    )
    expect(results.every((result) => result.deferred === false)).toBe(true)
    expect(done).toBe(1500)
    expect(peak).toBeLessThanOrEqual(2)
    expect(MemoryScheduler.stats().active).toBe(0)
    expect(MemoryScheduler.stats().pending).toBe(0)
    MemoryScheduler.configure({ max: 2, maxWaiters: 128 })
  })
})
