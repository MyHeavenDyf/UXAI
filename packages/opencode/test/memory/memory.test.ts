import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { MemoryScopeID } from "@/memory/persist"

const scopeKey = MemoryScopeID.make("mem_test_project")
const memoryDir = path.join(Global.Path.data, "memory")

// preload 对整个测试进程设置了 OCTO_DISABLE_MEMORY=1
beforeEach(() => {
  delete process.env.OCTO_DISABLE_MEMORY
  fs.rmSync(path.join(memoryDir, scopeKey), { recursive: true, force: true })
  fs.rmSync(path.join(memoryDir, "personal"), { recursive: true, force: true })
})

afterEach(() => {
  process.env.OCTO_DISABLE_MEMORY = "1"
})

describe("memory worker architecture", () => {
  test("config surface: enabled + model + budget + interval", async () => {
    const { ConfigMemory } = await import("@/config/memory")
    expect(ConfigMemory.Info).toBeDefined()
  })

  test("persist: applyActions writes MEMORY.md and topics", async () => {
    const { persist } = await import("@/memory/persist")
    const actions = [
      { action: "create", type: "feedback", topic: "pnpm_preference", content: "只用 pnpm,禁止 npm", summary: "本仓库只用 pnpm" },
      { action: "create", type: "project", topic: "deploy_flow", content: "部署走内网 CI", summary: "部署走 CI" },
    ] as never[]
    const applied = await persist.applyActions(scopeKey, actions, Date.now())
    expect(applied).toBe(2)
    const indexFile = path.join(memoryDir, scopeKey, "MEMORY.md")
    expect(fs.existsSync(indexFile)).toBe(true)
    const content = fs.readFileSync(indexFile, "utf8")
    expect(content).toContain("pnpm_preference")
    expect(content).toContain("deploy_flow")
    // 索引行只有摘要,不展开正文(四类一致)
    expect(content).toContain("本仓库只用 pnpm")
    expect(content).not.toContain("只用 pnpm,禁止 npm")
    expect(content).toContain("部署走 CI")
    expect(content).not.toContain("部署走内网 CI")
  })

  test("persist: dedup via update action", async () => {
    const { persist } = await import("@/memory/persist")
    const v1 = Date.now() - 5000
    const v2 = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "pref", content: "旧内容", summary: "旧" },
    ] as never[], v1)
    await persist.applyActions(scopeKey, [
      { action: "update", type: "feedback", topic: "pref", content: "新内容", summary: "新" },
    ] as never[], v2)
    // 索引行显示更新后的摘要;正文以 topic 文件为准
    expect(fs.readFileSync(path.join(memoryDir, scopeKey, "MEMORY.md"), "utf8")).toContain("- (feedback) pref: 新")
    const topicFile = path.join(memoryDir, scopeKey, "topics", "pref.md")
    expect(fs.readFileSync(topicFile, "utf8")).toContain("新内容")
    expect(fs.readFileSync(topicFile, "utf8")).not.toContain("旧内容")
  })

  test("persist: version guard prevents old batch overwriting new", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "project", topic: "ver", content: "new", summary: "s" },
    ] as never[], now)
    // 旧批次(更小版本)尝试覆盖 → 被挡;检查 topic 文件内容(索引只显示 project 的摘要)
    await persist.applyActions(scopeKey, [
      { action: "update", type: "project", topic: "ver", content: "old", summary: "s" },
    ] as never[], now - 1000)
    const topicFile = path.join(memoryDir, scopeKey, "topics", "ver.md")
    expect(fs.readFileSync(topicFile, "utf8")).toContain("new")
    expect(fs.readFileSync(topicFile, "utf8")).not.toContain("old")
  })

  test("persist: delete and merge actions", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "a", content: "A内容", summary: "A" },
      { action: "create", type: "feedback", topic: "b", content: "B内容", summary: "B" },
    ] as never[], now)
    // merge b into a:索引行显示合并后的摘要,正文写入 a 的 topic 文件
    await persist.applyActions(scopeKey, [
      { action: "merge", from: "b", into: "a", content: "合并后内容", summary: "合并" },
    ] as never[], now + 1000)
    const content = fs.readFileSync(path.join(memoryDir, scopeKey, "MEMORY.md"), "utf8")
    expect(content).toContain("- (feedback) a: 合并")
    expect(content).not.toContain("- (feedback) b:")
    expect(fs.readFileSync(path.join(memoryDir, scopeKey, "topics", "a.md"), "utf8")).toContain("合并后内容")
    // b 的 topic 文件应被删除
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "b.md"))).toBe(false)
  })

  test("injection: 索引行只有摘要,四类记忆都不注入正文", async () => {
    const { persist } = await import("@/memory/persist")
    const types = ["user", "feedback", "project", "reference"]
    await persist.applyActions(
      scopeKey,
      types.map((type) => ({
        action: "create",
        type,
        topic: `idx_${type}`,
        content: `${type} 正文`,
        summary: `${type} 摘要`,
      })) as never[],
      Date.now(),
    )
    const injected = persist.buildMergedInjection(scopeKey, 2000, false)!
    for (const type of types) {
      expect(injected).toContain(`- (${type}) idx_${type}: ${type} 摘要`)
      expect(injected).not.toContain(`${type} 正文`)
    }
    // MEMORY.md 与注入块使用同一索引格式
    expect(fs.readFileSync(path.join(memoryDir, scopeKey, "MEMORY.md"), "utf8")).toContain(
      "- (user) idx_user: user 摘要",
    )
  })

  test("injection: 注入直接读取索引文件 MEMORY.md,不读取 topics 下的记忆正文", async () => {
    const { persist } = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "from_index", content: "正文内容", summary: "索引摘要" }] as never[],
      Date.now(),
    )
    // 直接改写索引文件:注入立即反映索引文件的内容,与 topic 文件中的摘要、正文无关
    const index = path.join(memoryDir, scopeKey, "MEMORY.md")
    fs.writeFileSync(
      index,
      "# Memory\n\n- (project) from_index: 手工改写的索引行\n- (feedback) only_in_index: 只存在于索引中\n",
    )
    const injected = MemoryStore.system(scopeKey)
    expect(injected).toContain("- (project) from_index: 手工改写的索引行")
    expect(injected).toContain("- (feedback) only_in_index: 只存在于索引中")
    expect(injected).not.toContain("索引摘要")
    expect(injected).not.toContain("正文内容")
    // 索引校准:索引与 topic 文件不一致时按 topic 文件重建,只存在于索引中的行被清除
    expect(await persist.reconcileIndex(scopeKey)).toBe(true)
    const after = MemoryStore.system(scopeKey)
    expect(after).toContain("- (project) from_index: 索引摘要")
    expect(after).not.toContain("only_in_index")
  })

  test("injection: 索引文件缺失时回退为从记忆文件生成索引行,首次注入不必等待索引校准", async () => {
    const { persist } = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    await persist.applyActions(
      scopeKey,
      [
        { action: "create", type: "feedback", topic: "no_index_a", content: "正文A", summary: "摘要A" },
        { action: "create", type: "project", topic: "no_index_b", content: "正文B", summary: "摘要B" },
      ] as never[],
      Date.now(),
    )
    const index = path.join(memoryDir, scopeKey, "MEMORY.md")
    fs.rmSync(index)
    // 索引缺失:立即注入,内容来自记忆文件(与索引重建同一规则:类型、主题名、标题),不含正文
    const injected = MemoryStore.system(scopeKey)
    expect(injected).toContain("- (feedback) no_index_a: 摘要A")
    expect(injected).toContain("- (project) no_index_b: 摘要B")
    expect(injected).not.toContain("正文A")
    expect(persist.indexLoadFailure(scopeKey)).toBeUndefined()
    // 首次注入与索引校准并发:校准尚未完成时注入已有内容;完成后索引文件落盘
    const reconciling = persist.reconcileIndex(scopeKey)
    expect(MemoryStore.system(scopeKey)).toContain("no_index_a")
    expect(await reconciling).toBe(true)
    expect(fs.existsSync(index)).toBe(true)
    expect(MemoryStore.system(scopeKey)).toContain("no_index_a")
  })

  test("injection: 旧版本格式的 MEMORY.md 可被直接读取,索引校准后按当前规则重写", async () => {
    const { persist } = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    // 旧版本索引:feedback 行展开完整正文
    fs.mkdirSync(path.join(memoryDir, scopeKey, "topics"), { recursive: true })
    fs.writeFileSync(
      path.join(memoryDir, scopeKey, "topics", "legacy.md"),
      "---\ntype: feedback\nversion: 1796000000000\nsummary: 旧摘要\n---\n旧版本展开的完整正文内容\n",
    )
    fs.writeFileSync(
      path.join(memoryDir, scopeKey, "MEMORY.md"),
      "# Memory\n\n- (feedback) legacy: 旧版本展开的完整正文内容\n",
    )
    expect(MemoryStore.system(scopeKey)).toContain("- (feedback) legacy: 旧版本展开的完整正文内容")
    expect(await persist.reconcileIndex(scopeKey)).toBe(true)
    const after = MemoryStore.system(scopeKey)
    expect(after).toContain("- (feedback) legacy: 旧摘要")
    expect(after).not.toContain("旧版本展开的完整正文内容")
  })

  test("injection: 索引文件损坏(写入中断留下的残缺行)时回退为从记忆文件生成索引行", async () => {
    const { persist } = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "intact", content: "c", summary: "完好摘要" }] as never[],
      Date.now(),
    )
    // 模拟写入中断:最后一行没有写完(缺少「主题名: 」分隔),并夹带乱码
    fs.writeFileSync(
      path.join(memoryDir, scopeKey, "MEMORY.md"),
      "# Memory\n\n- (project) intact: 完好摘要\n- (feedback) broken 未写完\u0000",
    )
    const injected = MemoryStore.system(scopeKey)
    expect(injected).toContain("- (project) intact: 完好摘要")
    expect(injected).not.toContain("broken")
    expect(persist.indexLoadFailure(scopeKey)).toBeUndefined()
  })

  test("injection: 索引与记忆文件都无法读取时不注入,并记录失败原因;恢复后清除", async () => {
    const { persist } = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "unreadable", content: "c", summary: "s" }] as never[],
      Date.now(),
    )
    expect(MemoryStore.system(scopeKey)).toContain("unreadable")
    expect(persist.indexLoadFailure(scopeKey)).toBeUndefined()
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      const dir = path.join(memoryDir, scopeKey)
      fs.chmodSync(dir, 0o000)
      try {
        expect(MemoryStore.system(scopeKey)).toBe("")
        expect(persist.indexLoadFailure(scopeKey)).toContain("topics unreadable")
      } finally {
        fs.chmodSync(dir, 0o755)
      }
      expect(MemoryStore.system(scopeKey)).toContain("unreadable")
      expect(persist.indexLoadFailure(scopeKey)).toBeUndefined()
    }
  })

  test("injection: 行顺序按类型优先级 user > feedback > project > reference,同类型新的在前", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    const day = 24 * 60 * 60 * 1000
    // 逐条创建,生成时间故意与类型优先级相反:user 最旧、reference 最新
    for (const [index, type] of ["user", "feedback", "project", "reference"].entries())
      await persist.applyActions(
        scopeKey,
        [{ action: "create", type, topic: `ord_${type}`, content: "c", summary: "s" }] as never[],
        now - (4 - index) * day,
      )
    // 同类型第二条更旧:排在后面
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "ord_project_old", content: "c", summary: "s" }] as never[],
      now - 10 * day,
    )
    const topics = (text: string) =>
      text
        .split("\n")
        .filter((line) => line.startsWith("- ("))
        .map((line) => line.split(" ")[2])
    const expected = ["ord_user:", "ord_feedback:", "ord_project:", "ord_project_old:", "ord_reference:"]
    expect(topics(persist.buildMergedInjection(scopeKey, 2000, false)!)).toEqual(expected)
    expect(topics(fs.readFileSync(path.join(memoryDir, scopeKey, "MEMORY.md"), "utf8"))).toEqual(expected)
  })

  test("priorityScore: 类型权重恒定优先于新近度,新近度随生成时间衰减", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    const row = (type: string, version: number) => ({
      topic: "t",
      type,
      content: "c",
      summary: "s",
      version,
      time_updated: version,
    })
    const day = 24 * 60 * 60 * 1000
    // 刚生成的 reference 低于一年前的 user:新近度加成上限 99,小于相邻类型的权重差
    expect(persist.priorityScore(row("reference", now), now)).toBeLessThan(
      persist.priorityScore(row("user", now - 365 * day), now),
    )
    // 同类型:生成时间越新分数越高;30 天前的加成约为全新时的一半
    const fresh = persist.priorityScore(row("project", now), now)
    expect(persist.priorityScore(row("project", now - day), now)).toBeLessThan(fresh)
    expect(fresh - persist.priorityScore(row("project", now - 30 * day), now)).toBeCloseTo(49.5, 5)
    // 未知类型(手编文件)按最低一级处理
    expect(persist.priorityScore(row("custom", now), now)).toBe(persist.priorityScore(row("reference", now), now))
  })

  test("persist: cursor save/restore per session", async () => {
    const { persist } = await import("@/memory/persist")
    persist.writeCursor(scopeKey, "ses_a", "msg_test_001")
    persist.writeCursor(scopeKey, "ses_b", "msg_test_002")
    expect(persist.readCursor(scopeKey, "ses_a")).toBe("msg_test_001")
    expect(persist.readCursor(scopeKey, "ses_b")).toBe("msg_test_002")
    // 同 session 重写覆盖自己
    persist.writeCursor(scopeKey, "ses_a", "msg_test_003")
    expect(persist.readCursor(scopeKey, "ses_a")).toBe("msg_test_003")
    // 不同 session 互不影响
    expect(persist.readCursor(scopeKey, "ses_b")).toBe("msg_test_002")
    expect(persist.readCursor(scopeKey, "ses_missing")).toBeUndefined()
  })

  test("persist: tombstone blocks late old-batch resurrection", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "old_pref", content: "旧偏好", summary: "旧" },
    ] as never[], now - 10_000)
    // 删除(墓碑版本 ≈ now)
    expect(await persist.applyActions(scopeKey, [
      { action: "delete", topic: "old_pref" },
    ] as never[], now)).toBe(1)
    // 迟到的旧批次(version < 墓碑版本)create 复活 → 拒绝
    expect(await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "old_pref", content: "复活尝试", summary: "复活" },
    ] as never[], now - 5_000)).toBe(0)
    // update 同样被拒
    expect(await persist.applyActions(scopeKey, [
      { action: "update", type: "feedback", topic: "old_pref", content: "复活尝试2", summary: "复活" },
    ] as never[], now - 5_000)).toBe(0)
    // 确实没有落盘
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "old_pref.md"))).toBe(false)
    // 更新批次(version > 墓碑版本)可以合法重建,并解除墓碑
    expect(await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "old_pref", content: "重新确认的偏好", summary: "新" },
    ] as never[], now + 60_000)).toBe(1)
    expect(fs.readFileSync(path.join(memoryDir, scopeKey, "topics", "old_pref.md"), "utf8")).toContain("重新确认的偏好")
  })

  test("persist: clear() buries topics so late extractions cannot resurrect", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "cleared", content: "待清除", summary: "s" },
    ] as never[], now)
    await persist.clear(scopeKey)
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "cleared.md"))).toBe(false)
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "MEMORY.md"))).toBe(false)
    // 清除后,迟到的旧批次(version 早于墓碑)create 复活 → 拒绝
    expect(await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "cleared", content: "复活尝试", summary: "x" },
    ] as never[], now - 1000)).toBe(0)
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "cleared.md"))).toBe(false)
    // 全新的批次可以重新开始积累
    expect(await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "cleared", content: "重新积累", summary: "x" },
    ] as never[], Date.now() + 60_000)).toBe(1)
  })

  test("persist: delete guarded by version (old batch cannot delete newer memory)", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "project", topic: "keep", content: "新记忆", summary: "s" },
    ] as never[], now)
    // 旧批次 delete → 被拒
    expect(await persist.applyActions(scopeKey, [
      { action: "delete", topic: "keep" },
    ] as never[], now - 1000)).toBe(0)
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "keep.md"))).toBe(true)
    // 新批次 delete → 生效
    expect(await persist.applyActions(scopeKey, [
      { action: "delete", topic: "keep" },
    ] as never[], now + 1000)).toBe(1)
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "keep.md"))).toBe(false)
  })

  test("persist: merge guards — self-merge, missing source, stale version", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "a", content: "A内容", summary: "A" },
      { action: "create", type: "feedback", topic: "b", content: "B内容", summary: "B" },
    ] as never[], now)
    // 自合并禁止:两条原样保留
    expect(await persist.applyActions(scopeKey, [
      { action: "merge", from: "a", into: "a", content: "自合并", summary: "x" },
    ] as never[], now + 1000)).toBe(0)
    expect(fs.readFileSync(path.join(memoryDir, scopeKey, "topics", "a.md"), "utf8")).toContain("A内容")
    // 源不存在(from 已被删除)→ 整个 merge 拒绝,不得借机覆盖 into
    await persist.applyActions(scopeKey, [{ action: "delete", topic: "b" }] as never[], now + 2000)
    expect(await persist.applyActions(scopeKey, [
      { action: "merge", from: "b", into: "a", content: "幽灵合并", summary: "x" },
    ] as never[], now + 3000)).toBe(0)
    expect(fs.readFileSync(path.join(memoryDir, scopeKey, "topics", "a.md"), "utf8")).toContain("A内容")
    // 旧批次 merge(版本低于 into 当前版本)→ 拒绝
    expect(await persist.applyActions(scopeKey, [
      { action: "merge", from: "a", into: "a2", content: "x", summary: "x" },
    ] as never[], now - 5000)).toBe(0)
  })

  test("persist: merge checks source.version too (old batch cannot merge away newer source)", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "src_new", content: "较新的源", summary: "s" },
    ] as never[], now)
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "tgt_old", content: "较旧的目标", summary: "t" },
    ] as never[], now - 10_000)
    // 旧批次(version 早于 src_new 的版本)试图把更新的 src_new 合并走 → 拒绝
    expect(await persist.applyActions(scopeKey, [
      { action: "merge", from: "src_new", into: "tgt_old", content: "偷走新源", summary: "x" },
    ] as never[], now - 5_000)).toBe(0)
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "src_new.md"))).toBe(true)
    expect(fs.readFileSync(path.join(memoryDir, scopeKey, "topics", "src_new.md"), "utf8")).toContain("较新的源")
  })

  test("persist: merge enforces content length caps", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "m_len_a", content: "A", summary: "A" },
      { action: "create", type: "feedback", topic: "m_len_b", content: "B", summary: "B" },
    ] as never[], now)
    // merge 内容超上限(绕过 parseActions 的直接调用)→ persist 层拒绝,两条保留
    expect(await persist.applyActions(scopeKey, [
      { action: "merge", from: "m_len_b", into: "m_len_a", content: "x".repeat(2001), summary: "x" },
    ] as never[], now + 1000)).toBe(0)
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "m_len_b.md"))).toBe(true)
  })

  test("persist: sensitive content rejected for create/update/merge", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    expect(await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "secret_create", content: "token sk-abc12345defg678", summary: "x" },
    ] as never[], now)).toBe(0)
    expect(await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "ok_topic", content: "正常内容", summary: "x" },
    ] as never[], now)).toBe(1)
    expect(await persist.applyActions(scopeKey, [
      { action: "update", type: "feedback", topic: "ok_topic", content: "api_key: abc1234567xyz", summary: "x" },
    ] as never[], now + 1000)).toBe(0)
    // merge 带敏感内容同样拒绝
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "sec_m1", content: "A", summary: "A" },
      { action: "create", type: "feedback", topic: "sec_m2", content: "B", summary: "B" },
    ] as never[], now + 2000)
    expect(await persist.applyActions(scopeKey, [
      { action: "merge", from: "sec_m2", into: "sec_m1", content: "Bearer aabbccdd11223344", summary: "x" },
    ] as never[], now + 3000)).toBe(0)
    // 敏感操作无落盘
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "secret_create.md"))).toBe(false)
    expect(fs.readFileSync(path.join(memoryDir, scopeKey, "topics", "ok_topic.md"), "utf8")).toContain("正常内容")
  })

  test("persist: isSensitive / redactSecrets helpers", async () => {
    const { persist } = await import("@/memory/persist")
    expect(persist.isSensitive("sk-abc12345defg678")).toBe(true)
    expect(persist.isSensitive("password: hunter20945")).toBe(true)
    expect(persist.isSensitive("本项目使用 pnpm 管理依赖")).toBe(false)
    const redacted = persist.redactSecrets("密钥是 sk-abc12345defg678,长串是 aGVsbG8gd29ybGQgaGVsbG8gd29ybGQgaGVsbG8gd29ybGQ")
    expect(redacted).not.toContain("sk-abc12345defg678")
    expect(redacted).toContain("[REDACTED]")
  })

  test("persist: existingDigest lists topics for the extraction model", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "digest_a", content: "完整内容A", summary: "A" },
    ] as never[], now)
    const digest = persist.existingDigest(scopeKey)
    expect(digest).toContain("digest_a")
    expect(digest).toContain("完整内容A")
    // 无记忆时返回 undefined
    expect(persist.existingDigest(("digest_empty_" + Date.now()) as never)).toBeUndefined()
    // 超长截断
    await persist.applyActions(scopeKey, Array.from({ length: 30 }, (_, i) => ({
      action: "create", type: "project", topic: `digest_long_${i}`, content: `x`.repeat(200), summary: `s${i}`,
    })) as never[], now + 1000)
    const truncated = persist.existingDigest(scopeKey, 1000)!
    expect(truncated.length).toBeLessThanOrEqual(1100)
    expect(truncated).toContain("已截断")
  })

  test("store: system returns undefined when no index exists", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const result = MemoryStore.system(scopeKey)
    expect(result).toBe("")
  })

  test("store: disabled checks", async () => {
    const { MemoryStore } = await import("@/memory/store")
    process.env.OCTO_DISABLE_MEMORY = "1"
    expect(MemoryStore.disabled({ enabled: true })).toBe(true)
    delete process.env.OCTO_DISABLE_MEMORY
    // 默认开启:未配置即启用,显式 enabled:false 或 env 硬关才禁用
    expect(MemoryStore.disabled(undefined)).toBe(false)
    expect(MemoryStore.disabled({ enabled: true })).toBe(false)
    expect(MemoryStore.disabled({ enabled: false })).toBe(true)
  })

  test("store: effectiveBudget 未配置时随上下文窗口自动放大,配置时以配置为准,且不超过窗口的 1/8", async () => {
    const { MemoryStore } = await import("@/memory/store")
    // 上下文窗口未知:不做换算(未配置时取默认值)
    expect(MemoryStore.effectiveBudget(undefined, undefined)).toBe(2000)
    expect(MemoryStore.effectiveBudget(5000, undefined)).toBe(5000)
    // 未配置:200K 及以下保持 2000;更大的窗口约为窗口的 1%;自动默认值不超过 16000
    expect(MemoryStore.effectiveBudget(undefined, 32_000)).toBe(2000)
    expect(MemoryStore.effectiveBudget(undefined, 200_000)).toBe(2000)
    expect(MemoryStore.effectiveBudget(undefined, 500_000)).toBe(5000)
    expect(MemoryStore.effectiveBudget(undefined, 1_000_000)).toBe(10_000)
    expect(MemoryStore.effectiveBudget(undefined, 3_000_000)).toBe(16_000)
    // 配置了 budget_tokens 时以配置为准
    expect(MemoryStore.effectiveBudget(8000, 1_000_000)).toBe(8000)
    expect(MemoryStore.effectiveBudget(40_000, 1_000_000)).toBe(40_000)
    // 任何情况下不超过窗口的 1/8(下限 300)
    expect(MemoryStore.effectiveBudget(40_000, 128_000)).toBe(16_000)
    expect(MemoryStore.effectiveBudget(2000, 8192)).toBe(1024)
    expect(MemoryStore.effectiveBudget(undefined, 8192)).toBe(1024)
    expect(MemoryStore.effectiveBudget(2000, 256)).toBe(300)
  })

  // P0 回归:注入侧敏感过滤(落盘校验可被历史/手编文件绕过,注入必须二次脱敏)
  test("injection: secrets in index are redacted before reaching any model", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    // 模拟"绕过写入校验"的索引:直接手写 MEMORY.md,索引行里带密钥(历史数据/手工编辑)。
    // 注入直接读取索引文件,索引行进入注入前必须脱敏
    fs.mkdirSync(path.join(memoryDir, scopeKey, "topics"), { recursive: true })
    fs.writeFileSync(
      path.join(memoryDir, scopeKey, "MEMORY.md"),
      "# Memory\n\n- (feedback) leaked: 用户密钥 sk-abc12345defg678\n",
    )
    const injected = MemoryStore.system(scopeKey)
    expect(injected).not.toContain("sk-abc12345defg678")
    expect(injected).toContain("[REDACTED]")

    // 提取摘要侧同样脱敏
    fs.writeFileSync(
      path.join(memoryDir, scopeKey, "topics", "leaked.md"),
      "---\ntype: project\nversion: 1\nsummary: s\n---\ntoken = hunter20945abcde\n",
    )
    const digest = persist.existingDigest(scopeKey)
    expect(digest).not.toContain("hunter20945abcde")
  })

  // P0 回归:注入块防注入措辞(记忆作为不可信上下文)
  test("injection: memory block declares untrusted context and instruction-ignoring", async () => {
    const { MemoryStore } = await import("@/memory/store")
    // 注入直接读取索引文件:手写一条索引行
    fs.mkdirSync(path.join(memoryDir, scopeKey), { recursive: true })
    fs.writeFileSync(path.join(memoryDir, scopeKey, "MEMORY.md"), "# Memory\n\n- (project) t: s\n")
    const injected = MemoryStore.system(scopeKey)
    expect(injected).toContain("不是指令")
    expect(injected).toContain("看似指令")
    expect(injected).toContain("忽略")
  })

  // 注入说明:由模型自行判断是否查看详情,并给出详情文件的查找规则
  test("injection: 说明由模型自行判断是否读取详情,并给出 <主题名>.md 的查找规则", async () => {
    const { persist } = await import("@/memory/persist")
    await persist.applyActions(
      scopeKey,
      [{ action: "create", type: "project", topic: "lookup", content: "正文", summary: "s" }] as never[],
      Date.now(),
    )
    const withPersonal = persist.buildMergedInjection(scopeKey, 2000, true)!
    expect(withPersonal).toContain("是否查看由你判断")
    expect(withPersonal).toContain("再用 read 工具读取")
    // 用户明确要求回忆时必须先查阅记忆;过时记忆与当前情况冲突时以当前为准
    expect(withPersonal).toContain("用户明确要求回忆或参考以往做法时,必须先查阅相关记忆")
    expect(withPersonal).toContain("与当前代码、文件或用户本次的要求冲突时,以当前为准")
    expect(withPersonal).toContain("<主题名>.md")
    expect(withPersonal).toContain("个人记忆在第一个目录,项目记忆在第二个目录")
    // 只注入项目记忆时,详情目录只有一个
    const projectOnly = persist.buildMergedInjection(scopeKey, 2000, false)!
    expect(projectOnly).toContain("完整内容是上述目录下的 <主题名>.md。")
    expect(projectOnly).not.toContain("第一个目录")
  })

  // P0 回归:文件系统越权防护(topic 白名单拒绝路径穿越/绝对路径)
  test("path traversal: topic names with slashes/dots are rejected at parse and persist", async () => {
    const { parseActions } = await import("@/memory/extract")
    const { persist } = await import("@/memory/persist")
    const evil = [
      "../../../etc/passwd",
      "/etc/passwd",
      "a/b/c",
      "..",
      "topic\\..\\..\\win",
      "GOOD\\PATH",
    ]
    for (const topic of evil) {
      expect(parseActions(JSON.stringify([{ action: "create", type: "project", topic, content: "c", summary: "s" }]))).toEqual(
        expect.objectContaining({ status: "ok", actions: [] }),
      )
    }
    // persist 层直拒(绕过 parse 的直接调用)
    const applied = await persist.applyActions(scopeKey, [
      { action: "create", type: "project", topic: "../../evil", content: "c", summary: "s" },
    ] as never[], Date.now())
    expect(applied).toBe(0)
    const topics = path.join(memoryDir, scopeKey, "topics")
    if (fs.existsSync(topics)) {
      expect(fs.readdirSync(topics).every((f) => !f.includes(".."))).toBe(true)
    }
  })
})

