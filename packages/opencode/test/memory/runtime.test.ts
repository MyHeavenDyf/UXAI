import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Effect, Exit, Fiber, Scope } from "effect"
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
  test("外部直接改写或删除 topic 文件:注入以索引文件为准,索引校准后生效", async () => {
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

    // 外部直接改写 topic 文件(绕过程序写入):注入读取的是索引文件,改写不会立即反映
    const file = path.join(persist.paths(scopeKey).topics, "snap_a.md")
    const raw = fs.readFileSync(file, "utf8").replace("摘要A", "外部改写的摘要")
    fs.writeFileSync(file, raw)
    expect(persist.buildMergedInjection(scopeKey, 2000, false)).not.toContain("外部改写的摘要")
    // 索引校准(后台记忆任务启动时执行)按当前 topic 文件重建索引,改写随之生效
    expect(await persist.reconcileIndex(scopeKey)).toBe(true)
    const afterEdit = persist.buildMergedInjection(scopeKey, 2000, false)
    expect(afterEdit).toContain("外部改写的摘要")
    expect(afterEdit).not.toContain("摘要A")

    // 外部删除:校准后索引不再包含该条,不得从旧索引复活
    fs.rmSync(file)
    expect(await persist.reconcileIndex(scopeKey)).toBe(true)
    const afterDelete = persist.buildMergedInjection(scopeKey, 2000, false)
    expect(afterDelete).not.toContain("snap_a")
    expect(afterDelete).toContain("snap_b")
  })

  test("空作用域同样命中快照(不重复重建)", async () => {
    const { persist } = await import("@/memory/persist")
    const empty = MemoryScopeID.make("mem_runtime_empty")
    expect(persist.buildMergedInjection(empty, 2000, false)).toBeUndefined()
    persist.snapshotRows(empty)
    const before = persist.snapshotStats().misses
    persist.snapshotRows(empty)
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
    // 预算含说明文字(声明/目录路径/查看详情的指引):450 放不下 20 条长摘要,但仍能容纳若干条完整条目
    const injected = persist.buildMergedInjection(scopeKey, 450, false)!
    expect(injected).toContain("已截断")
    expect(injected).toContain("未展示")
    // 截断提示给出完整索引文件的绝对路径(未展示的记忆只出现在索引文件里,可直接用 read 工具读取)
    expect(injected).toContain(`完整索引可用 read 工具读取 ${path.join(memoryDir, scopeKey, "MEMORY.md")}`)
    // 每一行都是完整条目(以 "- (" 开头),没有半行残片
    const lines = injected.split("\n").filter((line) => line.startsWith("- ("))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line).toMatch(/^- \((user|feedback|project|reference)\) budget_\d+: /)

    // 预算连最小结构(前缀 + 截断标记)都放不下:整段不注入,绝不超预算
    // (旧行为会注入约 174 token 的块,超出 budget 数十倍)
    expect(persist.buildMergedInjection(scopeKey, 5, false)).toBeUndefined()
  })

  test("外部同长度改写(恢复 mtime)仍被 ctime/ino/mode 指纹检出", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "sig_probe", content: "正文", summary: "AAAA" }] as never[],
      now,
    )
    // 快照缓存(列表与提取摘要使用)按目录指纹校验
    expect(persist.list(scopeKey)[0]?.summary).toBe("AAAA")
    const file = path.join(persist.paths(scopeKey).topics, "sig_probe.md")
    const original = fs.readFileSync(file, "utf8")
    const stat = fs.statSync(file)
    // 同长度内容替换,并把 mtime 复原成旧值(旧实现只看 mtime+size 会漏检)
    fs.writeFileSync(file, original.replace("summary: AAAA", "summary: BBBB"))
    fs.utimesSync(file, stat.atime, stat.mtime)
    expect(persist.list(scopeKey)[0]?.summary).toBe("BBBB")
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

  test("权限变更后索引不可读(安全降级为不注入,不使用缓存);clear 后不再注入", async () => {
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

    // 重新写入并缓存后,把作用域目录改为不可读(索引文件 MEMORY.md 无法读取):
    // 必须安全降级为空,不得吐出缓存内容
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "perm_probe2", content: "权限探针2", summary: "SP2" }] as never[],
      now + 1000,
    )
    expect(persist.buildMergedInjection(scopeKey, 2000, false)).toContain("perm_probe2")
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const dir = path.join(memoryDir, scopeKey)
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
    for (const budget of [300, 450, 500, 1000, 2000]) {
      // 预算连说明文字与截断提示都放不下时不注入(300 可能落入这种情况);有注入则不超过预算
      const injected = persist.buildMergedInjection(scopeKey, budget, false)
      if (injected) expect(Token.estimate(injected)).toBeLessThanOrEqual(budget)
    }
    expect(persist.buildMergedInjection(scopeKey, 450, false)!).toContain("已截断")
  })

  test("硬预算:低预算(不足以容纳最小结构)时不注入,注入则不超过 budget", async () => {
    const { persist } = await import("@/memory/persist")
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "low_budget", content: "内容", summary: "摘要" }] as never[],
      Date.now(),
    )
    for (const budget of [50, 100, 150, 200, 250]) {
      const injected = persist.buildMergedInjection(scopeKey, budget, false)
      if (injected) expect(Token.estimate(injected)).toBeLessThanOrEqual(budget)
    }
  })

  test("提取摘要:首条超长记忆不再让摘要整段为空,其余 topic 仍可见", async () => {
    const { persist } = await import("@/memory/persist")
    await persist.applyActions(
      scopeKey,
      [
        { action: "create", type: "user", topic: "long_core", content: "用".repeat(1990), summary: "s" },
        { action: "create", type: "project", topic: "short_a", content: "短内容A", summary: "摘要A" },
        { action: "create", type: "project", topic: "short_b", content: "短内容B", summary: "摘要B" },
      ] as never[],
      Date.now(),
    )
    const digest = persist.existingDigest(scopeKey, 2000)!
    expect(digest).toContain("long_core")
    expect(digest).toContain("short_a")
    expect(digest).toContain("short_b")
    expect(digest.length).toBeLessThanOrEqual(2000)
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
              ...(i % 2 === 1 ? { finish: "end_turn", time: { created, completed: created } } : {}),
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

  test("稳定水位:尾部未完成 assistant 及其 parent 用户消息不被读取,完成后才读取", async () => {
    const { MemoryReader } = await import("@/memory/reader")
    const ids = seed({ count: 4 })
    const now = Date.now() + 10_000
    const uNew = MessageID.ascending()
    const aNew = MessageID.ascending()
    const insertMsg = (id: typeof uNew, created: number, data: Record<string, unknown>) =>
      Database.use((db) =>
        db
          .insert(MessageTable)
          .values({
            id,
            session_id: sessionID,
            time_created: created,
            time_updated: created,
            data: data as never,
          })
          .run(),
      )
    insertMsg(uNew, now, {
      role: "user",
      time: { created: now },
      agent: "test",
      model: { providerID: "test", modelID: "test" },
    })
    insertMsg(aNew, now + 1, {
      role: "assistant",
      parentID: uNew,
      time: { created: now + 1 },
      agent: "test",
      model: { providerID: "test", modelID: "test" },
    })
    // 仅存在未完成轮次 → 不读取、不推进
    const blocked = MemoryReader.read({ sessionID, cursor: ids[3], limit: 40, backfillLimit: 100 })
    expect(blocked.messages.length).toBe(0)
    expect(blocked.hasMore).toBe(false)
    // assistant 完成(finish 写入)后可读取整轮(user + assistant)
    Database.use((db) =>
      db
        .update(MessageTable)
        .set({
          data: {
            role: "assistant",
            parentID: uNew,
            time: { created: now + 1, completed: now + 2 },
            finish: "end_turn",
            agent: "test",
            model: { providerID: "test", modelID: "test" },
          } as never,
        })
        .where(Database.eq(MessageTable.id, aNew))
        .run(),
    )
    const ready = MemoryReader.read({ sessionID, cursor: ids[3], limit: 40, backfillLimit: 100 })
    expect(ready.messages.map((m) => m.info.id)).toEqual([uNew, aNew])
  })

  // 落库后未进入 process(processor.create / prepareRequest 抛错)或流式期间进程被杀,
  // 会留下永不收尾的 assistant:它必须不再当水位,否则其后的新消息被永久挡在游标外
  const insertMsg = (id: MessageID, created: number, data: Record<string, unknown>) =>
    Database.use((db) =>
      db
        .insert(MessageTable)
        .values({ id, session_id: sessionID, time_created: created, time_updated: created, data: data as never })
        .run(),
    )
  const userRow = (created: number) => ({
    role: "user",
    time: { created },
    agent: "test",
    model: { providerID: "test", modelID: "test" },
  })
  const assistantRow = (created: number, parentID: MessageID, completed?: number) => ({
    role: "assistant",
    parentID,
    time: completed === undefined ? { created } : { created, completed },
    ...(completed === undefined ? {} : { finish: "end_turn" }),
    agent: "test",
    model: { providerID: "test", modelID: "test" },
  })

  test("孤儿未完成 assistant 位于历史中间:其后的新消息仍可读取(不永久卡住)", async () => {
    const { MemoryReader } = await import("@/memory/reader")
    const ids = seed({ count: 2 })
    const now = Date.now() + 10_000
    const uOrphan = MessageID.ascending()
    const aOrphan = MessageID.ascending()
    const uAfter = MessageID.ascending()
    const aAfter = MessageID.ascending()
    insertMsg(uOrphan, now, userRow(now))
    insertMsg(aOrphan, now + 1, assistantRow(now + 1, uOrphan))
    insertMsg(uAfter, now + 2, userRow(now + 2))
    insertMsg(aAfter, now + 3, assistantRow(now + 3, uAfter, now + 4))

    const out = MemoryReader.read({ sessionID, cursor: ids[1], limit: 40, backfillLimit: 100 })
    expect(out.messages.map((m) => m.info.id)).toEqual([uOrphan, aOrphan, uAfter, aAfter])
  })

  test("孤儿未完成 assistant 恰在窗口边界且窗口后还有消息:不做水位", async () => {
    const { MemoryReader } = await import("@/memory/reader")
    const ids = seed({ count: 2 })
    const now = Date.now() + 10_000
    const uOrphan = MessageID.ascending()
    const aOrphan = MessageID.ascending()
    const uAfter = MessageID.ascending()
    const aAfter = MessageID.ascending()
    insertMsg(uOrphan, now, userRow(now))
    insertMsg(aOrphan, now + 1, assistantRow(now + 1, uOrphan))
    insertMsg(uAfter, now + 2, userRow(now + 2))
    insertMsg(aAfter, now + 3, assistantRow(now + 3, uAfter, now + 4))

    // limit=2:窗口恰为孤儿这一轮,page.more=true(后面还有消息)→ 不当水位
    const out = MemoryReader.read({ sessionID, cursor: ids[1], limit: 2, backfillLimit: 100 })
    expect(out.messages.map((m) => m.info.id)).toEqual([uOrphan, aOrphan])
    expect(out.hasMore).toBe(true)
  })

  test("回填路径:会话末尾仍是未完成 assistant 时仍被水位挡住", async () => {
    const { MemoryReader } = await import("@/memory/reader")
    const ids = seed({ count: 2 })
    const now = Date.now() + 10_000
    const uTail = MessageID.ascending()
    const aTail = MessageID.ascending()
    insertMsg(uTail, now, userRow(now))
    insertMsg(aTail, now + 1, assistantRow(now + 1, uTail))

    const out = MemoryReader.read({ sessionID, limit: 40, backfillLimit: 100 })
    expect(out.messages.map((m) => m.info.id)).toEqual(ids)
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

describe("第二轮评审回归", () => {
  test("慢任务长期占槽时排队者可立即取消,不等待占槽任务结束", async () => {
    const { MemoryScheduler } = await import("@/memory/scheduler")
    MemoryScheduler.configure({ max: 1, maxWaiters: 8 })
    const holder = Effect.runFork(MemoryScheduler.withPermit(Effect.sleep("5 seconds")))
    await new Promise((resolve) => setTimeout(resolve, 30))
    const queued = Effect.runFork(MemoryScheduler.withPermit(Effect.sleep("5 seconds")))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(MemoryScheduler.stats().active).toBe(1)
    expect(MemoryScheduler.stats().pending).toBe(1)
    const started = performance.now()
    await Effect.runPromise(Fiber.interrupt(queued))
    expect(performance.now() - started).toBeLessThan(300)
    expect(MemoryScheduler.stats().pending).toBe(0)
    expect(MemoryScheduler.stats().active).toBe(1)
    await Effect.runPromise(Fiber.interrupt(holder))
    expect(MemoryScheduler.stats().active).toBe(0)
    MemoryScheduler.configure({ max: 2, maxWaiters: 128 })
  })

  test("目录销毁(Scope 关闭)时排队中的提取立即取消并回收 waiter", async () => {
    const { MemoryScheduler } = await import("@/memory/scheduler")
    MemoryScheduler.configure({ max: 1, maxWaiters: 8 })
    const holder = Effect.runFork(MemoryScheduler.withPermit(Effect.sleep("5 seconds")))
    await new Promise((resolve) => setTimeout(resolve, 30))
    const scope = Effect.runSync(Scope.make())
    await Effect.runPromise(Effect.forkIn(scope)(MemoryScheduler.withPermit(Effect.sleep("5 seconds"))))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(MemoryScheduler.stats().pending).toBe(1)
    const started = performance.now()
    await Effect.runPromise(Scope.close(scope, Exit.void))
    expect(performance.now() - started).toBeLessThan(300)
    expect(MemoryScheduler.stats().pending).toBe(0)
    await Effect.runPromise(Fiber.interrupt(holder))
    expect(MemoryScheduler.stats().active).toBe(0)
    MemoryScheduler.configure({ max: 2, maxWaiters: 128 })
  })

  test("默认 maxWaiters=128:1500 个任务排队/推迟恢复/资源回收", async () => {
    const { MemoryScheduler } = await import("@/memory/scheduler")
    MemoryScheduler.configure({ max: 2, maxWaiters: 128 })
    let done = 0
    let deferred = 0
    const runOne = (): Effect.Effect<void> =>
      Effect.gen(function* () {
        for (;;) {
          const result = yield* MemoryScheduler.withPermit(Effect.sleep("1 millis"))
          if (result.deferred) {
            deferred++
            yield* Effect.sleep("2 millis")
            continue
          }
          done++
          return
        }
      })
    await Effect.runPromise(Effect.all(Array.from({ length: 1500 }, () => runOne()), { concurrency: "unbounded" }))
    expect(done).toBe(1500)
    expect(deferred).toBeGreaterThan(0)
    expect(MemoryScheduler.stats().active).toBe(0)
    expect(MemoryScheduler.stats().pending).toBe(0)
    MemoryScheduler.configure({ max: 2, maxWaiters: 128 })
  }, 60_000)

  test("会话调度状态总量受限:超过上限淘汰空闲状态,保留运行/待处理状态", async () => {
    const { pruneRunStates, MAX_RUN_STATES } = await import("@/memory/worker")
    const runs = new Map<string, { running: boolean; pending: boolean; scheduled: boolean }>()
    for (let i = 0; i < MAX_RUN_STATES; i++) runs.set(`s${i}`, { running: false, pending: false, scheduled: false })
    runs.set("active", { running: true, pending: false, scheduled: false })
    runs.set("waiting", { running: false, pending: false, scheduled: true })
    pruneRunStates(runs)
    expect(runs.size).toBeLessThanOrEqual(MAX_RUN_STATES)
    expect(runs.has("active")).toBe(true)
    expect(runs.has("waiting")).toBe(true)
  })

  test("writeCursor 返回明确结果:成功 ok,失败 false 且不吞掉", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make(`mem_cursor_result_${Date.now()}`)
    try {
      expect(persist.writeCursor(scope, "ses_cursor_probe", "msg_1").ok).toBe(true)
      expect(persist.readCursor(scope, "ses_cursor_probe")).toBe("msg_1")
      // 让 .cursors 路径被普通文件占用 → mkdir 失败 → 返回失败结果
      const cursorDir = persist.paths(scope).cursors
      fs.rmSync(cursorDir, { recursive: true, force: true })
      fs.mkdirSync(path.dirname(cursorDir), { recursive: true })
      fs.writeFileSync(cursorDir, "blocked")
      const failed = persist.writeCursor(scope, "ses_cursor_probe", "msg_2")
      expect(failed.ok).toBe(false)
      if (!failed.ok) expect(failed.error.length).toBeGreaterThan(0)
      expect(persist.readCursor(scope, "ses_cursor_probe")).toBeUndefined()
      // 恢复路径后可再次成功写入(幂等重试)
      fs.rmSync(cursorDir, { force: true })
      expect(persist.writeCursor(scope, "ses_cursor_probe", "msg_2").ok).toBe(true)
      expect(persist.readCursor(scope, "ses_cursor_probe")).toBe("msg_2")
    } finally {
      fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
    }
  })

  test("批次 Token 硬预算:多个 Text Part 共享同一预算,不各自耗尽", async () => {
    const { boundTextMessages } = await import("@/memory/extract")
    const msg = {
      info: {
        id: "msg_multi_part",
        role: "user",
        sessionID: "ses_x",
        agent: "build",
        model: { providerID: "test", modelID: "test" },
        time: { created: 1 },
      },
      parts: [
        { id: "p1", type: "text", text: "甲".repeat(200), sessionID: "ses_x", messageID: "msg_multi_part" },
        { id: "p2", type: "text", text: "乙".repeat(200), sessionID: "ses_x", messageID: "msg_multi_part" },
        { id: "p3", type: "text", text: "丙".repeat(200), sessionID: "ses_x", messageID: "msg_multi_part" },
      ],
    } as never
    const budget = 120
    const out = boundTextMessages([msg], budget)
    const total = out.reduce(
      (sum, m) => sum + m.parts.reduce((n, p) => n + (p.type === "text" ? Token.estimate(p.text) : 0), 0),
      0,
    )
    expect(total).toBeLessThanOrEqual(budget)
  })

  test("缓存实际字节上限:按行数据字节淘汰 LRU", async () => {
    const { persist } = await import("@/memory/persist")
    const scopeA = MemoryScopeID.make(`mem_bytes_a_${Date.now()}`)
    const scopeB = MemoryScopeID.make(`mem_bytes_b_${Date.now()}`)
    try {
      fs.rmSync(path.join(memoryDir, scopeA), { recursive: true, force: true })
      fs.rmSync(path.join(memoryDir, scopeB), { recursive: true, force: true })
      const big = "长".repeat(200)
      await persist.applyActions(scopeA, [{ action: "create", type: "project", topic: "big_a", content: big, summary: "s" }] as never[], Date.now())
      await persist.applyActions(scopeB, [{ action: "create", type: "project", topic: "big_b", content: big, summary: "s" }] as never[], Date.now())
      persist.setSnapshotLimitsForTest({ maxBytes: 1000 })
      try {
        persist.snapshotRows(scopeA)
        expect(persist.snapshotStats().bytes).toBeGreaterThan(0)
        persist.snapshotRows(scopeB)
        expect(persist.snapshotStats().bytes).toBeLessThanOrEqual(1000)
        expect(persist.snapshotStats().scopes).toBeGreaterThanOrEqual(1)
      } finally {
        persist.setSnapshotLimitsForTest({})
      }
    } finally {
      fs.rmSync(path.join(memoryDir, scopeA), { recursive: true, force: true })
      fs.rmSync(path.join(memoryDir, scopeB), { recursive: true, force: true })
    }
  })

  test("ensureSince 已有合法水位且无遗留临时文件时不取锁、不失效个人快照", async () => {
    const { persist } = await import("@/memory/persist")
    await persist.applyActions(
      persist.PERSONAL_SCOPE_ID,
      [{ action: "create", type: "user", topic: "since_probe", content: "个人偏好", summary: "S" }] as never[],
      Date.now(),
    )
    const first = await persist.ensureSince(persist.PERSONAL_SCOPE_ID)
    expect(first.status).toBe("valid")
    expect(persist.buildMergedInjection(scopeKey, 2000, true)).toContain("since_probe")
    // 触发一次个人快照命中(注入不经过快照缓存,这里直接读取快照)
    persist.snapshotRows(persist.PERSONAL_SCOPE_ID)
    const before = persist.snapshotStats().misses
    await persist.ensureSince(persist.PERSONAL_SCOPE_ID)
    persist.snapshotRows(persist.PERSONAL_SCOPE_ID)
    expect(persist.snapshotStats().misses).toBe(before)
  })
})

describe("第四轮评审回归", () => {
  test("待写游标:写 -> 读 -> 清,恢复后不再触发 LLM;内存兜底同进程可见", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make(`mem_pending_cursor_${Date.now()}`)
    try {
      expect(persist.readPendingCursor(scope, "ses_p")).toBeUndefined()
      expect(persist.writePendingCursor(scope, "ses_p", "msg_pending", 7).ok).toBe(true)
      expect(persist.readPendingCursor(scope, "ses_p")).toEqual({ messageID: "msg_pending", epoch: 7 })
      persist.clearPendingCursor(scope, "ses_p")
      expect(persist.readPendingCursor(scope, "ses_p")).toBeUndefined()
    } finally {
      fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
    }
  })

  test("待写游标恢复:epoch 一致才恢复;accept 拒绝则丢弃", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make(`mem_pending_recover_${Date.now()}`)
    try {
      const epoch = persist.readEpochForTest(scope)
      expect(persist.writePendingCursor(scope, "ses_ok", "msg_ok", epoch).ok).toBe(true)
      expect(await persist.recoverPendingCursor(scope, "ses_ok", () => true)).toEqual({
        cursor: "msg_ok",
        recovered: true,
      })
      expect(persist.readCursor(scope, "ses_ok")).toBe("msg_ok")
      expect(persist.readPendingCursor(scope, "ses_ok")).toBeUndefined()

      // 单调性拒绝:sidecar 丢弃,游标不动
      expect(persist.writePendingCursor(scope, "ses_no", "msg_no", epoch).ok).toBe(true)
      expect(await persist.recoverPendingCursor(scope, "ses_no", () => false)).toEqual({
        cursor: undefined,
        recovered: false,
      })
      expect(persist.readCursor(scope, "ses_no")).toBeUndefined()
      expect(persist.readPendingCursor(scope, "ses_no")).toBeUndefined()
    } finally {
      fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
    }
  })

  // pendingCursorMemory 是进程级缓存:进程 B 的 clear() 清不掉进程 A 内存里的待写游标,
  // 只能靠 epoch 判定「写 sidecar 之后发生过清空」,否则旧游标会被恢复、清空前消息被跳过
  test("跨进程清空:其他进程内存里的旧待写游标不被恢复(epoch 不一致即丢弃)", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make(`mem_pending_xproc_${Date.now()}`)
    const dir = path.join(memoryDir, scope)
    try {
      // 进程 A:提交成功、游标写失败 → 待写游标进内存 + 磁盘
      const epoch = persist.readEpochForTest(scope)
      expect(persist.writePendingCursor(scope, "ses_x", "msg_before_clear", epoch).ok).toBe(true)
      // 进程 B 执行 clear():bump epoch、删游标与 sidecar(进程 A 的内存缓存不动)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, ".epoch"), String(Math.max(Date.now(), epoch + 1)))
      fs.rmSync(path.join(dir, ".cursors"), { recursive: true, force: true })
      fs.rmSync(path.join(dir, ".pending-cursors"), { recursive: true, force: true })
      // 进程 A 下次提取:内存里仍有旧待写游标,但 epoch 已变 → 丢弃,游标不恢复
      expect(await persist.recoverPendingCursor(scope, "ses_x", () => true)).toEqual({
        cursor: undefined,
        recovered: false,
      })
      expect(persist.readCursor(scope, "ses_x")).toBeUndefined()
      expect(persist.readPendingCursor(scope, "ses_x")).toBeUndefined()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test("clear 连带清理待写游标:磁盘 sidecar 与内存兜底都不残留", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make(`mem_clear_pending_${Date.now()}`)
    const other = MemoryScopeID.make(`mem_clear_pending_other_${Date.now()}`)
    try {
      await persist.applyActions(
        scope,
        [{ action: "create", type: "project", topic: "clear_pending", content: "c", summary: "s" }] as never[],
        Date.now(),
      )
      const epoch = persist.readEpochForTest(scope)
      expect(persist.writePendingCursor(scope, "ses_a", "msg_before_clear", epoch).ok).toBe(true)
      expect(persist.writePendingCursor(other, "ses_b", "msg_other_scope", persist.readEpochForTest(other)).ok).toBe(true)
      expect(await persist.clear(scope)).toBe(true)
      // 本作用域的 sidecar 与内存兜底都清掉:否则下次提取会把游标推到清空前位置
      expect(persist.readPendingCursor(scope, "ses_a")).toBeUndefined()
      // 其他作用域不受影响
      expect(persist.readPendingCursor(other, "ses_b")?.messageID).toBe("msg_other_scope")
    } finally {
      persist.clearPendingCursor(other, "ses_b")
      fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
      fs.rmSync(path.join(memoryDir, other), { recursive: true, force: true })
    }
  })

  test("缓存容量边界:超大作用域不缓存(仍可读取),缓存总量不突破上限", async () => {
    const { persist } = await import("@/memory/persist")
    const scopeHuge = MemoryScopeID.make(`mem_oversize_${Date.now()}`)
    const scopeTight = MemoryScopeID.make(`mem_tight_${Date.now()}`)
    try {
      fs.rmSync(path.join(memoryDir, scopeHuge), { recursive: true, force: true })
      fs.rmSync(path.join(memoryDir, scopeTight), { recursive: true, force: true })
      persist.resetSnapshotCacheForTest()
      await persist.applyActions(
        scopeHuge,
        [{ action: "create", type: "project", topic: "huge_topic", content: "长".repeat(300), summary: "s" }] as never[],
        Date.now(),
      )
      persist.setSnapshotLimitsForTest({ maxBytes: 100 })
      // 超大作用域:仍返回读取结果,但不进入缓存
      expect(persist.snapshotRows(scopeHuge).map((row) => row.topic)).toEqual(["huge_topic"])
      expect(persist.snapshotStats().bytes).toBeLessThanOrEqual(100)
      expect(persist.snapshotStats().scopes).toBe(0)

      // 足够小的作用域:进入缓存,总量不越界
      await persist.applyActions(
        scopeTight,
        [{ action: "create", type: "project", topic: "tight", content: "正文", summary: "s" }] as never[],
        Date.now(),
      )
      persist.setSnapshotLimitsForTest({ maxBytes: 360 })
      expect(persist.snapshotRows(scopeTight).map((row) => row.topic)).toEqual(["tight"])
      expect(persist.snapshotStats().bytes).toBeLessThanOrEqual(360)
      expect(persist.snapshotStats().scopes).toBe(1)
    } finally {
      persist.setSnapshotLimitsForTest({})
      persist.resetSnapshotCacheForTest()
      fs.rmSync(path.join(memoryDir, scopeHuge), { recursive: true, force: true })
      fs.rmSync(path.join(memoryDir, scopeTight), { recursive: true, force: true })
    }
  })

  test("确定性授予瞬间取消:释放与中断紧邻执行,不泄漏槽位与 waiter", async () => {
    const { MemoryScheduler } = await import("@/memory/scheduler")
    MemoryScheduler.configure({ max: 1, maxWaiters: 8 })
    for (let i = 0; i < 20; i++) {
      const held = await Effect.runPromise(MemoryScheduler.acquire())
      expect(held).toBeDefined()
      const waiter = Effect.runFork(MemoryScheduler.withPermit(Effect.never))
      for (let spin = 0; spin < 100 && MemoryScheduler.stats().pending === 0; spin++) {
        await new Promise((resolve) => setTimeout(resolve, 0))
      }
      expect(MemoryScheduler.stats().pending).toBe(1)
      // 同一同步步骤内:先授予槽位,再立即中断(授予瞬间取消)
      held!()
      const interrupt = Effect.runFork(Fiber.interrupt(waiter))
      await Effect.runPromise(Fiber.join(interrupt))
      expect(MemoryScheduler.stats().active).toBe(0)
      expect(MemoryScheduler.stats().pending).toBe(0)
    }
    MemoryScheduler.configure({ max: 2, maxWaiters: 128 })
  })
})