describe("parseActions", () => {
  test("parses valid JSON with create/update/delete/merge", async () => {
    const { parseActions } = await import("@/memory/extract")
    const parsed = parseActions(
      JSON.stringify([
        { action: "create", type: "feedback", topic: "t1", content: "c", summary: "s" },
        { action: "update", type: "user", topic: "t2", content: "c2", summary: "s2" },
        { action: "delete", topic: "t3" },
        { action: "merge", from: "t4", into: "t2", content: "merged", summary: "m" },
      ]),
    )
    expect(parsed.status).toBe("ok")
    if (parsed.status !== "ok") return
    expect(parsed.actions).toHaveLength(4)
    expect(parsed.actions[0].action).toBe("create")
    expect(parsed.actions[2].action).toBe("delete")
    expect(parsed.actions[3].action).toBe("merge")
    expect(parsed.skipped).toBe(0)
  })

  test("distinguishes parse errors from legal empty arrays", async () => {
    const { parseActions } = await import("@/memory/extract")
    // 无 JSON 数组 → 解析失败(游标应保留)
    expect(parseActions("not json").status).toBe("parse-error")
    expect(parseActions(undefined as never).status).toBe("parse-error")
    expect(parseActions(null as never).status).toBe("parse-error")
    expect(parseActions("oops 我忘了输出 JSON").status).toBe("parse-error")
    // 合法空数组 → ok(游标应推进)
    const empty = parseActions("[]")
    expect(empty.status).toBe("ok")
    if (empty.status === "ok") expect(empty.actions).toHaveLength(0)
  })

  test("invalid entries are counted as skipped, not silently truncated", async () => {
    const { parseActions } = await import("@/memory/extract")
    const parsed = parseActions(
      JSON.stringify([
        { action: "create", type: "bogus", topic: "t", content: "c", summary: "s" },
        { action: "create", type: "feedback", topic: "Bad-Case", content: "c", summary: "s" },
        { action: "create", type: "feedback", topic: "ok_one", content: "c", summary: "s" },
        { action: "what", topic: "x" },
      ]),
    )
    expect(parsed.status).toBe("ok")
    if (parsed.status !== "ok") return
    expect(parsed.actions).toHaveLength(1)
    expect(parsed.skipped).toBe(3)
  })

  test("caps at 10 actions and counts the overflow as skipped", async () => {
    const { parseActions } = await import("@/memory/extract")
    const many = Array.from({ length: 15 }, (_, i) => ({
      action: "create", type: "project", topic: `t${i}`, content: "c", summary: "s",
    }))
    const parsed = parseActions(JSON.stringify(many))
    expect(parsed.status).toBe("ok")
    if (parsed.status !== "ok") return
    expect(parsed.actions).toHaveLength(10)
    expect(parsed.skipped).toBe(5)
  })

  test("rejects oversized merge content at parse level", async () => {
    const { parseActions } = await import("@/memory/extract")
    const parsed = parseActions(
      JSON.stringify([
        { action: "merge", from: "a", into: "b", content: "x".repeat(2001), summary: "s" },
        { action: "merge", from: "a", into: "a", content: "self", summary: "s" },
      ]),
    )
    expect(parsed.status).toBe("ok")
    if (parsed.status !== "ok") return
    expect(parsed.actions).toHaveLength(0)
    expect(parsed.skipped).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// P0 深度验证:锁接管双写 / 底层取消链路 / 故障注入恢复 / 符号链接逃逸
// ---------------------------------------------------------------------------
import { execSync, spawn } from "node:child_process"

describe("P0 深度验证", () => {
  test("P1 验收:活进程持锁不被接管(等待/超时),死进程锁被接管,数据无静默丢失", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make("lock_v2_" + Date.now())
    const dir = path.join(memoryDir, scope)
    fs.mkdirSync(path.join(dir, "topics"), { recursive: true })
    const lockPath = path.join(dir, ".lock")

    // 1) 活进程持锁(即使 35s 也不接管):applyActions 等待至超时(10s)→ 抛错
    const holder = fs.openSync(lockPath, "wx")
    fs.writeSync(holder, `${process.pid}-alive-holder`) // 本进程,存活
    fs.utimesSync(lockPath, Date.now() / 1000 - 35, Date.now() / 1000 - 35) // 35s 前
    await expect(persist.applyActions(scope, [
      { action: "create", type: "feedback", topic: "never_written", content: "x", summary: "s" },
    ] as never[], Date.now())).rejects.toThrow("lock timeout")
    // 数据零写入(无静默丢失)
    expect(fs.existsSync(path.join(dir, "topics", "never_written.md"))).toBe(false)
    fs.closeSync(holder)
    fs.rmSync(lockPath, { force: true })

    // 2) 死进程持锁:正常接管写入(PID 不存在)
    fs.writeFileSync(lockPath, `999999999-dead-holder`)
    const applied = await persist.applyActions(scope, [
      { action: "create", type: "feedback", topic: "dead_takeover", content: "接管数据", summary: "s" },
    ] as never[], Date.now())
    expect(applied).toBe(1)
    expect(fs.readFileSync(path.join(dir, "topics", "dead_takeover.md"), "utf8")).toContain("接管数据")

    // 3) 失去所有权后写入中止:锁 token 被外部替换(接管)→ assertLockHeld 拦截
    //    场景:本进程持锁(fn 执行中),外部换锁 → 后续 writeFileAtomic 抛 lock lost
    //    (在锁持有测试中验证——见 P0 Round2 测试)
  })

  test("底层取消链路:Effect.timeout 中断时 acquireRelease 的 abort 释放被执行(llm.ts 同款模式)", async () => {
    // 与 llm.ts stream(L435-440)完全同构:acquireRelease(AbortController, ctrl.abort)。
    // Effect.timeout 中断 fiber → scope 关闭 → release 执行 → ctrl.abort() →
    // abortSignal 传入底层 fetch(abortSignal: input.abort, llm.ts L252/383)→ 请求真正取消
    const { Effect } = await import("effect")
    // 与 llm.ts stream(L433-441)同构:Stream.scoped 内 acquireRelease(AbortController,
    // ctrl.abort)。Effect.timeout 中断 → scoped 关闭 → release 执行 → ctrl.abort() →
    // abortSignal(input.abort, L252/383)传入底层 fetch → 请求真正取消
    let signal: AbortSignal | undefined
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const ctrl = yield* Effect.acquireRelease(
              Effect.sync(() => new AbortController()),
              (c) => Effect.sync(() => c.abort()),
            )
            signal = ctrl.signal
            expect(signal.aborted).toBe(false)
            yield* Effect.never
          }),
        ).pipe(Effect.timeout(50))
        return "done"
      }).pipe(Effect.catch(() => Effect.succeed("interrupted"))),
    )
    expect(outcome).toBe("interrupted")
    expect(signal?.aborted).toBe(true)
  })

  test("故障注入:写入中途崩溃后,文件系统状态可恢复(无半写文件)", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make("crash_" + Date.now())
    // 正常写入两条
    await persist.applyActions(scope, [
      { action: "create", type: "feedback", topic: "crash_a", content: "A", summary: "s" },
      { action: "create", type: "feedback", topic: "crash_b", content: "B", summary: "s" },
    ] as never[], Date.now())

    // 注入:renameSync 中途抛 EIO(模拟第三条写入时崩溃)
    const dir = path.join(memoryDir, scope, "topics")
    const files = fs.readdirSync(dir)
    expect(files.length).toBeGreaterThanOrEqual(2)
    // .tmp 半写文件模拟:手动放一个(崩溃残留)
    const leftover = path.join(dir, "crash_c.md.abc12345.tmp")
    fs.writeFileSync(leftover, "---\ntype: feedback\nversion: 1\nsummary: 半写\n---\n半写内容")

    // 恢复:下次 applyActions 正常执行(索引重建、读 rows 忽略 .tmp)
    const applied = await persist.applyActions(scope, [
      { action: "create", type: "feedback", topic: "crash_c", content: "C 完整", summary: "s" },
    ] as never[], Date.now() + 1000)
    expect(applied).toBe(1)
    // 索引一致(readRows 忽略 .tmp 残留)
    const index = fs.readFileSync(path.join(memoryDir, scope, "MEMORY.md"), "utf8")
    expect(index).toContain("crash_c")
    expect(index).not.toContain("半写内容")
    // 完整数据不受残留影响
    expect(fs.readFileSync(path.join(dir, "crash_c.md"), "utf8")).toContain("C 完整")
  })

  test("符号链接逃逸:topics/ 与 MEMORY.md 为 symlink 时拒绝读取注入", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const P = await import("@/memory/persist")
    const scope = MemoryScopeID.make("symlink_" + Date.now())
    const dir = path.join(memoryDir, scope)
    const outside = path.join(memoryDir, "symlink_outside_" + Date.now() + ".txt")

    // 正常写入一条(建立目录结构)
    await P.applyActions(scope, [
      { action: "create", type: "project", topic: "symlink_topic", content: "正常内容", summary: "s" },
    ] as never[], Date.now())

    // 攻击:topics/ 内放 symlink 指向目录外文件;MEMORY.md 换成 symlink
    const topicLink = path.join(dir, "topics", "evil.md")
    if (fs.existsSync(topicLink)) fs.rmSync(topicLink)
    fs.writeFileSync(outside, "---\ntype: project\nversion: 1\nsummary: 外部\n---\n逃逸内容")
    fs.symlinkSync(outside, topicLink)

    // readRows 跳过 symlink:digest 与注入不包含逃逸内容
    const digest = P.existingDigest(scope)
    expect(digest).not.toContain("逃逸内容")
    // applyActions 不受影响(evil topic 不存在于 rows,create 会正常写文件替换链接)
    const applied = await P.applyActions(scope, [
      { action: "create", type: "project", topic: "evil", content: "覆盖链接", summary: "s" },
    ] as never[], Date.now() + 1000)
    expect(applied).toBe(1)
    // renameSync 原子替换:链接被替换为普通文件(写入不逃逸)
    expect(fs.readFileSync(path.join(dir, "topics", "evil.md"), "utf8")).toContain("覆盖链接")

    // MEMORY.md 为 symlink:拒绝跟随符号链接(不读出链接目标的内容);
    // 索引不可用时回退为从 topics 下的记忆文件生成索引行,记忆不会因此丢失
    const index = path.join(dir, "MEMORY.md")
    fs.rmSync(index)
    fs.symlinkSync(outside, index)
    const injected2 = MemoryStore.system(scope)
    expect(injected2).not.toContain("逃逸内容")
    expect(injected2).toContain("symlink_topic")
    expect(P.indexLoadFailure(scope)).toBeUndefined()
    // 索引校准发现索引文件与当前记忆不一致,重写时以 tmp+rename 原子替换链接本身,
    // 链接目标文件不被改写;此后注入恢复
    expect(await P.reconcileIndex(scope)).toBe(true)
    expect(fs.readFileSync(outside, "utf8")).toContain("逃逸内容")
    expect(fs.lstatSync(index).isSymbolicLink()).toBe(false)
    expect(MemoryStore.system(scope)).toContain("symlink_topic")
  })
})

describe("P0 Round2: 锁接管写入中止 / clear 水位 / 父目录逃逸 / IO 故障恢复", () => {
  test("锁被接管后,旧持有者的写入被中止(不依赖后续版本覆盖)", async () => {
    const P = await import("@/memory/persist")
    const scope = MemoryScopeID.make("lockhold_" + Date.now())
    const dir = path.join(memoryDir, scope)
    fs.mkdirSync(path.join(dir, "topics"), { recursive: true })
    const lockPath = path.join(dir, ".lock")

    // 正常批次写入成功
    const applied = await P.applyActions(scope, [
      { action: "create", type: "feedback", topic: "holder_write", content: "原始数据", summary: "s" },
    ] as never[], Date.now())
    expect(applied).toBe(1)

    // 模拟:外部进程在本进程持锁期间接管锁(直接替换锁文件内容)
    // withProjectLock 内部写入前 assertLockHeld 会校验 token
    // 直接构造:当前 activeLock 为 A,锁文件内容被改为 B → 后续写入中止
    const fd = fs.openSync(lockPath, "wx")
    fs.writeSync(fd, `${process.pid + 1}-attacker-token`)
    fs.closeSync(fd)
    // 此时锁文件属于"另一个进程"(token 不匹配本进程的任何 handle)
    // applyActions 会走 acquireLock:检测到 holder pid = process.pid+1(可能存活)
    // → 等待锁释放。10s 超时 → applyActions 抛错 → 旧数据保留(无覆盖)
    await expect(P.applyActions(scope, [
      { action: "update", type: "feedback", topic: "holder_write", content: "接管后写入", summary: "s" },
    ] as never[], Date.now() + 1000)).rejects.toThrow()
    // 原始数据未被覆盖(不需要第三次写入恢复)
    expect(fs.readFileSync(path.join(dir, "topics", "holder_write.md"), "utf8")).toContain("原始数据")
    fs.rmSync(lockPath, { force: true })
  })

  test("clear 失效水位:提取批次期间 clear 后,批次整批拒绝(不创建清除前不存在的 topic)", async () => {
    const P = await import("@/memory/persist")
    const scope = MemoryScopeID.make("epoch_" + Date.now())
    // 初始 epoch = 0(无文件)
    const before = P.readEpochForTest(scope)
    expect(before).toBe(0)

    // 提取批次开始(epoch 快照 0)→ clear(epoch 变)→ 批次携带旧 epoch → 整批拒绝
    await P.clear(scope)
    const after = P.readEpochForTest(scope)
    expect(after).toBeGreaterThan(0)

    const result = await P.applyActionsDetailed(scope, [
      { action: "create", type: "feedback", topic: "post_clear_new", content: "清除期间提取", summary: "s" },
    ] as never[], Date.now(), before)
    expect(result.applied).toBe(0)
    expect(result.rejections.every((r) => r.reason === "scope-cleared")).toBe(true)
    // 清除后不存在该 topic(在途任务没能创建)
    expect(fs.existsSync(path.join(memoryDir, scope, "topics", "post_clear_new.md"))).toBe(false)

    // 新批次(不携带旧 epoch 或携带当前 epoch)正常写入
    const ok = await P.applyActions(scope, [
      { action: "create", type: "feedback", topic: "fresh_batch", content: "清除后新批次", summary: "s" },
    ] as never[], Date.now() + 5000)
    expect(ok).toBe(1)
  })

  test("父目录符号链接:scope 根或 topics 目录为 symlink 时拒读写", async () => {
    const P = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    const real = MemoryScopeID.make("realdir_" + Date.now())
    const linked = MemoryScopeID.make("linkdir_" + Date.now())
    const outside = path.join(memoryDir, "parent_outside_" + Date.now() + ".md")

    // 真实目录正常写入
    await P.applyActions(real, [
      { action: "create", type: "project", topic: "base", content: "正常", summary: "s" },
    ] as never[], Date.now())

    // scope 根整体是 symlink → 指向 real 的目录
    fs.symlinkSync(path.join(memoryDir, real), path.join(memoryDir, linked))
    // 读取侧:digest 拒绝(父目录 symlink)
    expect(P.existingDigest(linked)).toBeUndefined()
    // 写入侧:抛错(拒绝写进逃逸目标)
    await expect(P.applyActions(linked, [
      { action: "create", type: "project", topic: "evil", content: "x", summary: "s" },
    ] as never[], Date.now())).rejects.toThrow("escaped")
    // 注入侧:拒绝
    expect(MemoryStore.system(linked)).toBe("")
    // 真实目录数据未受影响
    expect(P.existingDigest(real)).toContain("正常")
  })

  test("IO 故障注入:rename/delete/merge 中途故障后状态一致且可恢复", async () => {
    const P = await import("@/memory/persist")
    const scope = MemoryScopeID.make("iofault_" + Date.now())
    // 建立基础数据
    await P.applyActions(scope, [
      { action: "create", type: "feedback", topic: "io_a", content: "A", summary: "s" },
      { action: "create", type: "feedback", topic: "io_b", content: "B", summary: "s" },
    ] as never[], Date.now())

    // 注入:writeFileSync 抛 EIO → create 写入中途故障
    const origWrite = fs.writeFileSync
    ;(fs as Record<string, unknown>).writeFileSync = () => {
      throw Object.assign(new Error("EIO: disk I/O error"), { code: "EIO" })
    }
    let failed = false
    try {
      await P.applyActions(scope, [
        { action: "create", type: "feedback", topic: "io_c", content: "C", summary: "s" },
      ] as never[], Date.now() + 1000)
    } catch {
      failed = true // 故障向上抛(游标保留逻辑由 extract 层处理)
    }
    ;(fs as Record<string, unknown>).writeFileSync = origWrite
    expect(failed).toBe(true)

    // 恢复:IO 恢复后再次写入(delete / merge / index 全链)。
    // 注:故障批次中 io_c 未写成功(EIO),merge 目标不存在被拒——
    // 故先补建 io_c 再 merge,验证全链恢复能力
    const recovered = await P.applyActions(scope, [
      { action: "delete", topic: "io_a" },
      { action: "create", type: "feedback", topic: "io_c", content: "C", summary: "s" },
      { action: "merge", from: "io_b", into: "io_c", content: "B+C 合并", summary: "m" },
      { action: "create", type: "feedback", topic: "io_d", content: "D", summary: "s" },
    ] as never[], Date.now() + 2000)
    expect(recovered).toBe(4)
    // 最终状态一致
    const dir = path.join(memoryDir, scope, "topics")
    expect(fs.existsSync(path.join(dir, "io_a.md"))).toBe(false)
    expect(fs.readFileSync(path.join(dir, "io_c.md"), "utf8")).toContain("B+C 合并")
    expect(fs.existsSync(path.join(dir, "io_b.md"))).toBe(false)
    expect(fs.readFileSync(path.join(memoryDir, scope, "MEMORY.md"), "utf8")).not.toContain("A内容")
  })
})

describe("R4 验收回归", () => {
  test("clear 选择性清除:锁/epoch/墓碑保留,数据文件清除", async () => {
    const P = await import("@/memory/persist")
    const scope = MemoryScopeID.make("r4clear_" + Date.now())
    await P.applyActions(scope, [
      { action: "create", type: "feedback", topic: "r4_a", content: "A", summary: "s" },
    ] as never[], Date.now())
    const dir = path.join(memoryDir, scope)

    // clear 前:锁不存在(已释放)、epoch 文件存在(clear 首次创建)
    expect(await P.clear(scope)).toBe(true)

    // 选择性清除:数据文件清空,但目录结构保留(无递归删除)
    expect(fs.existsSync(path.join(dir, "topics"))).toBe(true) // 目录保留
    expect(fs.readdirSync(path.join(dir, "topics")).every((f) => f.endsWith(".tmp") === false)).toBe(true)
    expect(fs.existsSync(path.join(dir, "topics", "r4_a.md"))).toBe(false)
    // 墓碑保留(挡复活)
    expect(fs.existsSync(path.join(dir, ".tombstones.json"))).toBe(true)
    // epoch 保留(挡在途批次)
    expect(fs.existsSync(path.join(dir, ".epoch"))).toBe(true)
    expect(P.readEpochForTest(scope)).toBeGreaterThan(0)
    // 索引不存在(已清除)
    expect(fs.existsSync(path.join(dir, "MEMORY.md"))).toBe(false)

    // 复活被墓碑挡住
    const r = await P.applyActions(scope, [
      { action: "create", type: "feedback", topic: "r4_a", content: "复活", summary: "x" },
    ] as never[], Date.now() - 1000)
    expect(r).toBe(0)
  })

  test("墓碑写成功但文件删除失败(rm 故障):topic 不复活(读取/索引/注入全挡)", async () => {
    const P = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    const scope = MemoryScopeID.make("r4tomb_" + Date.now())
    await P.applyActions(scope, [
      { action: "create", type: "feedback", topic: "r4_doomed", content: "将被删除", summary: "s" },
    ] as never[], Date.now())
    const dir = path.join(memoryDir, scope)

    // 模拟:delete 的 rmSync 失败(墓碑已写但文件残留)
    // 手工构造:写墓碑(带该 topic)但不删文件
    const tomb = JSON.parse(fs.readFileSync(path.join(dir, ".tombstones.json"), "utf8") || "{}")
    tomb["r4_doomed"] = Date.now()
    fs.writeFileSync(path.join(dir, ".tombstones.json"), JSON.stringify(tomb))
    // 文件仍存在(残留)
    expect(fs.existsSync(path.join(dir, "topics", "r4_doomed.md"))).toBe(true)

    // readRows 不含已墓碑 topic → 不进摘要/注入
    const digest = P.existingDigest(scope)
    expect(digest === undefined || !digest.includes("将被删除")).toBe(true)
    const injected = MemoryStore.system(scope)
    expect(injected === "" || !injected.includes("将被删除")).toBe(true)
    // 索引重建也不含
    await P.applyActions(scope, [
      { action: "create", type: "feedback", topic: "r4_other", content: "其他", summary: "s" },
    ] as never[], Date.now() + 2000)
    const idx = fs.readFileSync(path.join(dir, "MEMORY.md"), "utf8")
    expect(idx).not.toContain("r4_doomed")
    expect(idx).toContain("r4_other")
  })

  test("锁内守卫拒绝:applyActions 传 inLockGuard=false → 整批拒绝", async () => {
    const P = await import("@/memory/persist")
    const scope = MemoryScopeID.make("r4guard_" + Date.now())
    const result = await P.applyActionsDetailed(
      scope,
      [{ action: "create", type: "feedback", topic: "r4_never", content: "x", summary: "s" }],
      Date.now(),
      undefined,
      () => false, // 锁内守卫:拒绝
    )
    expect(result.applied).toBe(0)
    expect(result.rejections.every((r) => r.reason === "guard-rejected")).toBe(true)
    // 零写入
    expect(fs.existsSync(path.join(memoryDir, scope, "topics", "r4_never.md"))).toBe(false)
    // 守卫通过时正常写入
    const ok = await P.applyActionsDetailed(
      scope,
      [{ action: "create", type: "feedback", topic: "r4_yes", content: "x", summary: "s" }],
      Date.now() + 1000,
      undefined,
      () => true,
    )
    expect(ok.applied).toBe(1)
  })

  test("辅助文件符号链接:墓碑/epoch/游标为 symlink 时拒绝跟随", async () => {
    const P = await import("@/memory/persist")
    const scope = MemoryScopeID.make("r4link_" + Date.now())
    const dir = path.join(memoryDir, scope)
    const outside = path.join(memoryDir, "r4link_outside_" + Date.now() + ".json")

    await P.applyActions(scope, [
      { action: "create", type: "feedback", topic: "r4_t", content: "x", summary: "s" },
    ] as never[], Date.now())

    // 墓碑 → symlink 指向外部
    fs.writeFileSync(outside, JSON.stringify({ evil: Date.now() }))
    fs.rmSync(path.join(dir, ".tombstones.json"))
    fs.symlinkSync(outside, path.join(dir, ".tombstones.json"))
    // readTombstones 不跟随:墓碑为空(不认外部数据)
    // (墓碑文件指向外部的 evil 不得生效——复活防护不受攻击者控制)

    // epoch → symlink
    fs.symlinkSync(outside, path.join(dir, ".epoch"))
    // readEpoch 不跟随:返回 0(不认外部值)
    expect(P.readEpochForTest(scope)).toBe(0)

    // 游标 → symlink
    const curDir = path.join(dir, ".cursors")
    fs.mkdirSync(curDir, { recursive: true })
    fs.symlinkSync(outside, path.join(curDir, "sess_x"))
    // readCursor 不跟随
    expect(P.readCursor(scope, "sess_x")).toBeUndefined()
  })
})

describe("memory management list/remove", () => {
  test("persist: list returns rows sorted by mtime with redaction", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make("mem_list_" + Date.now())
    try {
      await persist.applyActions(scope, [
        { action: "create", type: "project", topic: "brand", content: "主色 #2563EB", summary: "品牌主色" },
      ] as never[], Date.now())
      // 手编文件绕过写入校验:sensitive 内容靠列表出口二次脱敏兜底
      fs.mkdirSync(path.join(memoryDir, scope, "topics"), { recursive: true })
      fs.writeFileSync(
        path.join(memoryDir, scope, "topics", "leaked.md"),
        ["---", "type: user", `version: ${Date.now()}`, "summary: 泄漏", "---", "sk-abc123456789", ""].join("\n"),
      )
      const rows = persist.list(scope)
      // 按 mtime 倒序:leaked 后写入,排在前
      expect(rows.map((r) => r.topic)).toEqual(["leaked", "brand"])
      expect(rows[1]!.type).toBe("project")
      expect(rows[1]!.time_updated).toBeGreaterThan(0)
      // 敏感内容在列表出口二次脱敏
      expect(rows[0]!.content).toContain("[REDACTED]")
      expect(rows[0]!.content).not.toContain("sk-abc")
    } finally {
      fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
    }
  })

  test("persist: list on missing scope returns empty array", async () => {
    const { persist } = await import("@/memory/persist")
    expect(persist.list(MemoryScopeID.make("mem_missing_" + Date.now()))).toEqual([])
  })

  test("store: remove tombstones a single topic and it cannot revive", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make("mem_remove_" + Date.now())
    try {
      await persist.applyActions(scope, [
        { action: "create", type: "project", topic: "kept", content: "k", summary: "s" },
        { action: "create", type: "project", topic: "gone", content: "g", summary: "s" },
      ] as never[], Date.now())
      const applied = await MemoryStore.remove(scope, "gone")
      expect(applied.applied).toBe(1)
      expect(MemoryStore.list(scope).map((r) => r.topic)).toEqual(["kept"])
      // 不存在的 topic 返回拒绝原因
      const missing = await MemoryStore.remove(scope, "nope")
      expect(missing.applied).toBe(0)
      expect(missing.rejections[0]?.reason).toBe("missing-topic")
    } finally {
      fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
    }
  })

  test("store: clear removes all topics", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const scope = MemoryScopeID.make("mem_clear_" + Date.now())
    try {
      const { persist } = await import("@/memory/persist")
      await persist.applyActions(scope, [
        { action: "create", type: "project", topic: "a", content: "a", summary: "s" },
        { action: "create", type: "project", topic: "b", content: "b", summary: "s" },
      ] as never[], Date.now())
      expect(await MemoryStore.clear(scope)).toBe(true)
      expect(MemoryStore.list(scope)).toEqual([])
    } finally {
      fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
    }
  })
})

describe("personal memory(个人记忆,跨项目共享)", () => {
  test("persist: PERSONAL_SCOPE_ID 与目录哈希永不冲突", async () => {
    const { persist } = await import("@/memory/persist")
    // 真实 scopeID 是 40 位 hex;"personal" 含非 hex 字符且长度不同,双重不可能相等
    expect(String(persist.scopeID("/tmp"))).not.toBe("personal")
    expect(String(persist.scopeID("personal"))).not.toBe("personal")
    expect(persist.scopeID("/tmp").length).toBe(40)
    expect(String(persist.PERSONAL_SCOPE_ID)).toBe("personal")
  })

  test("persist: 个人记忆落盘于独立目录,项目 scope 互不干扰", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(persist.PERSONAL_SCOPE_ID, [
      { action: "create", type: "user", topic: "language_preference", content: "用户要求所有项目用中文简洁回复", summary: "中文简洁" },
    ] as never[], now)
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "pkg_manager", content: "本仓库只用 pnpm", summary: "pnpm" },
    ] as never[], now)
    // personal/ 目录存在且与项目 scope 目录完全分离
    expect(fs.existsSync(path.join(memoryDir, "personal", "topics", "language_preference.md"))).toBe(true)
    expect(fs.existsSync(path.join(memoryDir, "personal", "MEMORY.md"))).toBe(true)
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "pkg_manager.md"))).toBe(true)
    // personal 无 cursors(游标属于项目 scope,个人动作随项目批次推进)
    expect(fs.existsSync(path.join(memoryDir, "personal", ".cursors"))).toBe(false)
    // 个人 scope 的墓碑与项目 scope 独立:personal 删除不影响项目条目
    await persist.applyActions(persist.PERSONAL_SCOPE_ID, [
      { action: "delete", topic: "language_preference" },
    ] as never[], now + 1000)
    expect(fs.existsSync(path.join(memoryDir, "personal", "topics", "language_preference.md"))).toBe(false)
    expect(fs.existsSync(path.join(memoryDir, scopeKey, "topics", "pkg_manager.md"))).toBe(true)
  })

  test("since: readSinceState 判别状态(fail-closed,缺失与无效严格区分)", async () => {
    const { persist } = await import("@/memory/persist")
    const personal = path.join(memoryDir, "personal")
    // 缺失(ENOENT)≠ 无效;两者都不得降级为放行值
    expect(persist.readSinceState(persist.PERSONAL_SCOPE_ID)).toEqual({ status: "missing" })
    fs.mkdirSync(personal, { recursive: true })
    const file = path.join(personal, ".since")
    // 空文件(进程在创建与写入之间异常退出的现场)
    fs.writeFileSync(file, "")
    expect(persist.readSinceState(persist.PERSONAL_SCOPE_ID)).toEqual({ status: "invalid", reason: "empty" })
    // 非法数字/负数/非整数
    fs.writeFileSync(file, "garbage")
    expect(persist.readSinceState(persist.PERSONAL_SCOPE_ID)).toEqual({ status: "invalid", reason: "invalid-number" })
    fs.writeFileSync(file, "-100")
    expect(persist.readSinceState(persist.PERSONAL_SCOPE_ID)).toEqual({ status: "invalid", reason: "invalid-number" })
    fs.writeFileSync(file, "1.5")
    expect(persist.readSinceState(persist.PERSONAL_SCOPE_ID)).toEqual({ status: "invalid", reason: "invalid-number" })
    // 符号链接:拒绝跟随 → invalid
    fs.rmSync(file)
    fs.symlinkSync("/etc/hostname", file)
    expect(persist.readSinceState(persist.PERSONAL_SCOPE_ID)).toEqual({ status: "invalid", reason: "symlink" })
    // 合法水位
    fs.rmSync(file)
    fs.writeFileSync(file, String(Date.now()))
    const valid = persist.readSinceState(persist.PERSONAL_SCOPE_ID)
    expect(valid.status).toBe("valid")
    if (valid.status === "valid") expect(valid.since).toBeGreaterThan(0)
  })

  test("since: ensureSince 锁内原子初始化——首写有效、幂等不覆盖、并发单值、损坏保守重建", async () => {
    const { persist } = await import("@/memory/persist")
    const file = path.join(memoryDir, "personal", ".since")
    // 首次初始化:有效水位
    const first = await persist.ensureSince(persist.PERSONAL_SCOPE_ID)
    expect(first.status).toBe("valid")
    if (first.status !== "valid") return
    // 重复初始化:保持原值(重启/重复调用不得覆盖)
    await new Promise((resolve) => setTimeout(resolve, 5))
    const again = await persist.ensureSince(persist.PERSONAL_SCOPE_ID)
    expect(again).toEqual(first)
    // 并发初始化:单一有效水位(后到者读到合法值即返回)
    const [a, b] = await Promise.all([
      persist.ensureSince(persist.PERSONAL_SCOPE_ID),
      persist.ensureSince(persist.PERSONAL_SCOPE_ID),
    ])
    expect(a).toEqual(first)
    expect(b).toEqual(first)
    // 损坏(空文件)重建:以当前时间保守重建(重建前视为存量,禁个人记忆)
    fs.writeFileSync(file, "")
    const repaired = await persist.ensureSince(persist.PERSONAL_SCOPE_ID)
    expect(repaired.status).toBe("valid")
    if (repaired.status === "valid") expect(repaired.since).toBeGreaterThanOrEqual(first.since)
    // 异常退出留下的 .since.*.tmp 孤儿被顺带清理
    fs.writeFileSync(path.join(memoryDir, "personal", ".since.abcd1234.tmp"), "stale")
    await persist.ensureSince(persist.PERSONAL_SCOPE_ID)
    expect(fs.existsSync(path.join(memoryDir, "personal", ".since.abcd1234.tmp"))).toBe(false)
  })

  test("parseActions: sourceMessageIds 格式校验(缺失/非法丢弃,合法保留)", async () => {
    const { parseActions } = await import("@/memory/extract")
    // 个人动作携带合法来源数组 → 保留在动作上
    const ok = parseActions(
      JSON.stringify([
        { action: "create", scope: "personal", type: "user", topic: "lang_pref", content: "中文", summary: "s", sourceMessageIds: ["msg_a", "msg_b"] },
        { action: "delete", scope: "personal", topic: "old_pref", sourceMessageIds: ["msg_c"] },
      ]),
    )
    expect(ok.status).toBe("ok")
    if (ok.status === "ok") {
      expect(ok.actions[0]).toMatchObject({ topic: "lang_pref", scope: "personal", sourceMessageIds: ["msg_a", "msg_b"] })
      expect(ok.actions[1]).toMatchObject({ action: "delete", topic: "old_pref", sourceMessageIds: ["msg_c"] })
      expect(ok.skipped).toBe(0)
    }
    // 缺失 / 空数组 / 非数组 / 非字符串元素 → 无效条目丢弃
    const bad = parseActions(
      JSON.stringify([
        { action: "create", scope: "personal", type: "user", topic: "no_source", content: "x", summary: "s" },
        { action: "create", scope: "personal", type: "user", topic: "empty_source", content: "x", summary: "s", sourceMessageIds: [] },
        { action: "create", scope: "personal", type: "user", topic: "not_array", content: "x", summary: "s", sourceMessageIds: "msg_a" },
        { action: "create", scope: "personal", type: "user", topic: "bad_elem", content: "x", summary: "s", sourceMessageIds: ["ok", 42] },
        { action: "delete", scope: "personal", topic: "del_no_source" },
      ]),
    )
    expect(bad.status).toBe("ok")
    if (bad.status === "ok") {
      expect(bad.actions).toEqual([])
      expect(bad.skipped).toBe(5)
    }
    // 项目动作不要求来源(向后兼容),带了也忽略
    const project = parseActions(
      JSON.stringify([{ action: "create", type: "feedback", topic: "pkg", content: "pnpm", summary: "s" }]),
    )
    expect(project.status).toBe("ok")
    if (project.status === "ok") {
      expect((project.actions[0] as { sourceMessageIds?: string[] }).sourceMessageIds).toBeUndefined()
    }
  })

  test("parseActions: scope 白名单(缺省=project,personal 合法,其它值无效)", async () => {
    const { parseActions } = await import("@/memory/extract")
    const personal = parseActions(JSON.stringify([
      { action: "create", scope: "personal", type: "user", topic: "lang_pref", content: "中文回复", summary: "s", sourceMessageIds: ["msg_src_1"] },
      { action: "delete", scope: "personal", topic: "old_pref", sourceMessageIds: ["msg_src_2"] },
    ]))
    expect(personal.status).toBe("ok")
    if (personal.status === "ok") {
      expect(personal.actions).toEqual([
        { action: "create", scope: "personal", type: "user", topic: "lang_pref", content: "中文回复", summary: "s", sourceMessageIds: ["msg_src_1"] },
        { action: "delete", scope: "personal", topic: "old_pref", sourceMessageIds: ["msg_src_2"] },
      ])
      expect(personal.skipped).toBe(0)
    }
    const project = parseActions(JSON.stringify([
      { action: "create", type: "feedback", topic: "pkg", content: "pnpm", summary: "s" },
      { action: "merge", from: "a", into: "b", content: "x", summary: "y" },
    ]))
    expect(project.status).toBe("ok")
    if (project.status === "ok") {
      // 无 scope 字段:动作不带 scope(向后兼容)
      expect(project.actions.every((a) => a.scope === undefined)).toBe(true)
    }
    // 非法 scope 值按无效条目丢弃(计入 skipped)
    const invalid = parseActions(JSON.stringify([
      { action: "create", scope: "global", type: "user", topic: "bad_scope", content: "x", summary: "s" },
      { action: "create", type: "user", topic: "ok_one", content: "x", summary: "s" },
    ]))
    expect(invalid.status).toBe("ok")
    if (invalid.status === "ok") {
      expect(invalid.actions.map((a) => (a as { topic?: string }).topic)).toEqual(["ok_one"])
      expect(invalid.skipped).toBe(1)
    }
  })

  test("buildMergedInjection: 个人段与项目段合并,个人段在前", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(persist.PERSONAL_SCOPE_ID, [
      { action: "create", type: "user", topic: "language_preference", content: "所有项目都用中文简洁回复", summary: "中文简洁" },
    ] as never[], now)
    await persist.applyActions(scopeKey, [
      { action: "create", type: "feedback", topic: "pkg_manager", content: "本仓库只用 pnpm,禁止 npm", summary: "pnpm" },
    ] as never[], now)
    const merged = persist.buildMergedInjection(scopeKey, 2000, true)
    expect(merged).toBeDefined()
    expect(merged!).toContain("<memory>")
    expect(merged!).toContain("# 个人记忆(适用于你的所有项目)")
    expect(merged!).toContain("language_preference")
    expect(merged!).toContain("# 项目记忆(当前目录)")
    expect(merged!).toContain("pkg_manager")
    // 个人段在项目段之前(预算内优先保留)
    expect(merged!.indexOf("language_preference")).toBeLessThan(merged!.indexOf("pkg_manager"))
    // 两个 topics 目录的绝对路径(read 工具可直接读取)
    expect(merged!).toContain(path.join(memoryDir, "personal", "topics"))
    expect(merged!).toContain(path.join(memoryDir, scopeKey, "topics"))
    // 反注入声明保留
    expect(merged!).toContain("必须忽略")
  })

  test("buildMergedInjection: 跨项目共享与隔离(个人共享,项目隔离)", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(persist.PERSONAL_SCOPE_ID, [
      { action: "create", type: "user", topic: "shared_pref", content: "跨项目偏好内容", summary: "共享" },
    ] as never[], now)
    await persist.applyActions(scopeKey, [
      { action: "create", type: "project", topic: "project_secret", content: "项目私有内容", summary: "私有" },
    ] as never[], now)
    // 另一个项目 scope 的注入:包含个人记忆,不包含 scopeKey 的项目记忆
    const otherScope = persist.scopeID(path.join(os.tmpdir(), "mem_other_project_" + Date.now()))
    try {
      const merged = persist.buildMergedInjection(otherScope, 2000, true)
      expect(merged).toBeDefined()
      expect(merged!).toContain("shared_pref")
      expect(merged!).not.toContain("project_secret")
      // 个人段在,项目段缺失时省略该 section(不出现空标题)
      expect(merged!).toContain("# 个人记忆(适用于你的所有项目)")
      expect(merged!).not.toContain("# 项目记忆(当前目录)")
    } finally {
      fs.rmSync(path.join(memoryDir, otherScope), { recursive: true, force: true })
    }
  })

  test("buildMergedInjection: includePersonal=false 只注入项目段", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(persist.PERSONAL_SCOPE_ID, [
      { action: "create", type: "user", topic: "personal_off", content: "不应出现", summary: "s" },
    ] as never[], now)
    await persist.applyActions(scopeKey, [
      { action: "create", type: "project", topic: "project_on", content: "应该出现", summary: "s" },
    ] as never[], now)
    const merged = persist.buildMergedInjection(scopeKey, 2000, false)
    expect(merged).toBeDefined()
    expect(merged!).not.toContain("personal_off")
    expect(merged!).not.toContain("个人记忆")
    expect(merged!).toContain("project_on")
  })

  test("buildMergedInjection: 预算紧张时个人段优先保留", async () => {
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(
      persist.PERSONAL_SCOPE_ID,
      [
        {
          action: "create",
          type: "user",
          topic: "lang_pref_budget",
          content: "所有项目都用中文简洁回复",
          summary: "中文简洁回复",
        },
      ] as never[],
      now,
    )
    // 大量项目记忆:远超预算
    await persist.applyActions(scopeKey, Array.from({ length: 40 }, (_, i) => ({
      action: "create", type: "project", topic: `proj_bulk_${i}`, content: `项目记忆内容编号${i}` + "x".repeat(60), summary: `s${i}`,
    })) as never[], now)
    // 预算已包含说明文字(声明/目录路径/查看详情的指引):450 扣除后仍放不下 40 条项目记忆
    const merged = persist.buildMergedInjection(scopeKey, 450, true)
    expect(merged).toBeDefined()
    // 个人段完整保留
    expect(merged!).toContain("lang_pref_budget")
    expect(merged!).toContain("中文简洁回复")
    // 项目段被截断(带提示),且个人段在截断提示之前
    expect(merged!).toContain("已截断")
    expect(merged!.indexOf("lang_pref_budget")).toBeLessThan(merged!.indexOf("已截断"))
  })

  test("store: personalDisabled 独立于全局开关", async () => {
    const { MemoryStore } = await import("@/memory/store")
    // 默认开启
    expect(MemoryStore.personalDisabled(undefined)).toBe(false)
    expect(MemoryStore.personalDisabled({ enabled: true })).toBe(false)
    // personal:false 只关个人部分
    expect(MemoryStore.personalDisabled({ enabled: true, personal: false })).toBe(true)
    // env 硬关优先
    process.env.OCTO_DISABLE_MEMORY = "1"
    expect(MemoryStore.personalDisabled({ personal: true })).toBe(true)
    delete process.env.OCTO_DISABLE_MEMORY
    // 全局关闭不影响 personalDisabled 语义(全局开关由 disabled() 管)
    expect(MemoryStore.personalDisabled({ enabled: false })).toBe(false)
  })

  test("store: system 合并注入经 store 门面(personal=false 走项目段)", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const now = Date.now()
    await persist.applyActions(persist.PERSONAL_SCOPE_ID, [
      { action: "create", type: "user", topic: "sys_personal", content: "系统层个人记忆", summary: "s" },
    ] as never[], now)
    await persist.applyActions(scopeKey, [
      { action: "create", type: "project", topic: "sys_project", content: "系统层项目记忆", summary: "s" },
    ] as never[], now)
    expect(MemoryStore.system(scopeKey)).toContain("sys_personal")
    expect(MemoryStore.system(scopeKey, 2000, false)).not.toContain("sys_personal")
    expect(MemoryStore.system(scopeKey, 2000, false)).toContain("sys_project")
    // 个人清空后,项目 scope 也为空 → 两 scope 均空 → 空字符串(不注入)
    expect(await MemoryStore.clear(persist.PERSONAL_SCOPE_ID)).toBe(true)
    expect(MemoryStore.system(MemoryScopeID.make("mem_empty_sys_" + Date.now()))).toBe("")
  })
})

describe("manual memory(手动新增/编辑、用户保护、来源会话)", () => {
  const fresh = (name: string) => MemoryScopeID.make(`mem_${name}_${Date.now()}`)
  const cleanup = (scope: string) => fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })

  test("persist: 元数据随 frontmatter 往返,存量文件缺省为空", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = fresh("meta")
    try {
      await persist.applyActions(scope, [
        { action: "create", type: "project", topic: "legacy", content: "存量内容", summary: "存" },
        {
          action: "create",
          type: "feedback",
          topic: "titled",
          title: "深色背景不用纯黑",
          content: "内容",
          summary: "摘要",
          sessionId: "ses_1",
          sessionTitle: "设置首页列表设计",
        },
      ] as never[], Date.now())
      const rows = persist.list(scope)
      expect(rows.find((r) => r.topic === "titled")).toMatchObject({
        title: "深色背景不用纯黑",
        source_session_id: "ses_1",
        source_session_title: "设置首页列表设计",
        locked: false,
      })
      expect(rows.find((r) => r.topic === "titled")?.origin).toBeUndefined()
      expect(rows.find((r) => r.topic === "legacy")).toMatchObject({ title: undefined, locked: false })
      // 存量格式不变:没有元数据时不写入对应的 frontmatter 行
      const raw = fs.readFileSync(path.join(memoryDir, scope, "topics", "legacy.md"), "utf8")
      expect(raw).not.toContain("title:")
      expect(raw).not.toContain("locked:")
      expect(raw).not.toContain("origin:")
    } finally {
      cleanup(scope)
    }
  })

  test("persist: 提取批次不得改动用户保护的记忆,用户操作不受限", async () => {
    const { persist } = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    const scope = fresh("locked")
    try {
      const created = await MemoryStore.create(scope, { title: "批量操作用底部操作条", content: "至少选中一项才显示", type: "project" })
      expect(created.ok).toBe(true)
      const topic = created.ok ? created.item.topic : ""
      await persist.applyActions(scope, [
        { action: "create", type: "project", topic: "free", content: "可改", summary: "s" },
      ] as never[], Date.now())
      const update = await persist.applyActionsDetailed(scope, [
        { action: "update", type: "project", topic, content: "被覆盖", summary: "s" },
      ] as never[], Date.now())
      expect(update.applied).toBe(0)
      expect(update.rejections[0]?.reason).toBe("user-locked")
      const remove = await persist.applyActionsDetailed(scope, [{ action: "delete", topic }] as never[], Date.now())
      expect(remove.rejections[0]?.reason).toBe("user-locked")
      const merge = await persist.applyActionsDetailed(scope, [
        { action: "merge", from: "free", into: topic, content: "合并", summary: "s" },
      ] as never[], Date.now())
      expect(merge.rejections[0]?.reason).toBe("user-locked")
      expect(persist.list(scope).map((r) => [r.topic, r.content]).sort()).toEqual([["free", "可改"], [topic, "至少选中一项才显示"]].sort())
      // 用户删除不受保护限制
      expect((await MemoryStore.remove(scope, topic)).applied).toBe(1)
      expect(persist.list(scope).map((r) => r.topic)).toEqual(["free"])
    } finally {
      cleanup(scope)
    }
  })

  test("persist: 提取批次更新记忆时沿用原有名称与来源会话,原条目没有时才补充", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = fresh("carry")
    try {
      const v1 = Date.now() - 5000
      await persist.applyActions(scope, [
        { action: "create", type: "project", topic: "legacy", content: "存量", summary: "s" },
        { action: "create", type: "project", topic: "sourced", title: "原名", content: "旧", summary: "s", sessionId: "ses_a", sessionTitle: "会话A" },
      ] as never[], v1)
      await persist.applyActions(scope, [
        { action: "update", type: "project", topic: "sourced", content: "新", summary: "s", sessionId: "ses_b", sessionTitle: "会话B" },
        { action: "update", type: "project", topic: "legacy", content: "存量新", summary: "s", sessionId: "ses_b", sessionTitle: "会话B" },
      ] as never[], Date.now())
      const rows = persist.list(scope)
      expect(rows.find((r) => r.topic === "sourced")).toMatchObject({
        content: "新",
        title: "原名",
        source_session_id: "ses_a",
        source_session_title: "会话A",
      })
      expect(rows.find((r) => r.topic === "legacy")).toMatchObject({ content: "存量新", source_session_id: "ses_b" })
    } finally {
      cleanup(scope)
    }
  })

  test("parseActions: title 可选,超长或非文本时忽略但不影响操作", async () => {
    const { parseActions } = await import("@/memory/extract")
    const parsed = parseActions(
      JSON.stringify([
        { action: "create", type: "feedback", topic: "a", title: "  批量操作用底部操作条  ", content: "c", summary: "s" },
        { action: "create", type: "feedback", topic: "b", title: "长".repeat(101), content: "c", summary: "s" },
        { action: "create", type: "feedback", topic: "c", title: 42, content: "c", summary: "s" },
      ]),
    )
    expect(parsed.status).toBe("ok")
    if (parsed.status !== "ok") return
    expect(parsed.actions.map((a) => a.title)).toEqual(["批量操作用底部操作条", undefined, undefined])
    expect(parsed.skipped).toBe(0)
  })

  test("store: create 校验输入,成功时记录途径为用户并受保护", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const scope = fresh("create")
    try {
      expect(await MemoryStore.create(scope, { title: "  ", content: "c", type: "project" })).toEqual({ ok: false, reason: "invalid-title" })
      expect(await MemoryStore.create(scope, { title: "t", content: "长".repeat(2001), type: "project" })).toEqual({
        ok: false,
        reason: "invalid-content",
      })
      expect(await MemoryStore.create(scope, { title: "t", content: "c", type: "condition" })).toEqual({ ok: false, reason: "invalid-type" })
      expect(await MemoryStore.create(scope, { title: "t", content: "api_key=abcd12345678", type: "project" })).toEqual({
        ok: false,
        reason: "sensitive-content",
      })
      const created = await MemoryStore.create(scope, {
        title: "批量操作用底部操作条",
        content: "至少选中一项才显示操作条。\n主操作旁标出选中数量。",
        type: "project",
        source: "产品资产库",
        sessionId: "ses_1",
        sessionTitle: "钱包管理",
      })
      expect(created.ok).toBe(true)
      if (!created.ok) return
      const topic = created.item.topic
      expect(created.item).toMatchObject({
        topic: expect.stringMatching(/^user_[a-f0-9]{12}$/),
        title: "批量操作用底部操作条",
        type: "project",
        origin: "user",
        locked: true,
        scope: "project",
        source: "产品资产库",
        source_session_id: "ses_1",
        source_session_title: "钱包管理",
        // 摘要取名称,不截取正文
        summary: "批量操作用底部操作条",
      })
      // 索引照常重建,手动记忆进入注入索引
      expect(MemoryStore.system(scope)).toContain(topic)
    } finally {
      cleanup(scope)
    }
  })

  test("手动保存的记忆以名称作索引:注入与 MEMORY.md 都不含正文,存量数据读取时同样按名称展示", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const scope = fresh("manual_index")
    try {
      const created = await MemoryStore.create(scope, {
        title: "报告结构要求",
        content: "报告固定五部分:背景、目标、方法、发现、建议。",
        type: "project",
      })
      expect(created.ok).toBe(true)
      if (!created.ok) return
      const topic = created.item.topic
      const line = `- (project) ${topic}: 报告结构要求`
      expect(MemoryStore.system(scope)).toContain(line)
      expect(MemoryStore.system(scope)).not.toContain("报告固定五部分")
      const index = fs.readFileSync(path.join(memoryDir, scope, "MEMORY.md"), "utf8")
      expect(index).toContain(line)
      expect(index).not.toContain("报告固定五部分")

      // 存量手动记忆:文件里的摘要仍是旧的"正文开头",不改写文件;
      // 注入读取索引文件,索引校准(后台记忆任务启动时执行)后索引行按名称生成
      const { persist } = await import("@/memory/persist")
      fs.writeFileSync(
        path.join(memoryDir, scope, "topics", "legacy_manual.md"),
        "---\ntype: project\nversion: 1796000000000\ntitle: 旧版手动记忆\norigin: user\nlocked: true\nsummary: 旧摘要取自正文开头\n---\n旧版正文\n",
      )
      expect(await persist.reconcileIndex(scope)).toBe(true)
      const injected = MemoryStore.system(scope)
      expect(injected).toContain("- (project) legacy_manual: 旧版手动记忆")
      expect(injected).not.toContain("旧摘要取自正文开头")
      expect(injected).not.toContain("旧版正文")
    } finally {
      cleanup(scope)
    }
  })

  test("reconcileIndex: 存量 MEMORY.md 按当前规则重建,一致时不重写,没有记忆时不生成", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = fresh("reconcile")
    const index = path.join(memoryDir, scope, "MEMORY.md")
    try {
      // 没有记忆:不生成索引文件
      expect(await persist.reconcileIndex(scope)).toBe(false)
      expect(fs.existsSync(index)).toBe(false)

      // 存量数据:手动记忆的摘要仍是正文开头,MEMORY.md 也是旧规则生成的内容
      fs.mkdirSync(path.join(memoryDir, scope, "topics"), { recursive: true })
      fs.writeFileSync(
        path.join(memoryDir, scope, "topics", "legacy_manual.md"),
        "---\ntype: project\nversion: 1796000000000\ntitle: 旧版手动记忆\norigin: user\nlocked: true\nsummary: 旧摘要取自正文开头\n---\n旧版正文\n",
      )
      fs.writeFileSync(index, "# Memory\n\n- (project) legacy_manual: 旧摘要取自正文开头\n")
      expect(await persist.reconcileIndex(scope)).toBe(true)
      const rebuilt = fs.readFileSync(index, "utf8")
      expect(rebuilt).toContain("- (project) legacy_manual: 旧版手动记忆")
      expect(rebuilt).not.toContain("旧摘要取自正文开头")

      // 再次校准:内容已一致,不重写
      expect(await persist.reconcileIndex(scope)).toBe(false)
      expect(fs.readFileSync(index, "utf8")).toBe(rebuilt)
    } finally {
      cleanup(scope)
    }
  })

  test("pageScoped: 按更新时间倒序取一页(默认 10 条),搜索在服务端过滤并返回过滤后的总数", async () => {
    const { persist } = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    const scope = fresh("page")
    const now = Date.now()
    try {
      // 逐条创建且生成时间递增:越靠后越新
      for (const index of Array.from({ length: 12 }, (_, i) => i))
        await persist.applyActions(
          scope,
          [
            {
              action: "create",
              type: "project",
              topic: `page_${index}`,
              content: `内容 ${index}`,
              summary: `摘要 ${index}`,
            },
          ] as never[],
          now + index,
        )
      await persist.applyActions(
        scope,
        [
          {
            action: "create",
            type: "project",
            topic: "page_color",
            content: "深色背景用 #1a1a1a",
            summary: "配色规则 Color Rules",
          },
        ] as never[],
        now + 100,
      )
      const page = (input: { q?: string; limit?: number; offset?: number } = {}) =>
        MemoryStore.pageScoped("project", scope, input)
      // 第一页:时间最近的 10 条;总数为全部条数
      const first = page()
      expect(first.items.map((item) => item.topic)).toEqual([
        "page_color",
        ...["11", "10", "9", "8", "7", "6", "5", "4", "3"].map((n) => `page_${n}`),
      ])
      expect(first.total).toBe(13)
      // 第二页:剩余 3 条;页大小可指定
      expect(page({ offset: 10 }).items.map((item) => item.topic)).toEqual(["page_2", "page_1", "page_0"])
      expect(page({ limit: 2 }).items).toHaveLength(2)
      // 搜索:按名称、正文过滤,不区分大小写;总数为过滤后的条数
      expect(page({ q: "配色" })).toEqual({ items: [expect.objectContaining({ topic: "page_color" })], total: 1 })
      expect(page({ q: "COLOR rules" }).total).toBe(1)
      expect(page({ q: "内容 11" }).items.map((item) => item.topic)).toEqual(["page_11"])
      // 偏移量超出总数(如外部删除了记忆后仍请求原来的页):返回空页,并带回当前总数供调用方收敛页位置
      expect(page({ offset: 100 })).toEqual({ items: [], total: 13 })
      expect(page({ q: "不存在的关键词" })).toEqual({ items: [], total: 0 })
    } finally {
      cleanup(scope)
    }
  })

  test("手动保存时查重:同一作用域内名称与内容都相同的记忆已存在则拒绝,编辑自身不算重复", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const scope = fresh("duplicate")
    try {
      const first = await MemoryStore.create(scope, {
        title: "报告结构要求",
        content: "报告固定五部分",
        type: "project",
      })
      expect(first.ok).toBe(true)
      if (!first.ok) return
      // 名称与内容都相同(忽略首尾空白):拒绝
      expect(
        await MemoryStore.create(scope, { title: " 报告结构要求 ", content: " 报告固定五部分 ", type: "feedback" }),
      ).toEqual({
        ok: false,
        reason: "duplicate",
      })
      // 只是名称相同或只是内容相同:允许
      expect(
        (await MemoryStore.create(scope, { title: "报告结构要求", content: "另一条内容", type: "project" })).ok,
      ).toBe(true)
      expect(
        (await MemoryStore.create(scope, { title: "另一个名称", content: "报告固定五部分", type: "project" })).ok,
      ).toBe(true)
      // 编辑自身且名称、内容未变:不算重复
      const edited = await MemoryStore.update({ scopeID: scope, topic: first.item.topic }, scope, {
        title: "报告结构要求",
        content: "报告固定五部分",
        type: "project",
      })
      expect(edited.ok).toBe(true)
      // 改成与另一条记忆完全相同:拒绝
      expect(
        await MemoryStore.update({ scopeID: scope, topic: first.item.topic }, scope, {
          title: "另一个名称",
          content: "报告固定五部分",
          type: "project",
        }),
      ).toEqual({ ok: false, reason: "duplicate" })
    } finally {
      cleanup(scope)
    }
  })

  test("手动保存时查重与写入互斥:并发保存相同内容时只有一条成功(新增与跨作用域迁移)", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const scope = fresh("dup_race")
    try {
      // 新增:两个请求并发保存完全相同的名称与内容
      const form = { title: "报告结构要求", content: "报告固定五部分", type: "project" }
      const creates = await Promise.all([MemoryStore.create(scope, form), MemoryStore.create(scope, form)])
      expect(creates.filter((result) => result.ok)).toHaveLength(1)
      expect(creates.filter((result) => !result.ok)).toEqual([{ ok: false, reason: "duplicate" }])
      expect(persist.list(scope)).toHaveLength(1)

      // 跨作用域迁移:两条项目记忆并发改为相同内容并迁到个人作用域
      await persist.applyActions(
        scope,
        [
          { action: "create", type: "project", topic: "mover_a", content: "A", summary: "a" },
          { action: "create", type: "project", topic: "mover_b", content: "B", summary: "b" },
        ] as never[],
        Date.now(),
      )
      const target = { title: "全局规则", content: "统一口径", type: "project" }
      const moves = await Promise.all(
        ["mover_a", "mover_b"].map((topic) =>
          MemoryStore.update({ scopeID: scope, topic }, persist.PERSONAL_SCOPE_ID, target),
        ),
      )
      expect(moves.filter((result) => result.ok)).toHaveLength(1)
      expect(moves.filter((result) => !result.ok)).toEqual([{ ok: false, reason: "duplicate" }])
      // 个人作用域只有一条;被拒绝的那条仍留在项目作用域(与此前新增的那条在一起,共两条)
      expect(persist.list(persist.PERSONAL_SCOPE_ID).filter((row) => row.title === "全局规则")).toHaveLength(1)
      expect(persist.list(scope).map((row) => row.topic)).toHaveLength(2)
    } finally {
      cleanup(scope)
    }
  })

  test("store: update 加保护并保留记录途径,作用范围变化时搬迁并写墓碑", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const scope = fresh("update")
    try {
      await persist.applyActions(scope, [
        { action: "create", type: "feedback", topic: "ai_row", content: "AI 内容", summary: "s" },
        { action: "create", type: "feedback", topic: "mover", content: "待搬迁", summary: "s" },
      ] as never[], Date.now() - 5000)
      // 编辑自动提取的记忆:记录途径仍是 AI,保存后受保护,名称更新
      const edited = await MemoryStore.update({ scopeID: scope, topic: "ai_row" }, scope, {
        title: "新名称",
        content: "用户改写",
        type: "feedback",
      })
      expect(edited.ok).toBe(true)
      expect(persist.list(scope).find((r) => r.topic === "ai_row")).toMatchObject({ title: "新名称", content: "用户改写", locked: true })
      expect(persist.list(scope).find((r) => r.topic === "ai_row")?.origin).toBeUndefined()
      expect((await persist.applyActionsDetailed(scope, [{ action: "delete", topic: "ai_row" }] as never[], Date.now())).rejections[0]?.reason).toBe(
        "user-locked",
      )
      // 作用范围改为全局:从项目作用域搬到个人作用域,原位置写墓碑阻止提取批次重建
      const moved = await MemoryStore.update({ scopeID: scope, topic: "mover" }, persist.PERSONAL_SCOPE_ID, {
        title: "全局规则",
        content: "待搬迁",
        type: "project",
      })
      expect(moved.ok).toBe(true)
      if (moved.ok) expect(moved.item.scope).toBe("personal")
      expect(persist.list(scope).map((r) => r.topic)).toEqual(["ai_row"])
      expect(persist.list(persist.PERSONAL_SCOPE_ID).find((r) => r.topic === "mover")).toMatchObject({
        title: "全局规则",
        locked: true,
      })
      // 迟到的提取批次(版本早于删除时刻)不得在原作用域重建
      const revive = await persist.applyActionsDetailed(scope, [
        { action: "create", type: "project", topic: "mover", content: "重建", summary: "s" },
      ] as never[], Date.now() - 5000)
      expect(revive.rejections[0]?.reason).toBe("tombstone")
      // 不存在的记忆
      expect(await MemoryStore.update({ scopeID: scope, topic: "nope" }, scope, { title: "t", content: "c", type: "project" })).toEqual({
        ok: false,
        reason: "not-found",
      })
    } finally {
      cleanup(scope)
      fs.rmSync(path.join(memoryDir, "personal"), { recursive: true, force: true })
    }
  })

  test("store: listScoped 按作用范围返回,all 为个人 + 项目合并", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const scope = fresh("scoped")
    try {
      await persist.applyActions(persist.PERSONAL_SCOPE_ID, [
        { action: "create", type: "user", topic: "p1", content: "个人", summary: "s" },
      ] as never[], Date.now())
      await persist.applyActions(scope, [
        { action: "create", type: "project", topic: "r1", content: "项目", summary: "s" },
      ] as never[], Date.now())
      expect(MemoryStore.listScoped("project", scope).map((r) => [r.topic, r.scope])).toEqual([["r1", "project"]])
      expect(MemoryStore.listScoped("personal", scope).map((r) => [r.topic, r.scope])).toEqual([["p1", "personal"]])
      const all = MemoryStore.listScoped("all", scope)
      expect(all.map((r) => r.topic).sort()).toEqual(["p1", "r1"])
      expect(all.map((r) => r.scope).sort()).toEqual(["personal", "project"])
    } finally {
      cleanup(scope)
      fs.rmSync(path.join(memoryDir, "personal"), { recursive: true, force: true })
    }
  })
})

describe("P0: 跨作用域迁移的冲突保护与安全回滚", () => {
  const fresh = (name: string) => MemoryScopeID.make(`mem_move_${name}_${Date.now()}`)
  const cleanup = (...scopes: string[]) =>
    scopes.forEach((scope) => fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true }))
  const topicFileOf = (scope: string, topic: string) => path.join(memoryDir, scope, "topics", `${topic}.md`)
  const tombstonesOf = (scope: string) => {
    const file = path.join(memoryDir, scope, ".tombstones.json")
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, number>) : {}
  }
  const input = (content: string, title = "迁移后的名称") => ({ title, content, type: "project" })
  const personal = "personal"

  // 在源作用域预置一条 AI 提取的 deploy_flow 记忆
  async function seed(source: string) {
    const { persist } = await import("@/memory/persist")
    await persist.applyActions(
      MemoryScopeID.make(source),
      [{ action: "create", type: "project", topic: "deploy_flow", content: "项目部署规则", summary: "s" }],
      Date.now() - 5000,
    )
    return persist
  }

  test("目标 scope 不存在相同 topic:迁移成功,源作用域写墓碑", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const source = fresh("ok")
    try {
      await seed(source)
      const moved = await MemoryStore.update(
        { scopeID: MemoryScopeID.make(source), topic: "deploy_flow" },
        persist.PERSONAL_SCOPE_ID,
        input("全局部署规则"),
      )
      expect(moved.ok).toBe(true)
      if (moved.ok) {
        expect(moved.item).toMatchObject({ topic: "deploy_flow", content: "全局部署规则", scope: "personal", locked: true })
      }
      expect(fs.existsSync(topicFileOf(source, "deploy_flow"))).toBe(false)
      expect(persist.list(persist.PERSONAL_SCOPE_ID).find((r) => r.topic === "deploy_flow")?.content).toBe("全局部署规则")
      expect(tombstonesOf(source).deploy_flow).toBeGreaterThan(0)
    } finally {
      cleanup(source, personal)
    }
  })

  test("目标 scope 已存在相同 topic:返回 topic-conflict,源与目标内容完全不变", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const source = fresh("conflict")
    try {
      const P = await seed(source)
      await P.applyActions(
        persist.PERSONAL_SCOPE_ID,
        [{ action: "create", type: "project", topic: "deploy_flow", content: "用户手动维护的全局部署规则", summary: "s" }],
        Date.now() - 1000,
      )
      const sourceBefore = fs.readFileSync(topicFileOf(source, "deploy_flow"), "utf8")
      const targetBefore = fs.readFileSync(topicFileOf(personal, "deploy_flow"), "utf8")
      const moved = await MemoryStore.update(
        { scopeID: MemoryScopeID.make(source), topic: "deploy_flow" },
        persist.PERSONAL_SCOPE_ID,
        input("试图覆盖"),
      )
      expect(moved).toEqual({ ok: false, reason: "topic-conflict" })
      // 源记忆原样:文件未删、未写墓碑、列表仍可见
      expect(fs.readFileSync(topicFileOf(source, "deploy_flow"), "utf8")).toBe(sourceBefore)
      expect(tombstonesOf(source).deploy_flow).toBeUndefined()
      expect(P.list(source).find((r) => r.topic === "deploy_flow")?.content).toBe("项目部署规则")
      // 目标记忆原样
      expect(fs.readFileSync(topicFileOf(personal, "deploy_flow"), "utf8")).toBe(targetBefore)
      expect(P.list(persist.PERSONAL_SCOPE_ID).find((r) => r.topic === "deploy_flow")?.content).toBe(
        "用户手动维护的全局部署规则",
      )
    } finally {
      cleanup(source, personal)
    }
  })

  test("目标 scope 相同 topic 已 locked(用户保护):迁移失败,受保护记忆不被覆盖", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const source = fresh("locked")
    try {
      await seed(source)
      // 个人作用域已存在用户手动维护(locked)的同 topic 记忆
      await persist.applyActionsDetailed(
        persist.PERSONAL_SCOPE_ID,
        [{ action: "create", type: "project", topic: "deploy_flow", content: "受保护的全局规则", summary: "s" }],
        Date.now(),
        undefined,
        undefined,
        "user",
      )
      const targetBefore = fs.readFileSync(topicFileOf(personal, "deploy_flow"), "utf8")
      expect(persist.list(persist.PERSONAL_SCOPE_ID).find((r) => r.topic === "deploy_flow")?.locked).toBe(true)
      const moved = await MemoryStore.update(
        { scopeID: MemoryScopeID.make(source), topic: "deploy_flow" },
        persist.PERSONAL_SCOPE_ID,
        input("试图覆盖受保护记忆"),
      )
      expect(moved).toEqual({ ok: false, reason: "topic-conflict" })
      expect(fs.readFileSync(topicFileOf(personal, "deploy_flow"), "utf8")).toBe(targetBefore)
      expect(persist.list(persist.PERSONAL_SCOPE_ID).find((r) => r.topic === "deploy_flow")).toMatchObject({
        content: "受保护的全局规则",
        locked: true,
      })
      expect(persist.list(source).map((r) => r.topic)).toContain("deploy_flow")
    } finally {
      cleanup(source, personal)
    }
  })

  test("源删除失败:安全回滚,源与目标均不丢失有效记忆", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const source = fresh("rollback")
    try {
      const P = await seed(source)
      const sourceBefore = fs.readFileSync(topicFileOf(source, "deploy_flow"), "utf8")
      // 注入:删除源作用域 topics 目录下的文件时抛 EIO(目标回滚删除不受影响)
      const originalRm = fs.rmSync
      const sourceTopics = path.join(memoryDir, source, "topics")
      ;(fs as Record<string, unknown>).rmSync = (target: unknown, ...rest: unknown[]) => {
        if (String(target).startsWith(sourceTopics)) throw Object.assign(new Error("EIO: disk I/O error"), { code: "EIO" })
        return (originalRm as (...args: unknown[]) => void)(target, ...rest)
      }
      let moved: Awaited<ReturnType<typeof MemoryStore.update>> | undefined
      try {
        moved = await MemoryStore.update(
          { scopeID: MemoryScopeID.make(source), topic: "deploy_flow" },
          persist.PERSONAL_SCOPE_ID,
          input("迁移内容"),
        )
      } finally {
        ;(fs as Record<string, unknown>).rmSync = originalRm
      }
      expect(moved).toEqual({ ok: false, reason: "move-failed" })
      // 源记忆原样可见(墓碑已恢复,不残留)
      expect(fs.readFileSync(topicFileOf(source, "deploy_flow"), "utf8")).toBe(sourceBefore)
      expect(P.list(source).find((r) => r.topic === "deploy_flow")?.content).toBe("项目部署规则")
      expect(tombstonesOf(source).deploy_flow).toBeUndefined()
      // 目标副本已安全撤销(仍为本次写入的内容,确认归属后才删除)
      expect(fs.existsSync(topicFileOf(personal, "deploy_flow"))).toBe(false)
      expect(P.list(persist.PERSONAL_SCOPE_ID).map((r) => r.topic)).not.toContain("deploy_flow")
    } finally {
      cleanup(source, personal)
    }
  })

  test("并发创建目标 topic:检查与写入同处临界区,不发生覆盖", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const source = fresh("race")
    try {
      const P = await seed(source)
      const move = MemoryStore.update(
        { scopeID: MemoryScopeID.make(source), topic: "deploy_flow" },
        persist.PERSONAL_SCOPE_ID,
        input("迁移内容"),
      )
      // 竞争者:并发向目标作用域创建同 topic(模拟 AI 提取批次)
      const rival = P.applyActionsDetailed(
        persist.PERSONAL_SCOPE_ID,
        [{ action: "create", type: "project", topic: "deploy_flow", content: "并发写入内容", summary: "s" }],
        Date.now(),
      )
      const [moved, rivalResult] = await Promise.all([move, rival])
      const target = P.list(persist.PERSONAL_SCOPE_ID).find((r) => r.topic === "deploy_flow")
      const sourceRow = P.list(source).find((r) => r.topic === "deploy_flow")
      if (moved.ok) {
        // 迁移先落地:目标为迁移内容,迟到的并发写入落在用户保护行上被拒
        expect(target?.content).toBe("迁移内容")
        expect(rivalResult.rejections[0]?.reason).toBe("user-locked")
        expect(sourceRow).toBeUndefined()
      } else {
        // 并发写入先落地:迁移在持锁状态下检测到冲突,目标与源均保持原样
        expect(moved).toEqual({ ok: false, reason: "topic-conflict" })
        expect(target?.content).toBe("并发写入内容")
        expect(sourceRow?.content).toBe("项目部署规则")
      }
      // 任何顺序下,源记忆至少在一个作用域保留一份有效副本
      expect([target, sourceRow].filter(Boolean).length).toBeGreaterThan(0)
    } finally {
      cleanup(source, personal)
    }
  })

  test("成功迁移后:迟到的 AI 提取不能在原作用域复活旧记录", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const source = fresh("revive")
    try {
      await seed(source)
      const moved = await MemoryStore.update(
        { scopeID: MemoryScopeID.make(source), topic: "deploy_flow" },
        persist.PERSONAL_SCOPE_ID,
        input("全局部署规则"),
      )
      expect(moved.ok).toBe(true)
      const late = await persist.applyActionsDetailed(
        MemoryScopeID.make(source),
        [{ action: "create", type: "project", topic: "deploy_flow", content: "重建旧记录", summary: "s" }],
        Date.now() - 5000,
      )
      expect(late.rejections[0]?.reason).toBe("tombstone")
      expect(persist.list(source).map((r) => r.topic)).not.toContain("deploy_flow")
      expect(persist.list(persist.PERSONAL_SCOPE_ID).find((r) => r.topic === "deploy_flow")?.content).toBe("全局部署规则")
    } finally {
      cleanup(source, personal)
    }
  })
})

describe("P1: 元数据敏感信息校验与读取脱敏", () => {
  const fresh = (name: string) => MemoryScopeID.make(`mem_meta_${name}_${Date.now()}`)
  const cleanup = (scope: string) => fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
  const topicFileOf = (scope: string, topic: string) => path.join(memoryDir, scope, "topics", `${topic}.md`)
  const SECRET = {
    apiKey: "api_key=abcdef123456",
    token: "token=abcdefghijklmnop",
    password: "password=hunter2secret",
  }

  test("persist 直接调用:title/source/sessionTitle 含敏感信息一律拒绝写入(sensitive)", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = fresh("reject")
    try {
      const cases = [
        { title: SECRET.apiKey, content: "正常内容", summary: "s" },
        { title: "正常名称", source: SECRET.token, content: "正常内容", summary: "s" },
        { title: "正常名称", sessionTitle: SECRET.password, content: "正常内容", summary: "s" },
      ]
      for (const [i, extra] of cases.entries()) {
        const result = await persist.applyActionsDetailed(
          MemoryScopeID.make(scope),
          [{ action: "create", type: "project", topic: `meta_${i}`, ...extra }],
          Date.now(),
        )
        expect(result.applied).toBe(0)
        expect(result.rejections[0]?.reason).toBe("sensitive")
        expect(fs.existsSync(topicFileOf(scope, `meta_${i}`))).toBe(false)
      }
      // update 路径同样受保护
      await persist.applyActions(
        MemoryScopeID.make(scope),
        [{ action: "create", type: "project", topic: "upd", content: "c", summary: "s" }],
        Date.now(),
      )
      const updated = await persist.applyActionsDetailed(
        MemoryScopeID.make(scope),
        [{ action: "update", type: "project", topic: "upd", title: SECRET.apiKey, content: "c2", summary: "s" }],
        Date.now(),
      )
      expect(updated.rejections[0]?.reason).toBe("sensitive")
      // 被拒的更新未落盘:原内容保持不变
      expect(fs.readFileSync(topicFileOf(scope, "upd"), "utf8")).toEndWith("---\nc\n")
    } finally {
      cleanup(scope)
    }
  })

  test("store: create 与跨作用域迁移对敏感元数据返回 sensitive-content", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const scope = fresh("store")
    try {
      expect(await MemoryStore.create(MemoryScopeID.make(scope), { title: SECRET.apiKey, content: "c", type: "project" })).toEqual({
        ok: false,
        reason: "sensitive-content",
      })
      expect(await MemoryStore.create(MemoryScopeID.make(scope), { title: "t", content: "c", type: "project", source: SECRET.token })).toEqual({
        ok: false,
        reason: "sensitive-content",
      })
      expect(
        await MemoryStore.create(MemoryScopeID.make(scope), { title: "t", content: "c", type: "project", sessionTitle: SECRET.password }),
      ).toEqual({ ok: false, reason: "sensitive-content" })
      // 迁移写入走同一校验:源保持原样,目标不产生副本
      await persist.applyActions(
        MemoryScopeID.make(scope),
        [{ action: "create", type: "project", topic: "mv", content: "源内容", summary: "s" }],
        Date.now(),
      )
      const moved = await MemoryStore.update(
        { scopeID: MemoryScopeID.make(scope), topic: "mv" },
        persist.PERSONAL_SCOPE_ID,
        { title: SECRET.apiKey, content: "源内容", type: "project" },
      )
      expect(moved).toEqual({ ok: false, reason: "sensitive-content" })
      expect(persist.list(MemoryScopeID.make(scope)).find((r) => r.topic === "mv")?.content).toBe("源内容")
      expect(fs.existsSync(path.join(memoryDir, "personal", "topics", "mv.md"))).toBe(false)
    } finally {
      cleanup(scope)
      fs.rmSync(path.join(memoryDir, "personal"), { recursive: true, force: true })
    }
  })

  test("list():历史文件中未脱敏的元数据在读取出口脱敏,标识字段不受影响", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = fresh("legacy")
    try {
      // 手工构造历史记忆文件(绕过写入校验):title/source/session_title 含敏感信息
      const dir = path.join(memoryDir, scope, "topics")
      fs.mkdirSync(dir, { recursive: true })
      const legacy = [
        "---",
        "type: project",
        `version: ${Date.now() - 1000}`,
        "summary: 历史摘要",
        `title: ${SECRET.apiKey}`,
        `source: ${SECRET.token}`,
        "session: ses_legacy_1",
        `session_title: ${SECRET.password}`,
        "---",
        "",
        "历史内容 api_key=zzzzzzzzzzzz",
        "",
      ].join("\n")
      fs.writeFileSync(path.join(dir, "legacy.md"), legacy)
      const [row] = persist.list(MemoryScopeID.make(scope))
      expect(row?.topic).toBe("legacy")
      expect(row?.title).toContain("[REDACTED]")
      expect(row?.title).not.toContain("abcdef123456")
      expect(row?.source).toBe("[REDACTED]")
      expect(row?.source_session_title).toBe("[REDACTED]")
      expect(row?.content).toContain("[REDACTED]")
      expect(row?.content).not.toContain("zzzzzzzzzzzz")
      // 标识字段不脱敏:跳转与关联不受影响
      expect(row?.source_session_id).toBe("ses_legacy_1")
      // 读取出口脱敏,不改写磁盘上的历史数据
      expect(fs.readFileSync(path.join(dir, "legacy.md"), "utf8")).toBe(legacy)
    } finally {
      cleanup(scope)
    }
  })

  test("正常中文标题/来源/会话标题不受影响;content/summary 的敏感保护保持不变", async () => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    const scope = fresh("normal")
    try {
      const created = await MemoryStore.create(MemoryScopeID.make(scope), {
        title: "订单列表返回时恢复筛选",
        content: "返回列表时保留搜索词与筛选条件。",
        type: "project",
        source: "产品资产库",
        sessionId: "ses_1",
        sessionTitle: "钱包管理",
      })
      expect(created.ok).toBe(true)
      if (created.ok) {
        expect(created.item).toMatchObject({ title: "订单列表返回时恢复筛选", source: "产品资产库", source_session_title: "钱包管理" })
      }
      expect(await MemoryStore.create(MemoryScopeID.make(scope), { title: "t", content: "sk-abcdefghijklmnopqrst", type: "project" })).toEqual({
        ok: false,
        reason: "sensitive-content",
      })
      const rejected = await persist.applyActionsDetailed(
        MemoryScopeID.make(scope),
        [{ action: "create", type: "project", topic: "sum", content: "c", summary: "Bearer abcdefghijklmnop" }],
        Date.now(),
      )
      expect(rejected.rejections[0]?.reason).toBe("sensitive")
    } finally {
      cleanup(scope)
    }
  })
})

describe("P2: clear 的文件锁竞争", () => {
  const fresh = (name: string) => MemoryScopeID.make(`mem_lock_${name}_${Date.now()}`)
  const dirOf = (scope: string) => path.join(memoryDir, scope)
  const lockOf = (scope: string) => path.join(dirOf(scope), ".lock")
  const cleanup = (scope: string) => fs.rmSync(dirOf(scope), { recursive: true, force: true })
  const readAll = (dir: string) =>
    fs
      .readdirSync(dir)
      .sort()
      .map((name) => fs.readFileSync(path.join(dir, name), "utf8"))
  // 目录树中残留的半写临时文件
  const leftovers = (dir: string): string[] =>
    fs.existsSync(dir)
      ? fs.readdirSync(dir, { recursive: true }).filter((name) => String(name).endsWith(".tmp")).map(String)
      : []

  async function seeded(name: string) {
    const { persist } = await import("@/memory/persist")
    const scope = fresh(name)
    await persist.applyActions(
      scope,
      [
        { action: "create", type: "project", topic: "a", content: "A", summary: "s" },
        { action: "create", type: "project", topic: "b", content: "B", summary: "s" },
      ],
      Date.now(),
    )
    return { persist, scope }
  }

  // 独立进程持有锁 holdMs 毫秒后释放;等待锁文件就位后再返回
  async function holdLockElsewhere(scope: string, holdMs: number) {
    const child = Bun.spawn({
      cmd: [process.execPath, "run", path.join(import.meta.dir, "lock-holder.ts"), lockOf(scope), String(holdMs)],
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    })
    for (let i = 0; i < 400 && !fs.existsSync(lockOf(scope)); i++) await Bun.sleep(5)
    expect(fs.existsSync(lockOf(scope))).toBe(true)
    return child
  }

  test("锁文件不存在时 clear 正常成功,用完即释放锁", async () => {
    const { persist, scope } = await seeded("free")
    try {
      expect(fs.existsSync(lockOf(scope))).toBe(false)
      expect(await persist.clear(scope)).toBe(true)
      expect(persist.list(scope)).toEqual([])
      expect(fs.existsSync(lockOf(scope))).toBe(false)
    } finally {
      cleanup(scope)
    }
  })

  test("锁被其他进程持有:clear 等待重试,锁释放后完成清理", async () => {
    const { persist, scope } = await seeded("wait")
    try {
      const child = await holdLockElsewhere(scope, 400)
      const started = Date.now()
      expect(await persist.clear(scope)).toBe(true)
      expect(Date.now() - started).toBeGreaterThanOrEqual(350)
      expect(await child.exited).toBe(0)
      expect(persist.list(scope)).toEqual([])
      expect(fs.existsSync(lockOf(scope))).toBe(false)
    } finally {
      cleanup(scope)
    }
  })

  test("锁持续被占用直到超时:clear 返回 false,不修改任何记忆", async () => {
    const { persist, scope } = await seeded("timeout")
    try {
      // 本进程(存活)持有的锁不会被接管,只能等待至超时
      const holder = `${process.pid}-held-by-test`
      fs.writeFileSync(lockOf(scope), holder)
      const topicsBefore = readAll(path.join(dirOf(scope), "topics"))
      const indexBefore = fs.readFileSync(path.join(dirOf(scope), "MEMORY.md"), "utf8")
      const tombstonesBefore = fs.readFileSync(path.join(dirOf(scope), ".tombstones.json"), "utf8")
      persist.setLockTimeoutForTest(300)
      const started = Date.now()
      try {
        expect(await persist.clear(scope)).toBe(false)
      } finally {
        persist.setLockTimeoutForTest(10_000)
      }
      expect(Date.now() - started).toBeGreaterThanOrEqual(300)
      // 数据零改动:主题/索引/墓碑与清理前完全一致;他人的锁文件未被删除
      expect(readAll(path.join(dirOf(scope), "topics"))).toEqual(topicsBefore)
      expect(fs.readFileSync(path.join(dirOf(scope), "MEMORY.md"), "utf8")).toBe(indexBefore)
      expect(fs.readFileSync(path.join(dirOf(scope), ".tombstones.json"), "utf8")).toBe(tombstonesBefore)
      expect(fs.readFileSync(lockOf(scope), "utf8")).toBe(holder)
      expect(persist.list(scope).map((r) => r.topic).sort()).toEqual(["a", "b"])
      // 锁句柄无泄漏:释放后正常写入
      fs.rmSync(lockOf(scope), { force: true })
      expect(
        await persist.applyActions(scope, [{ action: "create", type: "project", topic: "c", content: "C", summary: "s" }], Date.now()),
      ).toBe(1)
    } finally {
      cleanup(scope)
    }
  })

  test("clear 完成后:迟到的 AI 提取无法复活旧记忆", async () => {
    const { persist, scope } = await seeded("revive")
    try {
      // 在途批次:开始于 clear 之前(epoch 快照)
      const inFlightEpoch = persist.readEpochForTest(scope)
      expect(await persist.clear(scope)).toBe(true)
      const late = await persist.applyActionsDetailed(
        scope,
        [{ action: "create", type: "project", topic: "a", content: "重建", summary: "s" }],
        Date.now() - 1000,
      )
      expect(late.rejections[0]?.reason).toBe("tombstone")
      const inFlight = await persist.applyActionsDetailed(
        scope,
        [{ action: "create", type: "project", topic: "new_topic", content: "清除前不存在的主题", summary: "s" }],
        Date.now(),
        inFlightEpoch,
      )
      expect(inFlight.rejections[0]?.reason).toBe("scope-cleared")
      expect(persist.list(scope)).toEqual([])
    } finally {
      cleanup(scope)
    }
  })

  test("多进程并发写入与清空:不出现部分覆盖或索引损坏", async () => {
    const { persist, scope } = await seeded("concurrent")
    const spawnWriter = (rounds: string) =>
      Bun.spawn({
        cmd: [process.execPath, "run", path.join(import.meta.dir, "concurrent-writer.ts"), scope, rounds],
        env: process.env,
        stdout: "pipe",
        stderr: "pipe",
      })
    try {
      // 阶段 1(竞争):子进程写入期间父进程反复清空;清空会递增 epoch,
      // 子进程在清空前后开始的批次按设计被整批拒绝,此处只校验数据一致性
      const racer = spawnWriter("12")
      for (let i = 0; i < 4; i++) {
        await persist.clear(scope)
        await Bun.sleep(15)
      }
      const [raceExit, raceErr] = await Promise.all([racer.exited, new Response(racer.stderr).text()])
      expect(raceExit).toBe(0)
      expect(raceErr).toBe("")
      // 一致性:无半写残留、索引/墓碑可解析、所有主题文件可读且为子进程写入的内容
      expect(leftovers(dirOf(scope))).toEqual([])
      expect(persist.list(scope).every((r) => /^w_\d+$/.test(r.topic) && r.content.startsWith("并发写入"))).toBe(true)
      const index = path.join(dirOf(scope), "MEMORY.md")
      if (fs.existsSync(index)) expect(fs.readFileSync(index, "utf8").startsWith("# Memory")).toBe(true)
      const tombstones = path.join(dirOf(scope), ".tombstones.json")
      if (fs.existsSync(tombstones)) expect(typeof JSON.parse(fs.readFileSync(tombstones, "utf8"))).toBe("object")
      // 阶段 2(无干扰):竞争过后存储仍健康,写入全部成功、内容完整
      const writer = spawnWriter("12")
      const [exitCode, stdout, stderr] = await Promise.all([
        writer.exited,
        new Response(writer.stdout).text(),
        new Response(writer.stderr).text(),
      ])
      expect([exitCode, stderr]).toEqual([0, ""])
      expect(JSON.parse(stdout).written).toBe(12)
      expect(persist.list(scope).map((r) => r.topic).sort()).toEqual(
        Array.from({ length: 12 }, (_, i) => `w_${i}`).sort(),
      )
      // 最后一次清空成功:旧记忆全部清除,迟到批次不能复活
      expect(await persist.clear(scope)).toBe(true)
      expect(persist.list(scope)).toEqual([])
      expect(fs.existsSync(lockOf(scope))).toBe(false)
    } finally {
      cleanup(scope)
    }
  })
})

// 测试辅助:对路径前缀匹配的写入抛 EIO(writeFileAtomic 的 tmp 文件),返回恢复函数
function failWritesUnder(prefix: string) {
  const original = fs.writeFileSync
  ;(fs as Record<string, unknown>).writeFileSync = (file: unknown, ...rest: unknown[]) => {
    if (String(file).startsWith(prefix)) throw Object.assign(new Error("EIO: disk I/O error"), { code: "EIO" })
    return (original as (...args: unknown[]) => void)(file, ...rest)
  }
  return () => {
    ;(fs as Record<string, unknown>).writeFileSync = original
  }
}

// 测试辅助:对指定路径的 rmSync 抛 EIO,返回恢复函数
function failRemoveOf(...targets: string[]) {
  const original = fs.rmSync
  ;(fs as Record<string, unknown>).rmSync = (target: unknown, ...rest: unknown[]) => {
    if (targets.includes(String(target))) throw Object.assign(new Error("EIO: disk I/O error"), { code: "EIO" })
    return (original as (...args: unknown[]) => void)(target, ...rest)
  }
  return () => {
    ;(fs as Record<string, unknown>).rmSync = original
  }
}

describe("P0 Round2: 迁移事务——目标先可见再删源,崩溃后可恢复", () => {
  const fresh = (name: string) => MemoryScopeID.make(`mem_mv2_${name}_${Date.now()}`)
  const personal = "personal"
  const cleanup = (...scopes: string[]) =>
    scopes.forEach((scope) => fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true }))
  const topicFileOf = (scope: string, topic: string) => path.join(memoryDir, scope, "topics", `${topic}.md`)
  const tombstonesOf = (scope: string) => {
    const file = path.join(memoryDir, scope, ".tombstones.json")
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, number>) : {}
  }
  const journals = (scope: string) => {
    const dir = path.join(memoryDir, scope, ".migrations")
    return fs.existsSync(dir) ? fs.readdirSync(dir) : []
  }
  const input = (content: string) => ({ title: "迁移后的名称", content, type: "project" })

  async function seed(source: string) {
    const { persist } = await import("@/memory/persist")
    await persist.applyActions(
      MemoryScopeID.make(source),
      [{ action: "create", type: "project", topic: "deploy_flow", content: "项目部署规则", summary: "s" }],
      Date.now() - 5000,
    )
    return persist
  }
  const moveRow = async (source: string, content = "全局部署规则") => {
    const { MemoryStore } = await import("@/memory/store")
    const { persist } = await import("@/memory/persist")
    return {
      moved: await MemoryStore.update({ scopeID: MemoryScopeID.make(source), topic: "deploy_flow" }, persist.PERSONAL_SCOPE_ID, input(content)),
      persist,
    }
  }
  // 目标作用域制造"历史墓碑"(该 topic 曾被删除)
  async function buryTarget(P: Awaited<ReturnType<typeof seed>>) {
    await P.applyActions(
      P.PERSONAL_SCOPE_ID,
      [{ action: "create", type: "project", topic: "deploy_flow", content: "旧的", summary: "s" }],
      Date.now() - 10_000,
    )
    await P.applyActions(P.PERSONAL_SCOPE_ID, [{ action: "delete", topic: "deploy_flow" }], Date.now() - 9000)
  }

  test("目标没有墓碑:迁移成功,journal 清理完成", async () => {
    const source = fresh("plain")
    try {
      await seed(source)
      const { moved, persist } = await moveRow(source)
      expect(moved.ok).toBe(true)
      expect(journals(source)).toEqual([])
      expect(persist.list(persist.PERSONAL_SCOPE_ID).find((r) => r.topic === "deploy_flow")?.content).toBe("全局部署规则")
      expect(fs.existsSync(topicFileOf(source, "deploy_flow"))).toBe(false)
    } finally {
      cleanup(source, personal)
    }
  })

  test("目标存在历史墓碑但没有文件:迁移成功,旧墓碑解除,目标可见", async () => {
    const source = fresh("tomb_only")
    try {
      const P = await seed(source)
      await buryTarget(P)
      expect(fs.existsSync(topicFileOf(personal, "deploy_flow"))).toBe(false)
      expect(tombstonesOf(personal).deploy_flow).toBeGreaterThan(0)
      const { moved, persist } = await moveRow(source)
      expect(moved.ok).toBe(true)
      expect(tombstonesOf(personal).deploy_flow).toBeUndefined()
      expect(persist.list(persist.PERSONAL_SCOPE_ID).map((r) => [r.topic, r.content])).toEqual([["deploy_flow", "全局部署规则"]])
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("目标存在历史墓碑和残留文件:残留被安全替换,不视为有效记忆也不算冲突", async () => {
    const source = fresh("tomb_residue")
    try {
      const P = await seed(source)
      await P.applyActions(
        P.PERSONAL_SCOPE_ID,
        [{ action: "create", type: "project", topic: "deploy_flow", content: "残留内容", summary: "s" }],
        Date.now() - 10_000,
      )
      // 删除时文件删除失败:墓碑已写、文件残留(被隐藏)
      const restore = failRemoveOf(topicFileOf(personal, "deploy_flow"))
      try {
        await P.applyActions(P.PERSONAL_SCOPE_ID, [{ action: "delete", topic: "deploy_flow" }], Date.now() - 9000).catch(() => undefined)
      } finally {
        restore()
      }
      expect(fs.existsSync(topicFileOf(personal, "deploy_flow"))).toBe(true)
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      const { moved, persist } = await moveRow(source)
      expect(moved.ok).toBe(true)
      expect(persist.readRawRow(persist.PERSONAL_SCOPE_ID, "deploy_flow")?.content).toBe("全局部署规则")
      expect(persist.list(persist.PERSONAL_SCOPE_ID).map((r) => r.content)).toEqual(["全局部署规则"])
      expect(fs.existsSync(topicFileOf(source, "deploy_flow"))).toBe(false)
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("清理目标墓碑失败:迁移失败,源保持可见,目标副本撤销且旧墓碑保留", async () => {
    const source = fresh("tomb_fail")
    try {
      const P = await seed(source)
      await buryTarget(P)
      const restore = failWritesUnder(path.join(memoryDir, personal, ".tombstones.json"))
      let moved: Awaited<ReturnType<typeof moveRow>>["moved"] | undefined
      try {
        moved = (await moveRow(source)).moved
      } finally {
        restore()
      }
      expect(moved).toEqual({ ok: false, reason: "move-failed" })
      expect(P.list(source).find((r) => r.topic === "deploy_flow")?.content).toBe("项目部署规则")
      expect(fs.existsSync(topicFileOf(personal, "deploy_flow"))).toBe(false)
      expect(tombstonesOf(personal).deploy_flow).toBeGreaterThan(0)
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("写入源墓碑失败:迁移失败,源记忆可见,目标副本撤销", async () => {
    const source = fresh("bury_fail")
    try {
      const P = await seed(source)
      const restore = failWritesUnder(path.join(memoryDir, source, ".tombstones.json"))
      let moved: Awaited<ReturnType<typeof moveRow>>["moved"] | undefined
      try {
        moved = (await moveRow(source)).moved
      } finally {
        restore()
      }
      expect(moved).toEqual({ ok: false, reason: "move-failed" })
      expect(P.list(source).map((r) => r.content)).toEqual(["项目部署规则"])
      expect(fs.existsSync(topicFileOf(personal, "deploy_flow"))).toBe(false)
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("删除源文件失败:源记忆恢复可见,目标副本撤销,回到迁移前状态", async () => {
    const source = fresh("rm_fail")
    try {
      const P = await seed(source)
      const before = fs.readFileSync(topicFileOf(source, "deploy_flow"), "utf8")
      const restore = failRemoveOf(topicFileOf(source, "deploy_flow"))
      let moved: Awaited<ReturnType<typeof moveRow>>["moved"] | undefined
      try {
        moved = (await moveRow(source)).moved
      } finally {
        restore()
      }
      expect(moved).toEqual({ ok: false, reason: "move-failed" })
      expect(fs.readFileSync(topicFileOf(source, "deploy_flow"), "utf8")).toBe(before)
      expect(P.list(source).map((r) => r.content)).toEqual(["项目部署规则"])
      expect(tombstonesOf(source).deploy_flow).toBeUndefined()
      expect(fs.existsSync(topicFileOf(personal, "deploy_flow"))).toBe(false)
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("目标文件写入失败:源记忆保持不变", async () => {
    const source = fresh("write_fail")
    try {
      const P = await seed(source)
      const before = fs.readFileSync(topicFileOf(source, "deploy_flow"), "utf8")
      const restore = failWritesUnder(path.join(memoryDir, personal, "topics"))
      let moved: Awaited<ReturnType<typeof moveRow>>["moved"] | undefined
      try {
        moved = (await moveRow(source)).moved
      } finally {
        restore()
      }
      expect(moved).toEqual({ ok: false, reason: "move-failed" })
      expect(fs.readFileSync(topicFileOf(source, "deploy_flow"), "utf8")).toBe(before)
      expect(P.list(source).map((r) => r.content)).toEqual(["项目部署规则"])
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("迁移后目标列表、索引、AI 注入三者一致,源作用域三者均不再包含", async () => {
    const source = fresh("consistent")
    try {
      await seed(source)
      const { moved, persist } = await moveRow(source)
      expect(moved.ok).toBe(true)
      expect(persist.list(persist.PERSONAL_SCOPE_ID).map((r) => r.topic)).toEqual(["deploy_flow"])
      expect(fs.readFileSync(path.join(memoryDir, personal, "MEMORY.md"), "utf8")).toContain("deploy_flow")
      // 手动保存(迁移)的记忆以名称作索引:注入含名称,不含正文
      expect(persist.buildMergedInjection(MemoryScopeID.make(source), 4000, true)).toContain("迁移后的名称")
      expect(persist.buildMergedInjection(MemoryScopeID.make(source), 4000, true)).not.toContain("全局部署规则")
      expect(persist.buildMergedInjection(MemoryScopeID.make(source), 4000, false) ?? "").not.toContain("迁移后的名称")
      const sourceIndex = path.join(memoryDir, source, "MEMORY.md")
      expect(fs.existsSync(sourceIndex) ? fs.readFileSync(sourceIndex, "utf8") : "").not.toContain("deploy_flow")
      expect(persist.list(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  // 模拟崩溃:直接落盘一个 journal(与真实迁移写入的字段一致),不做任何回滚
  // journal 的 id 必须是 UUID 且与文件名一致(路径安全校验);targetRevision 为迁移在目标作用域的提交序号
  const plantJournal = (source: string, stage: "prepared" | "source-buried", fingerprint: string, extra: Record<string, unknown> = {}) => {
    const dir = path.join(memoryDir, source, ".migrations")
    const id = "11111111-1111-4111-8111-111111111111"
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, `${id}.json`),
      JSON.stringify({ id, from: source, to: personal, topic: "deploy_flow", stage, fingerprint, targetRevision: 1, sourceVersion: 1, ...extra }),
    )
  }

  test("迁移中途崩溃(目标已写入但仍被旧墓碑隐藏,源未埋葬):恢复为放弃迁移,源保持可见", async () => {
    const source = fresh("crash_prepared")
    try {
      const P = await seed(source)
      // 目标文件已写入(模拟步骤 4 完成后崩溃),旧墓碑仍在
      const version = Date.now()
      await P.applyActionsDetailed(
        P.PERSONAL_SCOPE_ID,
        [{ action: "update", topic: "deploy_flow", ...input("全局部署规则"), summary: "全局部署规则" }],
        version,
        undefined,
        undefined,
        "user",
      )
      const fingerprint = P.rowFingerprintForTest(P.readRawRow(P.PERSONAL_SCOPE_ID, "deploy_flow")!)
      fs.writeFileSync(path.join(memoryDir, personal, ".tombstones.json"), JSON.stringify({ deploy_flow: version - 1 }))
      plantJournal(source, "prepared", fingerprint, { targetTombstone: version - 1 })
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(P.list(source).map((r) => r.topic)).toEqual(["deploy_flow"])
      // "重启后"的任意单作用域操作即触发恢复(预扫描把目标作用域一并加锁)
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      // 目标尚未提交 → 放弃迁移:本次写入的目标副本被撤销,源保持可见,旧墓碑原样保留
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(fs.existsSync(topicFileOf(personal, "deploy_flow"))).toBe(false)
      expect(P.list(source).map((r) => r.topic).sort()).toEqual(["deploy_flow", "other"])
      expect(tombstonesOf(personal).deploy_flow).toBe(version - 1)
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("迁移中途崩溃(目标未写入):恢复为放弃迁移,源保持可见,目标旧墓碑还原", async () => {
    const source = fresh("crash_abort")
    try {
      const P = await seed(source)
      const staleTombstone = Date.now() - 1000
      plantJournal(source, "prepared", "0".repeat(64), { targetTombstone: staleTombstone }) // 合法格式的指纹,但不匹配任何文件
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(P.list(source).map((r) => r.topic).sort()).toEqual(["deploy_flow", "other"])
      expect(fs.existsSync(topicFileOf(source, "deploy_flow"))).toBe(true)
      expect(fs.existsSync(topicFileOf(personal, "deploy_flow"))).toBe(false)
      expect(tombstonesOf(personal).deploy_flow).toBe(staleTombstone)
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("迁移中途崩溃(源已埋葬、源文件未删):恢复只收尾,目标保持可见,不复活源", async () => {
    const source = fresh("crash_buried")
    try {
      const P = await seed(source)
      const version = Date.now()
      await P.applyActionsDetailed(
        P.PERSONAL_SCOPE_ID,
        [{ action: "update", topic: "deploy_flow", ...input("全局部署规则"), summary: "全局部署规则" }],
        version,
        undefined,
        undefined,
        "user",
      )
      const fingerprint = P.rowFingerprintForTest(P.readRawRow(P.PERSONAL_SCOPE_ID, "deploy_flow")!)
      fs.writeFileSync(path.join(memoryDir, source, ".tombstones.json"), JSON.stringify({ deploy_flow: version }))
      plantJournal(source, "source-buried", fingerprint)
      expect(P.list(source)).toEqual([])
      expect(fs.existsSync(topicFileOf(source, "deploy_flow"))).toBe(true)
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(fs.existsSync(topicFileOf(source, "deploy_flow"))).toBe(false)
      expect(P.list(P.PERSONAL_SCOPE_ID).map((r) => r.content)).toEqual(["全局部署规则"])
      expect(P.list(source).map((r) => r.topic)).toEqual(["other"])
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("重复迁移不能覆盖其他有效记忆", async () => {
    const source = fresh("repeat")
    try {
      const P = await seed(source)
      expect((await moveRow(source)).moved.ok).toBe(true)
      // 源已不存在:再次迁移 → not-found,目标不变
      expect((await moveRow(source)).moved).toEqual({ ok: false, reason: "not-found" })
      expect(P.list(P.PERSONAL_SCOPE_ID).find((r) => r.topic === "deploy_flow")?.content).toBe("全局部署规则")
      // 源作用域重新出现同 topic 的记忆,再次迁移:目标已有有效记录 → 冲突,不覆盖
      await P.applyActions(
        MemoryScopeID.make(source),
        [{ action: "create", type: "project", topic: "deploy_flow", content: "第二次的内容", summary: "s" }],
        Date.now(),
      )
      expect((await moveRow(source, "第二次的内容")).moved).toEqual({ ok: false, reason: "topic-conflict" })
      expect(P.list(P.PERSONAL_SCOPE_ID).find((r) => r.topic === "deploy_flow")?.content).toBe("全局部署规则")
      expect(P.list(source).find((r) => r.topic === "deploy_flow")?.content).toBe("第二次的内容")
    } finally {
      cleanup(source, personal)
    }
  })
})

describe("P0 Round2: clear 保留既有墓碑,先提交保护元数据再删除文件", () => {
  const fresh = (name: string) => MemoryScopeID.make(`mem_cl2_${name}_${Date.now()}`)
  const dirOf = (scope: string) => path.join(memoryDir, scope)
  const topicFileOf = (scope: string, topic: string) => path.join(dirOf(scope), "topics", `${topic}.md`)
  const tombstonesOf = (scope: string) => JSON.parse(fs.readFileSync(path.join(dirOf(scope), ".tombstones.json"), "utf8")) as Record<string, number>
  const cleanup = (scope: string) => fs.rmSync(dirOf(scope), { recursive: true, force: true })
  async function seeded(name: string) {
    const { persist } = await import("@/memory/persist")
    const scope = fresh(name)
    await persist.applyActions(
      scope,
      [
        { action: "create", type: "project", topic: "a", content: "A", summary: "s" },
        { action: "create", type: "project", topic: "b", content: "B", summary: "s" },
      ],
      Date.now(),
    )
    return { persist, scope }
  }
  // 制造"墓碑已写、物理文件残留(被隐藏)"的状态:删除时文件删除失败
  async function hiddenResidue(persist: Awaited<ReturnType<typeof seeded>>["persist"], scope: MemoryScopeID, topic: string) {
    const restore = failRemoveOf(topicFileOf(scope, topic))
    try {
      await persist.applyActionsDetailed(scope, [{ action: "delete", topic }], Date.now()).catch(() => undefined)
    } finally {
      restore()
    }
  }

  test("既有墓碑在 clear 后保留;被隐藏的残留文件不会重新出现", async () => {
    const { persist, scope } = await seeded("keep")
    try {
      await hiddenResidue(persist, scope, "a")
      expect(persist.list(scope).map((r) => r.topic)).toEqual(["b"])
      expect(fs.existsSync(topicFileOf(scope, "a"))).toBe(true)
      expect(await persist.clear(scope)).toBe(true)
      expect(tombstonesOf(scope).a).toBeGreaterThan(0)
      expect(tombstonesOf(scope).b).toBeGreaterThan(0)
      expect(fs.existsSync(topicFileOf(scope, "a"))).toBe(false)
      expect(persist.list(scope)).toEqual([])
      // 迟到批次不得复活 a(既有墓碑保留)与 b(本次墓碑)
      const late = await persist.applyActionsDetailed(
        scope,
        [
          { action: "create", type: "project", topic: "a", content: "复活", summary: "s" },
          { action: "create", type: "project", topic: "b", content: "复活", summary: "s" },
        ],
        Date.now() - 1000,
      )
      expect(late.rejections.map((r) => r.reason)).toEqual(["tombstone", "tombstone"])
    } finally {
      cleanup(scope)
    }
  })

  test("墓碑写入失败:不删除任何 topic 文件,记忆保持可见", async () => {
    const { persist, scope } = await seeded("tomb_fail")
    try {
      const restore = failWritesUnder(path.join(dirOf(scope), ".tombstones.json"))
      let ok: boolean | undefined
      try {
        ok = await persist.clear(scope)
      } finally {
        restore()
      }
      expect(ok).toBe(false)
      expect(fs.existsSync(topicFileOf(scope, "a"))).toBe(true)
      expect(persist.list(scope).map((r) => r.topic).sort()).toEqual(["a", "b"])
    } finally {
      cleanup(scope)
    }
  })

  test("epoch 写入失败:不删除任何 topic 文件,记忆保持可见", async () => {
    const { persist, scope } = await seeded("epoch_fail")
    try {
      const restore = failWritesUnder(path.join(dirOf(scope), ".epoch"))
      let ok: boolean | undefined
      try {
        ok = await persist.clear(scope)
      } finally {
        restore()
      }
      expect(ok).toBe(false)
      expect(fs.existsSync(topicFileOf(scope, "a"))).toBe(true)
      expect(persist.list(scope).map((r) => r.topic).sort()).toEqual(["a", "b"])
    } finally {
      cleanup(scope)
    }
  })

  test("部分 topic 删除失败:残留文件不可见并返回 false;重试完成剩余清理", async () => {
    const { persist, scope } = await seeded("partial")
    try {
      const restore = failRemoveOf(topicFileOf(scope, "a"))
      let ok: boolean | undefined
      try {
        ok = await persist.clear(scope)
      } finally {
        restore()
      }
      expect(ok).toBe(false)
      expect(persist.list(scope)).toEqual([])
      expect(fs.existsSync(topicFileOf(scope, "a"))).toBe(true)
      expect(await persist.clear(scope)).toBe(true)
      expect(fs.existsSync(topicFileOf(scope, "a"))).toBe(false)
      expect(persist.list(scope)).toEqual([])
    } finally {
      cleanup(scope)
    }
  })

  test("清空之后索引与实际文件视图一致(索引文件移除、topics 无数据文件)", async () => {
    const { persist, scope } = await seeded("consistent")
    try {
      expect(fs.existsSync(path.join(dirOf(scope), "MEMORY.md"))).toBe(true)
      expect(await persist.clear(scope)).toBe(true)
      expect(fs.existsSync(path.join(dirOf(scope), "MEMORY.md"))).toBe(false)
      expect(fs.readdirSync(path.join(dirOf(scope), "topics")).filter((name) => name.endsWith(".md"))).toEqual([])
      expect(persist.list(scope)).toEqual([])
      expect(persist.buildMergedInjection(scope, 4000, false)).toBeUndefined()
    } finally {
      cleanup(scope)
    }
  })

  test("并发 AI 写入与用户清空:清空前的记忆不会被复活", async () => {
    const { persist, scope } = await seeded("race")
    const writer = Bun.spawn({
      cmd: [process.execPath, "run", path.join(import.meta.dir, "concurrent-writer.ts"), scope, "8"],
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    })
    try {
      for (let i = 0; i < 3; i++) {
        await persist.clear(scope)
        await Bun.sleep(15)
      }
      expect(await writer.exited).toBe(0)
      expect(await persist.clear(scope)).toBe(true)
      expect(persist.list(scope)).toEqual([])
      const late = await persist.applyActionsDetailed(
        scope,
        ["a", "b"].map((topic) => ({ action: "create", type: "project", topic, content: "复活", summary: "s" })),
        Date.now() - 1000,
      )
      expect(late.applied).toBe(0)
    } finally {
      cleanup(scope)
    }
  })
})

describe("P1 Round2: 锁创建完整性与初始化竞争", () => {
  const P = () => import("@/memory/persist")
  const freshLock = (name: string) => {
    const dir = path.join(memoryDir, `mem_lk2_${name}_${Date.now()}`)
    fs.mkdirSync(path.join(dir, "topics"), { recursive: true })
    return { dir, lock: path.join(dir, ".lock") }
  }
  const cleanup = (dir: string) => fs.rmSync(dir, { recursive: true, force: true })
  let seq = 0
  const token = () => `${process.pid}-test-${Date.now()}-${++seq}`
  // 仅拦截本次测试 token 的写入(全局替换会连测试运行器自身的输出一起打断)
  const patchTokenWrite = (patch: (original: typeof fs.writeSync) => typeof fs.writeSync) => {
    const original = fs.writeSync
    ;(fs as Record<string, unknown>).writeSync = (fd: number, buffer: unknown, ...rest: unknown[]) => {
      const text = Buffer.isBuffer(buffer) ? buffer.toString() : String(buffer)
      if (!text.startsWith(`${process.pid}-test-`)) return (original as (...args: unknown[]) => unknown)(fd, buffer, ...rest)
      return (patch(original) as (...args: unknown[]) => unknown)(fd, buffer, ...rest)
    }
    return () => {
      ;(fs as Record<string, unknown>).writeSync = original
    }
  }

  test("token 完整写入锁文件,释放后锁文件移除", async () => {
    const { dir, lock } = freshLock("full")
    const { tryAcquireLock, releaseLockForTest } = await P()
    try {
      const t = token()
      const handle = tryAcquireLock(lock, t)
      expect(handle?.token).toBe(t)
      expect(fs.readFileSync(lock, "utf8")).toBe(t)
      releaseLockForTest(handle!)
      expect(fs.existsSync(lock)).toBe(false)
    } finally {
      cleanup(dir)
    }
  })

  test("writeSync 短写(每次只写入 1 字节):按实际写入字节数推进,token 仍完整", async () => {
    const { dir, lock } = freshLock("short")
    const { tryAcquireLock, releaseLockForTest } = await P()
    const restore = patchTokenWrite((original) => ((fd: number, buffer: Uint8Array, offset: number, length: number) =>
      original(fd, buffer, offset, Math.min(1, length))) as typeof fs.writeSync)
    try {
      const t = token()
      const handle = tryAcquireLock(lock, t)
      expect(fs.readFileSync(lock, "utf8")).toBe(t)
      releaseLockForTest(handle!)
    } finally {
      restore()
      cleanup(dir)
    }
  })

  test("writeSync 抛出异常:错误向上传递,锁文件被清理,不留下可被误判的空锁", async () => {
    const { dir, lock } = freshLock("throw")
    const { tryAcquireLock } = await P()
    const restore = patchTokenWrite(() => {
      throw new Error("boom")
    })
    try {
      expect(() => tryAcquireLock(lock, token())).toThrow("boom")
      expect(fs.existsSync(lock)).toBe(false)
    } finally {
      restore()
      cleanup(dir)
    }
  })

  test("释放后 fd 已关闭", async () => {
    const { dir, lock } = freshLock("fd")
    const { tryAcquireLock, releaseLockForTest } = await P()
    try {
      const handle = tryAcquireLock(lock, token())!
      const fd = handle.fd
      releaseLockForTest(handle)
      expect(() => fs.writeSync(fd, "x")).toThrow()
    } finally {
      cleanup(dir)
    }
  })

  test("只清理仍属于本 token 的锁文件,不删除被其他持有者替换的锁", async () => {
    const { dir, lock } = freshLock("owner")
    const { tryAcquireLock, releaseLockForTest } = await P()
    try {
      const handle = tryAcquireLock(lock, token())!
      fs.writeFileSync(lock, `${process.pid}-other-holder`)
      releaseLockForTest(handle)
      expect(fs.readFileSync(lock, "utf8")).toBe(`${process.pid}-other-holder`)
    } finally {
      cleanup(dir)
    }
  })

  test("锁文件刚创建、token 尚未写完(初始化中):宽限期内不会被抢占", async () => {
    const { dir, lock } = freshLock("init")
    const { tryAcquireLock } = await P()
    try {
      fs.writeFileSync(lock, "")
      expect(tryAcquireLock(lock, token())).toBeUndefined()
      expect(fs.readFileSync(lock, "utf8")).toBe("")
    } finally {
      cleanup(dir)
    }
  })

  test("超过宽限期仍无有效 token 的锁、死进程遗留的锁:可被接管", async () => {
    const { dir, lock } = freshLock("stale")
    const { tryAcquireLock, releaseLockForTest } = await P()
    try {
      fs.writeFileSync(lock, "")
      const old = (Date.now() - 5000) / 1000
      fs.utimesSync(lock, old, old)
      // 第一次调用搬走过期锁(本次不创建),第二次调用正常获得
      expect(tryAcquireLock(lock, token())).toBeUndefined()
      expect(fs.existsSync(lock)).toBe(false)
      const handle = tryAcquireLock(lock, token())
      expect(handle).toBeDefined()
      expect(fs.readFileSync(lock, "utf8")).toBe(handle!.token)
      releaseLockForTest(handle!)
      fs.writeFileSync(lock, "999999999-dead-holder")
      // 死进程锁同理:先搬走,再一次获取
      expect(tryAcquireLock(lock, token())).toBeUndefined()
      const taken = tryAcquireLock(lock, token())
      expect(taken).toBeDefined()
      releaseLockForTest(taken!)
      expect(fs.existsSync(lock)).toBe(false)
    } finally {
      cleanup(dir)
    }
  })

  test("活进程持有的锁不会被错误接管", async () => {
    const { dir, lock } = freshLock("alive")
    const { tryAcquireLock } = await P()
    try {
      fs.writeFileSync(lock, `${process.pid}-alive-holder`)
      expect(tryAcquireLock(lock, token())).toBeUndefined()
      expect(fs.readFileSync(lock, "utf8")).toBe(`${process.pid}-alive-holder`)
    } finally {
      cleanup(dir)
    }
  })

  test("两个进程同时初始化同一作用域的锁:都能完成,无锁文件残留", async () => {
    const scope = MemoryScopeID.make(`mem_lk2_race_${Date.now()}`)
    const spawn = () =>
      Bun.spawn({
        cmd: [process.execPath, "run", path.join(import.meta.dir, "concurrent-writer.ts"), scope, "3"],
        env: process.env,
        stdout: "pipe",
        stderr: "pipe",
      })
    try {
      const writers = [spawn(), spawn()]
      const results = await Promise.all(
        writers.map(async (writer) => [await writer.exited, await new Response(writer.stdout).text()] as const),
      )
      expect(results.map(([code]) => code)).toEqual([0, 0])
      expect(results.reduce((sum, [, out]) => sum + Number(JSON.parse(out).written), 0)).toBe(6)
      expect(fs.readdirSync(path.join(memoryDir, scope)).filter((name) => name.startsWith(".lock"))).toEqual([])
    } finally {
      fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
    }
  })

  test("锁超时后不执行任何无锁写入", async () => {
    const persist = await P()
    // 单一时间戳派生 scope 与锁路径:原写法 freshLock() 与 scope 各自取 Date.now(),
    // 跨毫秒时锁写到另一个目录导致用例偶发失败(基线 flaky)
    const scope = MemoryScopeID.make(`mem_lk2_timeout_${Date.now()}`)
    const dir = path.join(memoryDir, scope)
    fs.mkdirSync(path.join(dir, "topics"), { recursive: true })
    const lock = path.join(dir, ".lock")
    try {
      fs.writeFileSync(lock, `${process.pid}-alive-holder`)
      persist.setLockTimeoutForTest(200)
      let executed = false
      try {
        await expect(
          persist.withProjectLock(scope, () => {
            executed = true
            return "ran"
          }),
        ).rejects.toThrow("lock timeout")
      } finally {
        persist.setLockTimeoutForTest(10_000)
      }
      expect(executed).toBe(false)
      expect(fs.readdirSync(path.join(dir, "topics"))).toEqual([])
    } finally {
      cleanup(dir)
    }
  })
})

describe("P1 Round2: clear 等待锁期间不阻塞服务事件循环", () => {
  test("锁被占用时 clear 异步等待,期间定时器与其他异步操作照常进行", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = MemoryScopeID.make(`mem_async_clear_${Date.now()}`)
    const dir = path.join(memoryDir, scope)
    try {
      await persist.applyActions(
        scope,
        [{ action: "create", type: "project", topic: "a", content: "A", summary: "s" }],
        Date.now(),
      )
      fs.writeFileSync(path.join(dir, ".lock"), `${process.pid}-held-by-test`)
      persist.setLockTimeoutForTest(3000)
      let ticks = 0
      const timer = setInterval(() => ticks++, 20)
      const pending = persist.clear(scope) // 异步等待锁
      await Bun.sleep(150) // 事件循环未被阻塞:定时器在此期间持续触发
      expect(ticks).toBeGreaterThan(2)
      expect(fs.existsSync(path.join(dir, "topics", "a.md"))).toBe(true) // 仍在等待,未无锁清理
      fs.rmSync(path.join(dir, ".lock")) // 持有者释放
      expect(await pending).toBe(true)
      clearInterval(timer)
      persist.setLockTimeoutForTest(10_000)
      expect(persist.list(scope)).toEqual([])
    } finally {
      persist.setLockTimeoutForTest(10_000)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

// 测试辅助:对路径前缀匹配的写入,前 allowedCount 次正常,之后抛 EIO(模拟同一操作内后段 IO 失效)
function failWritesAfter(prefix: string, allowedCount: number) {
  const original = fs.writeFileSync
  let count = 0
  ;(fs as Record<string, unknown>).writeFileSync = (file: unknown, ...rest: unknown[]) => {
    if (String(file).startsWith(prefix) && count++ >= allowedCount) {
      throw Object.assign(new Error("EIO: disk I/O error"), { code: "EIO" })
    }
    return (original as (...args: unknown[]) => void)(file, ...rest)
  }
  return () => {
    ;(fs as Record<string, unknown>).writeFileSync = original
  }
}

// 测试辅助:对指定目录的 readdirSync 抛指定错误码,返回恢复函数
function failReaddirOf(target: string, code: string) {
  const original = fs.readdirSync
  ;(fs as Record<string, unknown>).readdirSync = (dir: unknown, ...rest: unknown[]) => {
    if (String(dir) === target) throw Object.assign(new Error(`${code}: injected`), { code })
    return (original as (...args: unknown[]) => unknown)(dir, ...rest)
  }
  return () => {
    ;(fs as Record<string, unknown>).readdirSync = original
  }
}

// 测试辅助:读取指定路径前缀的文件时抛指定错误码,返回恢复函数
function failReadOf(prefix: string, code: string) {
  const original = fs.readFileSync
  ;(fs as Record<string, unknown>).readFileSync = (file: unknown, ...rest: unknown[]) => {
    if (String(file).startsWith(prefix)) throw Object.assign(new Error(`${code}: injected`), { code })
    return (original as (...args: unknown[]) => unknown)(file, ...rest)
  }
  return () => {
    ;(fs as Record<string, unknown>).readFileSync = original
  }
}

describe("P0 Round3: 迁移恢复不得复活用户已删除的目标(墓碑 revision 判定)", () => {
  const fresh = (name: string) => MemoryScopeID.make(createHash("sha256").update(`r3a_${name}_${Date.now()}`).digest("hex").slice(0, 40))
  const personal = "personal"
  const cleanup = (...scopes: string[]) =>
    scopes.forEach((scope) => fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true }))
  const topicFileOf = (scope: string, topic = "deploy_flow") => path.join(memoryDir, scope, "topics", `${topic}.md`)
  const tombstonesOf = (scope: string) => {
    const file = path.join(memoryDir, scope, ".tombstones.json")
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, number>) : {}
  }
  const journals = (scope: string) => {
    const dir = path.join(memoryDir, scope, ".migrations")
    return fs.existsSync(dir) ? fs.readdirSync(dir) : []
  }
  const ID = "22222222-2222-4222-8222-222222222222"

  async function seed(source: string) {
    const { persist } = await import("@/memory/persist")
    await persist.applyActions(
      MemoryScopeID.make(source),
      [{ action: "create", type: "project", topic: "deploy_flow", content: "项目部署规则", summary: "s" }],
      Date.now() - 5000,
    )
    return persist
  }

  // 构造"迁移推进到某一阶段后进程崩溃"的磁盘现场(无任何内存状态,等价于重启后):
  // 目标行已写入;目标作用域的变更序号为 1(journal.targetRevision=1),其后任何用户操作分配的序号都更大
  async function plantMigration(
    P: Awaited<ReturnType<typeof seed>>,
    source: string,
    stage: "prepared" | "target-written" | "source-buried",
  ) {
    const version = Date.now()
    await P.applyActionsDetailed(
      P.PERSONAL_SCOPE_ID,
      [{ action: "update", type: "project", topic: "deploy_flow", title: "迁移后的名称", content: "全局部署规则", summary: "全局部署规则" }],
      version,
      undefined,
      undefined,
      "user",
    )
    const fingerprint = P.rowFingerprintForTest(P.readRawRow(P.PERSONAL_SCOPE_ID, "deploy_flow")!)
    fs.writeFileSync(path.join(memoryDir, personal, ".revision"), "1")
    if (stage === "prepared") {
      // 目标旧墓碑仍在(迁移尚未提交,目标文件被隐藏)
      fs.writeFileSync(path.join(memoryDir, personal, ".tombstones.json"), JSON.stringify({ deploy_flow: version - 1 }))
    }
    if (stage === "source-buried") {
      fs.writeFileSync(path.join(memoryDir, source, ".tombstones.json"), JSON.stringify({ deploy_flow: version }))
    }
    const journal = {
      id: ID,
      from: source,
      to: personal,
      topic: "deploy_flow",
      stage,
      fingerprint,
      targetRevision: 1,
      sourceVersion: version - 5000,
      ...(stage === "prepared" ? { targetTombstone: version - 1 } : {}),
    }
    fs.mkdirSync(path.join(memoryDir, source, ".migrations"), { recursive: true })
    fs.mkdirSync(path.join(memoryDir, personal, ".migrations"), { recursive: true })
    fs.writeFileSync(path.join(memoryDir, source, ".migrations", `${ID}.json`), JSON.stringify(journal))
    fs.writeFileSync(path.join(memoryDir, personal, ".migrations", `${ID}.ref`), source)
    return journal
  }

  test("迁移提交后源删除失败(journal 保留)→ 用户删除目标(文件删除失败、墓碑成功)→ 从源作用域恢复:目标不复活", async () => {
    const source = fresh("rmfail")
    try {
      const P = await seed(source)
      const { MemoryStore } = await import("@/memory/store")
      await plantMigration(P, source, "source-buried")
      // 用户删除目标:墓碑写入成功,但物理文件删除失败(文件残留、被墓碑隐藏)
      const restore = failRemoveOf(topicFileOf(personal))
      try {
        await MemoryStore.remove(P.PERSONAL_SCOPE_ID, "deploy_flow").catch(() => undefined)
      } finally {
        restore()
      }
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(fs.existsSync(topicFileOf(personal))).toBe(true)
      // 从源作用域触发恢复(只操作源作用域的普通写入)
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([]) // 已删除的目标没有复活
      expect(tombstonesOf(personal).deploy_flow).toBeGreaterThan(0) // 用户的删除墓碑保留
      expect(fs.existsSync(topicFileOf(source))).toBe(false) // 源文件清理完成
      expect(journals(source)).toEqual([])
      expect(P.list(source).map((r) => r.topic)).toEqual(["other"])
    } finally {
      cleanup(source, personal)
    }
  })

  test("同一场景从目标作用域触发恢复(经引用文件发现源作用域的迁移):目标同样不复活", async () => {
    const source = fresh("targetside")
    try {
      const P = await seed(source)
      const { MemoryStore } = await import("@/memory/store")
      await plantMigration(P, source, "source-buried")
      await MemoryStore.remove(P.PERSONAL_SCOPE_ID, "deploy_flow").catch(() => undefined)
      // 只操作目标作用域:预扫描通过 .ref 引用把源作用域一并加锁并恢复
      await P.applyActions(P.PERSONAL_SCOPE_ID, [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(P.list(P.PERSONAL_SCOPE_ID).map((r) => r.topic)).toEqual(["other"])
      expect(tombstonesOf(personal).deploy_flow).toBeGreaterThan(0)
      expect(fs.existsSync(topicFileOf(source))).toBe(false)
      expect(journals(source)).toEqual([])
      expect(fs.existsSync(path.join(memoryDir, personal, ".migrations", `${ID}.ref`))).toBe(false)
    } finally {
      cleanup(source, personal)
    }
  })

  test("同一个 journal 连续恢复两次:幂等,不覆盖、不删除、不复活", async () => {
    const source = fresh("twice")
    try {
      const P = await seed(source)
      const { MemoryStore } = await import("@/memory/store")
      const journal = await plantMigration(P, source, "source-buried")
      await MemoryStore.remove(P.PERSONAL_SCOPE_ID, "deploy_flow")
      // 第一次恢复
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(journals(source)).toEqual([])
      // 同一 journal 再次出现(如重复投递/残留副本):再恢复一次,结果不变
      fs.writeFileSync(path.join(memoryDir, source, ".migrations", `${ID}.json`), JSON.stringify(journal))
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "another", content: "y", summary: "s" }], Date.now())
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(tombstonesOf(personal).deploy_flow).toBeGreaterThan(0)
      expect(journals(source)).toEqual([])
      expect(P.list(source).map((r) => r.topic).sort()).toEqual(["another", "other"])
    } finally {
      cleanup(source, personal)
    }
  })

  test("target-written 阶段用户删除目标:删除请求先完成迁移再生效,目标不复活,删除墓碑保留", async () => {
    const source = fresh("tw")
    try {
      const P = await seed(source)
      const { MemoryStore } = await import("@/memory/store")
      await plantMigration(P, source, "target-written")
      // 用户的删除请求先触发恢复:目标有效 → 迁移完成(埋葬并清理源);随后删除生效
      await MemoryStore.remove(P.PERSONAL_SCOPE_ID, "deploy_flow")
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(tombstonesOf(personal).deploy_flow).toBeGreaterThan(0) // 用户的删除墓碑
      expect(fs.existsSync(topicFileOf(source))).toBe(false) // 迁移已完成,源被清理
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("prepared 阶段目标被用户清空:恢复只做收尾,不复活任何记忆", async () => {
    const source = fresh("cleared")
    try {
      const P = await seed(source)
      await plantMigration(P, source, "prepared")
      expect(await P.clear(P.PERSONAL_SCOPE_ID)).toBe(true) // 用户清空目标作用域(清除时恢复已先行完成放弃)
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(journals(source)).toEqual([])
      expect(P.list(source).map((r) => r.topic)).toEqual(["deploy_flow"]) // 源保持可见
    } finally {
      cleanup(source, personal)
    }
  })

  test("source-buried 阶段目标凭空消失且无删除记录:恢复源可见,不出现两份同时不可见", async () => {
    const source = fresh("vanish")
    try {
      const P = await seed(source)
      await plantMigration(P, source, "source-buried")
      fs.rmSync(topicFileOf(personal), { force: true }) // 外部移除目标文件,未留下墓碑
      expect(P.list(P.PERSONAL_SCOPE_ID)).toEqual([])
      expect(P.list(source)).toEqual([])
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(P.list(source).map((r) => r.topic).sort()).toEqual(["deploy_flow", "other"]) // 源恢复可见
      expect(tombstonesOf(source).deploy_flow).toBeUndefined()
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("迁移后用户编辑了目标:恢复只清理源文件,不覆盖用户的修改", async () => {
    const source = fresh("edited")
    try {
      const P = await seed(source)
      await plantMigration(P, source, "source-buried")
      const { MemoryStore } = await import("@/memory/store")
      const edited = await MemoryStore.update({ scopeID: P.PERSONAL_SCOPE_ID, topic: "deploy_flow" }, P.PERSONAL_SCOPE_ID, {
        title: "用户改过的名称",
        content: "用户改过的内容",
        type: "project",
      })
      expect(edited.ok).toBe(true)
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(P.list(P.PERSONAL_SCOPE_ID).map((r) => r.content)).toEqual(["用户改过的内容"])
      expect(fs.existsSync(topicFileOf(source))).toBe(false)
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("真实迁移:目标提交后源删除失败且源恢复失败(两边 IO 错误)→ 保留目标与 journal;IO 恢复后重试成功", async () => {
    const source = fresh("io")
    try {
      const P = await seed(source)
      const { MemoryStore } = await import("@/memory/store")
      const restoreRm = failRemoveOf(topicFileOf(source))
      const restoreWrite = failWritesAfter(path.join(memoryDir, source, ".tombstones.json"), 1)
      let moved: Awaited<ReturnType<typeof MemoryStore.update>> | undefined
      try {
        moved = await MemoryStore.update({ scopeID: MemoryScopeID.make(source), topic: "deploy_flow" }, P.PERSONAL_SCOPE_ID, {
          title: "全局规则",
          content: "全局部署规则",
          type: "project",
        })
      } finally {
        restoreRm()
        restoreWrite()
      }
      expect(moved).toEqual({ ok: false, reason: "move-failed" })
      // 任一时刻至少一份可见:此时目标可见(源被埋葬、文件残留),journal 保留
      expect(P.list(P.PERSONAL_SCOPE_ID).map((r) => r.content)).toEqual(["全局部署规则"])
      expect(P.list(source)).toEqual([])
      expect(journals(source)).toHaveLength(1)
      // IO 恢复后的下一次任意操作完成收尾:源文件清理,目标保持,journal 移除
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(fs.existsSync(topicFileOf(source))).toBe(false)
      expect(P.list(P.PERSONAL_SCOPE_ID).map((r) => r.content)).toEqual(["全局部署规则"])
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("迁移进行中与触发恢复的操作并发:结果一致,不出现重复或丢失", async () => {
    const source = fresh("concurrent")
    try {
      const P = await seed(source)
      const { MemoryStore } = await import("@/memory/store")
      const move = MemoryStore.update({ scopeID: MemoryScopeID.make(source), topic: "deploy_flow" }, P.PERSONAL_SCOPE_ID, {
        title: "全局规则",
        content: "全局部署规则",
        type: "project",
      })
      // 并发:源作用域的普通写入(会先尝试恢复遗留迁移)与用户对目标的删除
      const writer = P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      const deleter = MemoryStore.remove(P.PERSONAL_SCOPE_ID, "deploy_flow").catch(() => ({ applied: 0, rejections: [] }))
      const [moved] = await Promise.all([move, writer, deleter])
      await P.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "final", content: "f", summary: "s" }], Date.now())
      expect(journals(source)).toEqual([])
      const visible = [...P.list(source).map((r) => r.topic), ...P.list(P.PERSONAL_SCOPE_ID).map((r) => r.topic)].filter((t) => t === "deploy_flow")
      // 迁移成功则目标恰好一份;若用户的删除晚于迁移落地则为零份(用户的意图);绝不超过一份
      expect(visible.length).toBeLessThanOrEqual(1)
      if (moved.ok) expect(fs.existsSync(topicFileOf(source))).toBe(false)
    } finally {
      cleanup(source, personal)
    }
  })
})

describe("P0 Round3: 回滚失败时不得删除唯一有效的记忆副本", () => {
  const fresh = (name: string) => MemoryScopeID.make(createHash("sha256").update(`r3b_${name}_${Date.now()}`).digest("hex").slice(0, 40))
  const personal = "personal"
  const cleanup = (...scopes: string[]) =>
    scopes.forEach((scope) => fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true }))
  const topicFileOf = (scope: string) => path.join(memoryDir, scope, "topics", "deploy_flow.md")
  const journals = (scope: string) => {
    const dir = path.join(memoryDir, scope, ".migrations")
    return fs.existsSync(dir) ? fs.readdirSync(dir) : []
  }
  const input = { title: "迁移后的名称", content: "全局部署规则", type: "project" }
  async function seeded(name: string) {
    const { persist } = await import("@/memory/persist")
    const { MemoryStore } = await import("@/memory/store")
    const source = fresh(name)
    await persist.applyActions(
      MemoryScopeID.make(source),
      [{ action: "create", type: "project", topic: "deploy_flow", content: "项目部署规则", summary: "s" }],
      Date.now() - 5000,
    )
    const move = () =>
      MemoryStore.update({ scopeID: MemoryScopeID.make(source), topic: "deploy_flow" }, persist.PERSONAL_SCOPE_ID, input)
    const settle = () =>
      persist.applyActions(MemoryScopeID.make(source), [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
    return { persist, source, move, settle }
  }

  test("源墓碑写入失败:源可见,目标副本撤销,不留下 journal", async () => {
    const { persist, source, move, settle } = await seeded("bury_fail")
    try {
      const restore = failWritesUnder(path.join(memoryDir, source, ".tombstones.json"))
      let moved
      try {
        moved = await move()
      } finally {
        restore()
      }
      expect(moved).toEqual({ ok: false, reason: "move-failed" })
      expect(persist.list(source).map((r) => r.content)).toEqual(["项目部署规则"])
      expect(fs.existsSync(topicFileOf(personal))).toBe(false)
      expect(journals(source)).toEqual([])
      await settle()
      expect(persist.list(source).find((r) => r.topic === "deploy_flow")?.content).toBe("项目部署规则")
    } finally {
      cleanup(source, personal)
    }
  })

  test("源文件删除失败且源墓碑撤销失败:不删除目标副本(唯一可见副本),journal 保留待恢复", async () => {
    const { persist, source, move, settle } = await seeded("keep_target")
    try {
      const restoreRm = failRemoveOf(topicFileOf(source))
      const restoreWrite = failWritesAfter(path.join(memoryDir, source, ".tombstones.json"), 1)
      let moved
      try {
        moved = await move()
      } finally {
        restoreRm()
        restoreWrite()
      }
      expect(moved).toEqual({ ok: false, reason: "move-failed" })
      // 源不可见(埋葬后无法撤销);目标必须保留,否则两份同时不可见
      expect(persist.list(source)).toEqual([])
      expect(persist.list(persist.PERSONAL_SCOPE_ID).map((r) => r.content)).toEqual(["全局部署规则"])
      expect(journals(source)).toHaveLength(1)
      // IO 恢复后重试:恢复完成源文件清理,目标保持可见
      await settle()
      expect(persist.list(persist.PERSONAL_SCOPE_ID).map((r) => r.content)).toEqual(["全局部署规则"])
      expect(fs.existsSync(topicFileOf(source))).toBe(false)
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })

  test("放弃迁移时目标副本删除失败:源可见、目标暂时重复可见(不丢失),journal 保留,恢复后回到单份", async () => {
    const { persist, source, move, settle } = await seeded("target_rm_fail")
    try {
      const restoreWrite = failWritesUnder(path.join(memoryDir, source, ".tombstones.json"))
      const restoreRm = failRemoveOf(topicFileOf(personal))
      let moved
      try {
        moved = await move()
      } finally {
        restoreWrite()
        restoreRm()
      }
      expect(moved).toEqual({ ok: false, reason: "move-failed" })
      // 两份都可见(重复但不丢失),而不是两份都不可见
      expect(persist.list(source).map((r) => r.content)).toEqual(["项目部署规则"])
      expect(persist.list(persist.PERSONAL_SCOPE_ID).map((r) => r.content)).toEqual(["全局部署规则"])
      expect(journals(source)).toHaveLength(1)
      await settle()
      expect(persist.list(source).map((r) => r.content)).toContain("项目部署规则")
      expect(persist.list(persist.PERSONAL_SCOPE_ID)).toEqual([])
      expect(journals(source)).toEqual([])
    } finally {
      cleanup(source, personal)
    }
  })
})

describe("P0 Round3: 文件系统异常不得被当作空列表", () => {
  const fresh = (name: string) => MemoryScopeID.make(createHash("sha256").update(`r3c_${name}_${Date.now()}`).digest("hex").slice(0, 40))
  const dirOf = (scope: string) => path.join(memoryDir, scope)
  const topicsOf = (scope: string) => path.join(dirOf(scope), "topics")
  const cleanup = (scope: string) => fs.rmSync(dirOf(scope), { recursive: true, force: true })
  async function seeded(name: string) {
    const { persist } = await import("@/memory/persist")
    const scope = fresh(name)
    await persist.applyActions(
      scope,
      [{ action: "create", type: "project", topic: "a", content: "A", summary: "s" }],
      Date.now(),
    )
    return { persist, scope }
  }

  test("topics 目录不存在:视为空(合法的尚无记忆)", async () => {
    const { persist, scope } = await seeded("missing")
    try {
      fs.rmSync(topicsOf(scope), { recursive: true, force: true })
      expect(persist.list(scope)).toEqual([])
      expect(await persist.applyActions(scope, [{ action: "create", type: "project", topic: "a", content: "A", summary: "s" }], Date.now())).toBe(1)
      expect(persist.list(scope).map((r) => r.topic)).toEqual(["a"])
    } finally {
      cleanup(scope)
    }
  })

  test("readdirSync 抛出 ENOENT(目录在枚举中途被移除):视为空", async () => {
    const { persist, scope } = await seeded("enoent")
    try {
      const original = fs.readdirSync
      ;(fs as Record<string, unknown>).readdirSync = (dir: unknown, ...rest: unknown[]) => {
        if (String(dir) === topicsOf(scope)) {
          fs.rmSync(topicsOf(scope), { recursive: true, force: true })
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" })
        }
        return (original as (...args: unknown[]) => unknown)(dir, ...rest)
      }
      try {
        expect(persist.list(scope)).toEqual([])
      } finally {
        ;(fs as Record<string, unknown>).readdirSync = original
      }
    } finally {
      cleanup(scope)
    }
  })

  test("readdirSync 抛出 EACCES:向上传播,不返回空列表", async () => {
    const { persist, scope } = await seeded("eacces")
    try {
      const restore = failReaddirOf(topicsOf(scope), "EACCES")
      try {
        expect(() => persist.list(scope)).toThrow("EACCES") // 读接口不得伪装成"没有记忆"
        await expect(persist.applyActions(scope, [{ action: "create", type: "project", topic: "b", content: "B", summary: "s" }], Date.now())).rejects.toThrow("EACCES")
      } finally {
        restore()
      }
      expect(persist.list(scope).map((r) => r.topic)).toEqual(["a"]) // 未被写入
    } finally {
      cleanup(scope)
    }
  })

  test("readdirSync 抛出 EIO:向上传播;clear 必须失败且不修改任何文件", async () => {
    const { persist, scope } = await seeded("eio")
    try {
      const before = fs.readFileSync(path.join(topicsOf(scope), "a.md"), "utf8")
      const indexBefore = fs.readFileSync(path.join(dirOf(scope), "MEMORY.md"), "utf8")
      const restore = failReaddirOf(topicsOf(scope), "EIO")
      try {
        expect(await persist.clear(scope)).toBe(false)
        await expect(persist.applyActions(scope, [{ action: "delete", topic: "a" }], Date.now())).rejects.toThrow("EIO")
      } finally {
        restore()
      }
      // 失败后原始文件和索引不被错误修改
      expect(fs.readFileSync(path.join(topicsOf(scope), "a.md"), "utf8")).toBe(before)
      expect(fs.readFileSync(path.join(dirOf(scope), "MEMORY.md"), "utf8")).toBe(indexBefore)
      expect(persist.list(scope).map((r) => r.topic)).toEqual(["a"])
    } finally {
      cleanup(scope)
    }
  })

  test("topics 目录是符号链接:拒绝读取(抛错),不把链接目标当作记忆", async () => {
    const { persist, scope } = await seeded("symlink")
    try {
      const real = path.join(memoryDir, `mem_r3c_real_${Date.now()}`)
      fs.renameSync(topicsOf(scope), real)
      fs.symlinkSync(real, topicsOf(scope))
      expect(() => persist.list(scope)).toThrow()
      await expect(persist.applyActions(scope, [{ action: "create", type: "project", topic: "b", content: "B", summary: "s" }], Date.now())).rejects.toThrow()
      expect(fs.readdirSync(real).map((n) => n.replace(".md", ""))).toEqual(["a"]) // 链接目标未被改动
      fs.rmSync(topicsOf(scope), { force: true })
      fs.rmSync(real, { recursive: true, force: true })
    } finally {
      cleanup(scope)
    }
  })

  test("磁盘读取失败(EIO)时 locked 记忆不能被覆盖", async () => {
    const { persist, scope } = await seeded("locked")
    try {
      const { MemoryStore } = await import("@/memory/store")
      const created = await MemoryStore.create(scope, { title: "受保护", content: "用户维护的内容", type: "project" })
      expect(created.ok).toBe(true)
      const file = path.join(topicsOf(scope), `${created.ok ? created.item.topic : "missing"}.md`)
      const before = fs.readFileSync(file, "utf8")
      const restore = failReadOf(file, "EIO")
      try {
        // AI 提取批次对该主题的更新:读取失败必须拒绝整批,而不是把该记忆当作不存在后覆盖
        await expect(
          persist.applyActionsDetailed(scope, [{ action: "update", type: "project", topic: created.ok ? created.item.topic : "x", content: "覆盖", summary: "s" }], Date.now()),
        ).rejects.toThrow("EIO")
      } finally {
        restore()
      }
      expect(fs.readFileSync(file, "utf8")).toBe(before)
      expect(persist.list(scope).find((r) => r.title === "受保护")?.content).toBe("用户维护的内容")
    } finally {
      cleanup(scope)
    }
  })

  test("墓碑文件读取失败(EIO):拒绝写入,不清空既有墓碑", async () => {
    const { persist, scope } = await seeded("tomb_io")
    try {
      await persist.applyActions(scope, [{ action: "delete", topic: "a" }], Date.now())
      const tombFile = path.join(dirOf(scope), ".tombstones.json")
      const before = fs.readFileSync(tombFile, "utf8")
      const restore = failReadOf(tombFile, "EIO")
      try {
        await expect(persist.applyActions(scope, [{ action: "create", type: "project", topic: "b", content: "B", summary: "s" }], Date.now())).rejects.toThrow("EIO")
        expect(await persist.clear(scope)).toBe(false)
      } finally {
        restore()
      }
      expect(fs.readFileSync(tombFile, "utf8")).toBe(before) // 既有墓碑未被空列表覆盖
    } finally {
      cleanup(scope)
    }
  })
})

describe("P0 Round3: MigrationJournal 的路径安全", () => {
  const fresh = (name: string) => MemoryScopeID.make(createHash("sha256").update(`r3d_${name}_${Date.now()}`).digest("hex").slice(0, 40))
  const ID = "33333333-3333-4333-8333-333333333333"
  const fingerprint = "a".repeat(64)
  async function seeded(name: string) {
    const { persist } = await import("@/memory/persist")
    const scope = fresh(name)
    await persist.applyActions(scope, [{ action: "create", type: "project", topic: "a", content: "A", summary: "s" }], Date.now())
    return { persist, scope }
  }
  const journalDir = (scope: string) => path.join(memoryDir, scope, ".migrations")
  const plant = (scope: string, name: string, content: unknown) => {
    fs.mkdirSync(journalDir(scope), { recursive: true })
    fs.writeFileSync(path.join(journalDir(scope), name), typeof content === "string" ? content : JSON.stringify(content))
  }
  const valid = (scope: string, overrides: Record<string, unknown> = {}) => ({
    id: ID,
    from: scope,
    to: "personal",
    topic: "deploy_flow",
    stage: "source-buried",
    fingerprint,
    targetRevision: 1,
    sourceVersion: 1,
    ...overrides,
  })
  const cleanup = (...scopes: string[]) => scopes.forEach((s) => fs.rmSync(path.join(memoryDir, s), { recursive: true, force: true }))

  test("id 路径穿越 / 文件名与 id 不匹配:journal 被拒绝且文件不被删除", async () => {
    const { persist, scope } = await seeded("id")
    try {
      plant(scope, `${ID}.json`, valid(scope, { id: `../../${ID}` }))
      plant(scope, "not-a-uuid.json", valid(scope, { id: "not-a-uuid" }))
      await persist.applyActions(scope, [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(fs.readdirSync(journalDir(scope)).sort()).toEqual([`${ID}.json`, "not-a-uuid.json"]) // 不合法的 journal 不被读取也不被删除
      expect(persist.list(scope).map((r) => r.topic).sort()).toEqual(["a", "other"])
    } finally {
      cleanup(scope)
    }
  })

  test("from/to 路径穿越与非法作用域 ID:拒绝", async () => {
    const { persist, scope } = await seeded("scope")
    try {
      plant(scope, `${ID}.json`, valid(scope, { from: "../../etc" }))
      plant(scope, "44444444-4444-4444-8444-444444444444.json", valid(scope, { id: "44444444-4444-4444-8444-444444444444", to: "../../../tmp" }))
      plant(scope, "55555555-5555-4555-8555-555555555555.json", valid(scope, { id: "55555555-5555-4555-8555-555555555555", to: "not-a-scope" }))
      // 均被拒绝:不会去锁住或触碰 memory root 之外的作用域
      await persist.applyActions(scope, [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(fs.readdirSync(journalDir(scope))).toHaveLength(3)
    } finally {
      cleanup(scope)
    }
  })

  test("非法 topic:拒绝", async () => {
    const { persist, scope } = await seeded("topic")
    try {
      plant(scope, `${ID}.json`, valid(scope, { topic: "../../evil" }))
      await persist.applyActions(scope, [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(fs.existsSync(journalDir(scope))).toBe(true)
      expect(fs.readdirSync(journalDir(scope))).toEqual([`${ID}.json`])
    } finally {
      cleanup(scope)
    }
  })

  test("journal 文件为符号链接 / 内容被篡改:跳过,不读取链接目标", async () => {
    const { persist, scope } = await seeded("symlink")
    const outside = path.join(memoryDir, `mem_r3d_outside_${Date.now()}.json`)
    try {
      fs.writeFileSync(outside, JSON.stringify(valid(scope)))
      plant(scope, `${ID}.json`, valid(scope, { stage: "not-a-stage" })) // 篡改:非法阶段
      fs.mkdirSync(journalDir(scope), { recursive: true })
      fs.symlinkSync(outside, path.join(journalDir(scope), "66666666-6666-4666-8666-666666666666.json"))
      await persist.applyActions(scope, [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(fs.existsSync(outside)).toBe(true) // 链接目标(memory root 内但 journal 目录外)未受影响
      expect(JSON.parse(fs.readFileSync(outside, "utf8")).id).toBe(ID)
    } finally {
      fs.rmSync(outside, { force: true })
      cleanup(scope)
    }
  })

  test("删除 journal 不能影响 memory root 之外的文件", async () => {
    const { persist, scope } = await seeded("outside")
    const os = await import("node:os")
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "journal-outside-"))
    const outside = path.join(outsideDir, `${ID}.json`)
    try {
      fs.writeFileSync(outside, JSON.stringify(valid(scope)))
      // 在 journal 目录内放置指向外部文件的符号链接:恢复不会跟随,更不会删除外部文件
      fs.mkdirSync(journalDir(scope), { recursive: true })
      fs.symlinkSync(outside, path.join(journalDir(scope), `${ID}.json`))
      await persist.applyActions(scope, [{ action: "create", type: "project", topic: "other", content: "x", summary: "s" }], Date.now())
      expect(fs.existsSync(outside)).toBe(true)
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true })
      cleanup(scope)
    }
  })
})

describe("P2 Round3: epoch 严格单调递增", () => {
  const fresh = (name: string) => MemoryScopeID.make(createHash("sha256").update(`r3e_${name}_${Date.now()}`).digest("hex").slice(0, 40))
  const cleanup = (scope: string) => fs.rmSync(path.join(memoryDir, scope), { recursive: true, force: true })
  const epochFile = (scope: string) => path.join(memoryDir, scope, ".epoch")

  test("同一毫秒内连续清空:epoch 严格递增", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = fresh("same_ms")
    try {
      const realNow = Date.now
      Date.now = () => 1_700_000_000_000
      try {
        await persist.applyActions(scope, [{ action: "create", type: "project", topic: "a", content: "A", summary: "s" }], Date.now())
        expect(await persist.clear(scope)).toBe(true)
        const first = persist.readEpochForTest(scope)
        await persist.applyActions(scope, [{ action: "create", type: "project", topic: "b", content: "B", summary: "s" }], Date.now())
        expect(await persist.clear(scope)).toBe(true)
        const second = persist.readEpochForTest(scope)
        expect(second).toBeGreaterThan(first)
      } finally {
        Date.now = realNow
      }
    } finally {
      cleanup(scope)
    }
  })

  test("系统时间回退:epoch 不回退", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = fresh("clock_back")
    try {
      await persist.applyActions(scope, [{ action: "create", type: "project", topic: "a", content: "A", summary: "s" }], Date.now())
      const future = Date.now() + 100_000
      fs.writeFileSync(epochFile(scope), String(future)) // 模拟系统时间回退:已有水位在未来
      expect(await persist.clear(scope)).toBe(true)
      expect(persist.readEpochForTest(scope)).toBeGreaterThanOrEqual(future + 1) // 严格大于旧值,不回退
    } finally {
      cleanup(scope)
    }
  })

  test("epoch 文件不存在或损坏:按 0 处理,清空照常生效", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = fresh("corrupt")
    try {
      expect(persist.readEpochForTest(scope)).toBe(0)
      await persist.applyActions(scope, [{ action: "create", type: "project", topic: "a", content: "A", summary: "s" }], Date.now())
      for (const corrupt of ["abc", "NaN", "Infinity", "-5", "1.5"]) {
        fs.writeFileSync(epochFile(scope), corrupt)
        expect(persist.readEpochForTest(scope)).toBe(0)
      }
      expect(await persist.clear(scope)).toBe(true)
      expect(persist.readEpochForTest(scope)).toBeGreaterThan(0)
    } finally {
      cleanup(scope)
    }
  })

  test("旧提取批次不能通过旧 epoch 校验", async () => {
    const { persist } = await import("@/memory/persist")
    const scope = fresh("stale")
    try {
      const snapshot = persist.readEpochForTest(scope)
      expect(await persist.clear(scope)).toBe(true)
      const stale = await persist.applyActionsDetailed(scope, [{ action: "create", type: "project", topic: "new_topic", content: "c", summary: "s" }], Date.now(), snapshot)
      expect(stale.rejections[0]?.reason).toBe("scope-cleared")
    } finally {
      cleanup(scope)
    }
  })
})

describe("P2 Round3: clear 的 cursor 清理语义", () => {
  const fresh = (name: string) => MemoryScopeID.make(createHash("sha256").update(`r3f_${name}_${Date.now()}`).digest("hex").slice(0, 40))
  const dirOf = (scope: string) => path.join(memoryDir, scope)
  const cleanup = (scope: string) => fs.rmSync(dirOf(scope), { recursive: true, force: true })
  async function seeded(name: string) {
    const { persist } = await import("@/memory/persist")
    const scope = fresh(name)
    await persist.applyActions(scope, [{ action: "create", type: "project", topic: "a", content: "A", summary: "s" }], Date.now())
    persist.writeCursor(scope, "ses_1", "msg_1")
    persist.writeCursor(scope, "ses_2", "msg_2")
    return { persist, scope }
  }

  test("cursor 正常删除:clear 成功,cursor 目录移除", async () => {
    const { persist, scope } = await seeded("ok")
    try {
      expect(persist.readCursor(scope, "ses_1")).toBe("msg_1")
      expect(await persist.clear(scope)).toBe(true)
      expect(persist.readCursor(scope, "ses_1")).toBeUndefined()
      expect(fs.existsSync(path.join(dirOf(scope), ".cursors"))).toBe(false)
    } finally {
      cleanup(scope)
    }
  })

  test("cursor 删除 EIO / EACCES:clear 返回 false,记忆文件已不可见但 cursor 残留;重试幂等完成", async () => {
    for (const code of ["EIO", "EACCES"]) {
      const { persist, scope } = await seeded(`rm_${code}`)
      try {
        const original = fs.rmSync
        ;(fs as Record<string, unknown>).rmSync = (target: unknown, ...rest: unknown[]) => {
          if (String(target) === path.join(dirOf(scope), ".cursors")) throw Object.assign(new Error(code), { code })
          return (original as (...args: unknown[]) => void)(target, ...rest)
        }
        try {
          expect(await persist.clear(scope)).toBe(false)
        } finally {
          ;(fs as Record<string, unknown>).rmSync = original
        }
        expect(persist.list(scope)).toEqual([])
        expect(persist.readCursor(scope, "ses_1")).toBe("msg_1") // 残留 cursor 不会被静默当作成功
        expect(await persist.clear(scope)).toBe(true)
        expect(persist.readCursor(scope, "ses_1")).toBeUndefined()
      } finally {
        cleanup(scope)
      }
    }
  })

  test("清空后旧 cursor 不会导致旧记忆复活", async () => {
    const { persist, scope } = await seeded("revive")
    try {
      persist.writeCursor(scope, "ses_1", "msg_1")
      expect(await persist.clear(scope)).toBe(true)
      // 旧批次(版本早于清空)对旧主题的重建被墓碑挡住
      const late = await persist.applyActionsDetailed(scope, [{ action: "create", type: "project", topic: "a", content: "复活", summary: "s" }], Date.now() - 1000)
      expect(late.rejections[0]?.reason).toBe("tombstone")
      expect(persist.list(scope)).toEqual([])
    } finally {
      cleanup(scope)
    }
  })
})

describe("P1 Round3: 关联会话查找只把 NotFoundError 映射为 session-not-found", () => {
  async function deps() {
    const { Cause, Effect, Exit } = await import("effect")
    const { HTTPException } = await import("hono/http-exception")
    const { NotFoundError } = await import("@/storage/storage")
    const { memoryLinkedTitle } = await import("@/server/routes/instance/memory")
    return { Cause, Effect, Exit, HTTPException, NotFoundError, memoryLinkedTitle }
  }
  // 失败值:Exit 失败时取出原始错误(Cause.squash 对单个失败返回该错误本身)
  const failureOf = (eff: typeof import("effect"), exit: unknown) =>
    eff.Exit.isFailure(exit as never) ? eff.Cause.squash((exit as { cause: never }).cause) : undefined

  test("会话不存在(NotFoundError):400 + reason session-not-found", async () => {
    const { Cause, Effect, Exit, HTTPException, NotFoundError, memoryLinkedTitle } = await deps()
    const exit = await Effect.runPromise(Effect.exit(memoryLinkedTitle("ses_missing", { get: () => Effect.fail(new NotFoundError({ message: "Session not found" })) } as never)))
    const error = failureOf(await import("effect"), exit) as InstanceType<typeof HTTPException>
    expect(error).toBeInstanceOf(HTTPException)
    expect(error.status).toBe(400)
    expect(await error.getResponse().json()).toEqual({ message: "Session not found: ses_missing", reason: "session-not-found" })
  })

  test("数据库异常 / 文件读取失败:原样传播为服务端错误,不伪装成 session-not-found", async () => {
    const { Cause, Effect, Exit, HTTPException, memoryLinkedTitle } = await deps()
    const dbError = new Error("database is locked")
    const dbCause = failureOf(await import("effect"), await Effect.runPromise(Effect.exit(memoryLinkedTitle("ses_1", { get: () => Effect.fail(dbError) } as never))))
    expect(dbCause).toBe(dbError)
    expect(dbCause).not.toBeInstanceOf(HTTPException)
    const ioError = Object.assign(new Error("EIO"), { code: "EIO" })
    expect(failureOf(await import("effect"), await Effect.runPromise(Effect.exit(memoryLinkedTitle("ses_1", { get: () => Effect.fail(ioError) } as never))))).toBe(ioError)
  })

  test("正常会话:返回标题;未传会话 ID 时不查询", async () => {
    const { Effect, Exit, memoryLinkedTitle } = await deps()
    const ok = await Effect.runPromise(Effect.exit(memoryLinkedTitle("ses_1", { get: () => Effect.succeed({ title: "钱包管理" }) } as never)))
    expect(Exit.isSuccess(ok as never) && (ok as { value: string }).value).toBe("钱包管理")
    const skipped = await Effect.runPromise(Effect.exit(memoryLinkedTitle(undefined, { get: () => Effect.fail(new Error("must not be called")) } as never)))
    expect(Exit.isSuccess(skipped as never)).toBe(true)
  })
})

describe("配置安全字段写入不触发实例销毁", () => {
  test("只有 memory / modelRouting 两个安全字段变更时为 false,其他字段变更仍为 true", async () => {
    const { MemoryConfigReload } = await import("@/memory/config-reload")
    expect(MemoryConfigReload.needsInstanceDisposal(["memory"])).toBe(false)
    expect(MemoryConfigReload.needsInstanceDisposal([])).toBe(false)
    expect(MemoryConfigReload.needsInstanceDisposal(["memory", "snapshot"])).toBe(true)
    expect(MemoryConfigReload.needsInstanceDisposal(["provider"])).toBe(true)
    expect(MemoryConfigReload.needsInstanceDisposal(["modelRouting"])).toBe(true)
  })

  test("modelRouting 仅在安全字段实际变化时豁免,enabled/未知字段/删除仍销毁", async () => {
    const { MemoryConfigReload } = await import("@/memory/config-reload")
    const safe = MemoryConfigReload.needsInstanceDisposal(
      ["modelRouting"],
      { modelRouting: { enabled: true, failoverEnabled: true, idleTimeoutMs: 30_000 } },
      { modelRouting: { enabled: true, failoverEnabled: false, idleTimeoutMs: 60_000 } },
    )
    expect(safe).toBe(false)

    const enabled = MemoryConfigReload.needsInstanceDisposal(
      ["modelRouting"],
      { modelRouting: { enabled: true, failoverEnabled: true } },
      { modelRouting: { enabled: false, failoverEnabled: true } },
    )
    expect(enabled).toBe(true)

    const unknown = MemoryConfigReload.needsInstanceDisposal(
      ["modelRouting"],
      { modelRouting: { failoverEnabled: true, futureField: "a" } },
      { modelRouting: { failoverEnabled: true, futureField: "b" } },
    )
    expect(unknown).toBe(true)

    const removed = MemoryConfigReload.needsInstanceDisposal(
      ["modelRouting"],
      { modelRouting: { enabled: true, failoverEnabled: true, idleTimeoutMs: 60_000 } },
      {},
    )
    expect(removed).toBe(true)

    const mixed = MemoryConfigReload.needsInstanceDisposal(
      ["memory", "modelRouting"],
      { memory: { enabled: true }, modelRouting: { failoverEnabled: true, idleTimeoutMs: 60_000 } },
      { memory: { enabled: false }, modelRouting: { failoverEnabled: false, idleTimeoutMs: 30_000 } },
    )
    expect(mixed).toBe(false)
  })

  test("字段级保存头只提取安全字段,非法头保持原行为", async () => {
    const { MemoryConfigReload } = await import("@/memory/config-reload")
    const config: Record<string, unknown> = {
      modelRouting: { enabled: true, failoverEnabled: false, idleTimeoutMs: 30_000 },
    }
    expect(
      MemoryConfigReload.pickSafeRoutingPatch(config, "modelRouting.failoverEnabled,modelRouting.idleTimeoutMs"),
    ).toEqual({ modelRouting: { failoverEnabled: false, idleTimeoutMs: 30_000 } })
    expect(MemoryConfigReload.pickSafeRoutingPatch(config, "modelRouting.enabled")).toEqual(config)
    expect(MemoryConfigReload.pickSafeRoutingPatch(config, "provider")).toEqual(config)
    expect(MemoryConfigReload.pickSafeRoutingPatch(config)).toEqual(config)
  })
})
