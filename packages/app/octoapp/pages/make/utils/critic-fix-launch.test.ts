/**
 * SPEC-DES-014 流程编排:收到请求、确认、发起、采用、放弃、重新修改,以及不丢用户内容的保护。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/critic-fix-launch.test.ts(在 packages/app 下)
 */
import { describe, expect, test } from "bun:test"
import { createCriticFixer, type CriticFixDeps, type CriticFixPromptInput } from "./critic-fix-launch"
import {
  answerFixItems,
  deriveFixState,
  type CriticFixAck,
  type CriticFixMeta,
  type CriticFixRecord,
  type CriticFixState,
  FIX_MESSAGE,
} from "./critic-fix"

const PAGE = "/w/p.html"
const REPORT = "/w/.critic/p-20261224-100000/report/r.html"
const REQUEST = {
  type: "od:critic-fix",
  requestId: "r1",
  instructions: "# 清单",
  items: [{ id: "i1", no: 3, severity: "P1", group: "direct", title: "标题" }],
}

function setup(overrides: Partial<CriticFixDeps> = {}) {
  const files = new Map<string, string>([[PAGE, "v1"]])
  const s = {
    files,
    current: "main" as string | undefined,
    mainBusy: false,
    confirm: async () => true as boolean,
    adoptAsks: [] as string[],
    adoptAnswer: async () => true as boolean,
    created: [] as Array<{ parentID: string; agent: string; permission: unknown }>,
    prompts: [] as CriticFixPromptInput[],
    tracked: [] as string[],
    records: {} as Record<string, CriticFixRecord>,
    states: {} as Record<string, CriticFixState>,
    toasts: [] as string[],
    startErrors: {} as Record<string, string>,
    closed: [] as string[],
    events: [] as string[],
    decided: [] as string[],
    started: new Set<string>(),
    restoring: false,
    /** 服务端正在运行的会话;Error 表示查询失败 */
    running: new Set<string>() as Set<string> | Error,
    clock: 0,
  }
  const deps: CriticFixDeps = {
    currentSessionID: () => s.current,
    modelKey: () => ({ providerID: "deepseek", modelID: "v4-pro" }),
    support: async () => ({ ok: true, source: PAGE }),
    entries: () =>
      s.tracked.map((id) => ({ id, meta: s.records[id]!.meta, state: s.states[id] ?? { kind: "running" } })),
    restoring: () => s.restoring,
    runningSessions: async () => {
      if (s.running instanceof Error) throw s.running
      return s.running
    },
    confirmFix: async ({ items }) => ((await s.confirm()) ? items : undefined),
    confirmAdopt: (kind) => {
      s.adoptAsks.push(kind)
      return s.adoptAnswer()
    },
    mainBusy: () => s.mainBusy,
    hashFile: async (p) => files.get(p) ?? null,
    copyFile: async (a, b) => {
      if (!files.has(a)) throw new Error("ENOENT")
      files.set(b, files.get(a)!)
    },
    deleteFile: async (p) => {
      s.events.push(`delete ${p}`)
      files.delete(p)
    },
    writeBack: async (source, draft) => {
      s.events.push(`write ${source}`)
      files.set(source, files.get(draft)!)
    },
    closeTab: (p) => s.closed.push(p),
    createSession: async (input) => {
      s.created.push(input)
      return `fix${s.created.length}`
    },
    record: (id) => s.records[id],
    save: (id, record) => (s.records[id] = record),
    instructionsOf: (id) => s.records[id]?.instructions ?? "# 清单",
    track: (id) => s.tracked.push(id),
    setStarting: () => {},
    syncSession: async () => {},
    runPrompt: async (input) => {
      s.prompts.push(input)
      return undefined
    },
    setStartError: (id, message) => (s.startErrors[id] = message),
    hasStarted: (id) => s.started.has(id),
    onDecided: (decision) => s.decided.push(decision),
    refresh: () => {},
    errorMessage: (err, fallback) => (err instanceof Error ? err.message : fallback),
    notify: (t) => s.toasts.push(t.title),
    log: () => {},
    warn: () => {},
    now: () => new Date(2026, 11, 24, 10, 0, ++s.clock),
    ...overrides,
  }
  const fixer = createCriticFixer(deps)
  const ask = async (data: unknown = REQUEST) => {
    const acks: CriticFixAck[] = []
    await fixer.request({ report: REPORT, data, reply: (a) => acks.push(a) })
    return acks
  }
  /** 发起一次修改,AI 改完,进入待采用 */
  const toPending = async (content = "v2") => {
    await ask()
    const id = s.tracked.at(-1)!
    files.set(s.records[id]!.meta.draft, content)
    s.states[id] = { kind: "pending" }
    return { id, meta: s.records[id]!.meta as CriticFixMeta }
  }
  return { s, fixer, ask, toPending }
}

describe("发起修改", () => {
  test("确认后拷贝修改稿、建会话、发指令;原页面不动", async () => {
    const { s, ask } = setup()
    expect((await ask()).map((a) => a.status)).toEqual(["received", "started"])
    const draft = "/w/.critic-fix-20261224-100001-p.html"
    expect(s.files.get(draft)).toBe("v1")
    expect(s.files.get(PAGE)).toBe("v1")
    expect(s.created[0]).toMatchObject({ parentID: "main", agent: "octo_critic_fix" })
    expect(JSON.stringify(s.created[0]!.permission)).toContain(".critic-fix-20261224-100001-p.html")
    const prompt = s.prompts[0]!
    // 传 tools 会整个替换会话权限
    expect("tools" in prompt).toBe(false)
    expect(prompt.parts[0]!.text).toContain(draft)
    expect(prompt.parts[1]!.text).toBe("# 清单")
    expect(prompt.parts[1]!.metadata!.criticFix).toMatchObject({ owner: "fix1", source: PAGE, draft, sourceHash: "v1" })
  })

  test("取消、或确认期间切走对话 → cancelled,不生成修改稿", async () => {
    const a = setup()
    a.s.confirm = async () => false
    expect((await a.ask()).map((x) => x.status)).toEqual(["received", "cancelled"])
    const b = setup()
    b.s.confirm = async () => {
      b.s.current = "other"
      return true
    }
    expect((await b.ask()).map((x) => x.status)).toEqual(["received", "cancelled"])
    for (const { s } of [a, b]) expect([...s.files.keys()]).toEqual([PAGE])
  })

  test("不支持、请求不完整 → rejected,不弹确认", async () => {
    let asked = 0
    const { s, ask } = setup({
      support: async () => ({ ok: false, reason: "unsupported", message: "此类页面暂不支持" }),
      confirmFix: async ({ items }) => {
        asked++
        return items
      },
    })
    expect(await ask()).toEqual([{ status: "rejected", reason: "unsupported", message: "此类页面暂不支持" }])
    expect((await ask({ requestId: "r" })).map((a) => a.reason)).toEqual(["failed"])
    expect([asked, s.created.length]).toEqual([0, 0])
  })

  test("同一页面:确认中、修改中、待采用都回 busy,各有说明", async () => {
    const { s, ask } = setup()
    let release!: (v: boolean) => void
    s.confirm = () => new Promise<boolean>((r) => (release = r))
    const first = ask()
    await new Promise((r) => setTimeout(r))
    const confirming = await ask()
    release(true)
    await first
    const running = await ask()
    s.states.fix1 = { kind: "pending" }
    const pending = await ask()
    const messages = [confirming, running, pending].map((acks) => {
      expect(acks).toHaveLength(1)
      expect(acks[0]).toMatchObject({ status: "rejected", reason: "busy" })
      return acks[0]!.message
    })
    expect(new Set(messages).size).toBe(3)
    expect([running[0]!.lock, pending[0]!.lock]).toEqual(["modifying", "pending"])
    expect(s.created).toHaveLength(1)
  })

  test("采用后:旧报告不能再改,之后重新评审的报告可以", async () => {
    const { s, fixer, ask, toPending } = setup()
    const { id } = await toPending()
    s.states[id] = { kind: "adopted" }
    expect(await ask()).toEqual([
      { status: "rejected", reason: "busy", lock: "stale", message: FIX_MESSAGE.stale },
    ])
    const acks: CriticFixAck[] = []
    const report = "/w/.critic/p-20261224-110000/report/r.html"
    await fixer.request({ report, data: REQUEST, reply: (a) => acks.push(a) })
    expect(acks.map((a) => a.status)).toEqual(["received", "started"])
  })

  test("用户选择的做法写进第一段说明,随元数据保存;重新修改沿用,不再问", async () => {
    let asked = 0
    const { s, fixer, ask } = setup({
      confirmFix: async ({ items }) => {
        asked++
        return answerFixItems(items, () => ({ option: 1 }))
      },
    })
    const choices = [{ question: "要不要确认？", options: ["弹窗确认", "可撤销"] }]
    await ask({ ...REQUEST, items: [{ ...REQUEST.items[0], choices }] })
    expect(s.prompts[0]!.parts[0]!.text).toContain("- 第 3 条（要不要确认？）：可撤销")
    expect(s.prompts[0]!.parts[1]!.text).toBe("# 清单")
    expect(s.records.fix1!.meta.items[0]).toEqual({
      ...REQUEST.items[0]!,
      answers: [{ question: "要不要确认？", answer: "可撤销" }],
    })
    s.states.fix1 = { kind: "failed", reason: "已中止" }
    await fixer.retry("fix1")
    expect(asked).toBe(1)
    expect(s.prompts[1]!.parts[0]!.text).toContain("- 第 3 条（要不要确认？）：可撤销")
  })

  test("建会话失败 → rejected,刚拷贝的修改稿删掉", async () => {
    const { s, ask } = setup({ createSession: async () => Promise.reject(new Error("boom")) })
    expect((await ask()).at(-1)).toEqual({ status: "rejected", reason: "failed", message: "boom" })
    expect([...s.files.keys()]).toEqual([PAGE])
  })

  test("发送失败:弹提示,修改稿与指令保留供重新修改", async () => {
    const { s, ask } = setup({ runPrompt: async () => new Error("Model not found") })
    await ask()
    await new Promise((r) => setTimeout(r))
    expect(s.toasts).toEqual(["修改未能开始"])
    expect(s.startErrors.fix1).toBe("Model not found")
    expect(s.records.fix1!.instructions).toBe("# 清单")
    expect(s.files.size).toBe(2)
  })
})

describe("采用", () => {
  test("写回、记选择、关 tab、删修改稿", async () => {
    const { s, fixer, toPending } = setup()
    const { id, meta } = await toPending()
    await fixer.adopt(id)
    expect(s.files).toEqual(new Map([[PAGE, "v2"]]))
    expect(s.records[id]!.decision).toBe("adopted")
    expect(s.closed).toEqual([meta.draft])
    expect(s.adoptAsks).toEqual([])
  })

  test("原页面又被改过、或已不存在 → 先确认;不同意则都不动", async () => {
    for (const [now, kind] of [
      ["v1b", "changed"],
      [undefined, "missing"],
    ] as const) {
      const { s, fixer, toPending } = setup()
      const { id, meta } = await toPending()
      if (now) s.files.set(PAGE, now)
      else s.files.delete(PAGE)
      s.adoptAnswer = async () => false
      await fixer.adopt(id)
      expect(s.adoptAsks).toEqual([kind])
      expect([s.files.get(PAGE), s.files.get(meta.draft), s.records[id]!.decision]).toEqual([now, "v2", undefined])
      s.adoptAnswer = async () => true
      await fixer.adopt(id)
      expect(s.files.get(PAGE)).toBe("v2")
    }
  })

  test("确认期间原页面再次变化 → 再确认一次", async () => {
    const { s, fixer, toPending } = setup()
    const { id } = await toPending()
    s.files.set(PAGE, "x1")
    s.adoptAnswer = async () => {
      if (s.adoptAsks.length === 1) s.files.set(PAGE, "x2")
      return true
    }
    await fixer.adopt(id)
    expect(s.adoptAsks).toEqual(["changed", "changed"])
    expect(s.files.get(PAGE)).toBe("v2")
  })

  test("主对话回复中不写回(包括确认期间开始回复)", async () => {
    const { s, fixer, toPending } = setup()
    const { id } = await toPending()
    s.mainBusy = true
    await fixer.adopt(id)
    s.mainBusy = false
    s.files.set(PAGE, "x1")
    s.adoptAnswer = async () => (s.mainBusy = true)
    await fixer.adopt(id)
    expect(s.files.get(PAGE)).toBe("x1")
    expect(s.records[id]!.decision).toBeUndefined()
  })

  test("写回失败或写完核对不上 → 修改稿保留,不记已采用", async () => {
    for (const writeBack of [
      async () => Promise.reject(new Error("EACCES")),
      async () => {}, // 没真正写进去
    ]) {
      const { s, fixer, toPending } = setup({ writeBack })
      const { id, meta } = await toPending()
      await fixer.adopt(id)
      expect(s.files.get(meta.draft)).toBe("v2")
      expect(s.records[id]!.decision).toBeUndefined()
      expect(s.toasts).toEqual(["采用失败"])
    }
  })

  test("失败提示:系统报错换成固定说明,主动抛出的中文原因照常显示", async () => {
    const reason = async (message: string) => {
      const shown: Array<string | undefined> = []
      const { fixer, toPending } = setup({
        writeBack: async () => Promise.reject(new Error(message)),
        notify: (t) => shown.push(t.description),
      })
      await fixer.adopt((await toPending()).id)
      return shown
    }
    const fallback = ["文件读写失败，可能正被其他程序占用，请稍后重试"]
    const ipc = "Error invoking remote method 'write-file-buffer': Error: "
    for (const message of [
      "EBUSY: resource busy or locked, open 'C:\\Users\\a\\p.html'",
      `${ipc}EBUSY: resource busy or locked, open 'D:/设计/出库审批.html'`,
      `${ipc}ENOSPC: no space left on device, write`,
    ]) {
      expect(await reason(message)).toEqual(fallback)
    }
    const saved = "修改前的内容未能存入历史记录，原页面没有改动，请稍后重试"
    expect(await reason(saved)).toEqual([saved])

    const shown: Array<string | undefined> = []
    const { s, fixer, toPending } = setup({ notify: (t) => shown.push(t.description) })
    const { id, meta } = await toPending()
    s.files.delete(meta.draft)
    await fixer.adopt(id)
    expect(shown).toEqual(["修改稿已不存在"])
  })

  test("连点只执行一次;不是待采用时不执行", async () => {
    const { s, fixer, toPending } = setup()
    const { id } = await toPending()
    await Promise.all([fixer.adopt(id), fixer.adopt(id), fixer.discard(id)])
    expect(s.events.filter((e) => e.startsWith("write"))).toHaveLength(1)
    s.states[id] = { kind: "adopted" }
    s.files.set(PAGE, "later")
    await fixer.adopt(id)
    expect(s.files.get(PAGE)).toBe("later")
  })
})

test("放弃:只删修改稿,原页面不动", async () => {
  const { s, fixer, toPending } = setup()
  const { id } = await toPending()
  await fixer.discard(id)
  expect(s.files).toEqual(new Map([[PAGE, "v1"]]))
  expect(s.records[id]!.decision).toBe("discarded")
})

test("检查期间切走对话 → cancelled,不弹确认面板", async () => {
  let asked = 0
  const confirmFix: CriticFixDeps["confirmFix"] = async ({ items }) => {
    asked++
    return items
  }
  const a = setup({
    confirmFix,
    support: async () => {
      a.s.current = "other"
      return { ok: true, source: PAGE }
    },
  })
  expect((await a.ask()).map((x) => x.status)).toEqual(["cancelled"])
  const b = setup({
    confirmFix,
    hashFile: async () => {
      b.s.current = "other"
      return "v1"
    },
  })
  expect((await b.ask()).map((x) => x.status)).toEqual(["received", "cancelled"])
  expect(asked).toBe(0)
})

test("修改记录还没查回来 → busy;查回来(或查询失败放开)后可以发起", async () => {
  const { s, ask } = setup()
  s.restoring = true
  expect(await ask()).toEqual([{ status: "rejected", reason: "busy", message: FIX_MESSAGE.loading }])
  s.restoring = false
  expect((await ask()).map((a) => a.status)).toEqual(["received", "started"])
})

test("开始后本地记录不再保留指令全文;没开始时保留,供重新修改", async () => {
  const { s, ask } = setup()
  await ask()
  await Bun.sleep(0)
  expect(s.records.fix1!.instructions).toBe("# 清单")
  const done = setup()
  done.s.started.add("fix1")
  await done.ask()
  await Bun.sleep(0)
  expect(Object.keys(done.s.records.fix1!)).toEqual(["meta"])
})

test("修改稿拷贝后读不出来 → 报错,不残留修改稿", async () => {
  const { s, ask } = setup({ hashFile: async (p) => (p === PAGE ? "v1" : Promise.reject(new Error("EBUSY"))) })
  expect((await ask()).map((a) => a.status)).toEqual(["received", "rejected"])
  expect([...s.files.keys()]).toEqual([PAGE])
})

describe("重新修改与旧修改稿清理", () => {
  test("重新修改:同一批条目另起一次,旧修改稿删除,基于当前原页面", async () => {
    const { s, fixer, toPending } = setup()
    const { id, meta } = await toPending()
    s.states[id] = { kind: "failed", reason: "已中止" }
    s.files.set(PAGE, "v1c")
    await fixer.retry(id)
    expect(s.tracked).toEqual(["fix1", "fix2"])
    expect(s.files.has(meta.draft)).toBe(false)
    expect(s.files.get(s.records.fix2!.meta.draft)).toBe("v1c")
    expect(s.records.fix2!.meta.items).toEqual(meta.items)
  })

  test("只清理同一页面、本会话的「未完成 / 未改动」", async () => {
    const { s, ask } = setup()
    const add = (id: string, patch: Partial<CriticFixMeta>, state: CriticFixState) => {
      const draft = `/w/.critic-fix-20261224-09000${s.tracked.length}-p.html`
      s.files.set(draft, "x")
      s.records[id] = {
        meta: { owner: id, source: PAGE, draft, report: REPORT, items: [], sourceHash: "v1", ...patch },
      }
      s.states[id] = state
      s.tracked.push(id)
      return patch.draft ?? draft
    }
    const failed = add("a", {}, { kind: "failed", reason: "" })
    const unchanged = add("b", {}, { kind: "unchanged" })
    const other = add("c", { source: "/w/q.html" }, { kind: "failed", reason: "" })
    const copied = add("d", { owner: "elsewhere" }, { kind: "failed", reason: "" })
    // 元数据里的路径不是修改稿:绝不能删
    const wrong = add("e", { draft: PAGE }, { kind: "failed", reason: "" })
    await ask()
    expect([failed, unchanged, other, copied, wrong].map((p) => s.files.has(p))).toEqual([
      false,
      false,
      true,
      true,
      true,
    ])
  })

  test("显示「未完成」但服务端仍在运行、或查询失败 → 不删修改稿,不开始新的修改", async () => {
    for (const [running, message] of [
      [new Set(["fix1"]), FIX_MESSAGE.running],
      [new Error("timeout"), FIX_MESSAGE.unknown],
    ] as const) {
      const notes: Array<string | undefined> = []
      const { s, fixer, ask, toPending } = setup({ notify: (t) => notes.push(t.description) })
      const { id, meta } = await toPending("改到一半")
      s.states[id] = { kind: "failed", reason: "修改已中断" }
      s.running = running
      await fixer.retry(id)
      expect(notes).toEqual([message])
      expect(await ask()).toEqual([{ status: "rejected", reason: "busy", message }])
      expect(s.files.get(meta.draft)).toBe("改到一半")
      expect(s.created).toHaveLength(1)
      // 之后查到已结束:可以重新修改
      s.running = new Set()
      await fixer.retry(id)
      expect(s.created).toHaveLength(2)
      expect(s.files.has(meta.draft)).toBe(false)
    }
  })

  test("没有旧修改时不查询服务端,查询失败也不影响发起", async () => {
    const { s, ask } = setup()
    s.running = new Error("timeout")
    expect((await ask()).map((a) => a.status)).toEqual(["received", "started"])
  })

  test("建会话期间切走对话:只清理原对话的旧修改稿", async () => {
    const { s, fixer, toPending } = setup({
      createSession: async () => {
        if (s.tracked.length === 0) return "fix1"
        // 切到另一个对话,它也有一份同一页面「未完成」的修改
        s.current = "other"
        s.tracked = ["b"]
        return "fix2"
      },
    })
    const { id, meta } = await toPending()
    s.states[id] = { kind: "failed", reason: "" }
    const other = "/w/.critic-fix-20261224-090000-p.html"
    s.files.set(other, "别的对话的")
    s.records.b = { meta: { ...meta, owner: "b", draft: other } }
    s.states.b = { kind: "failed", reason: "" }
    await fixer.retry(id)
    expect(s.files.has(meta.draft)).toBe(false)
    expect(s.files.get(other)).toBe("别的对话的")
  })

  test("指令丢失时提示从报告重新发起", async () => {
    const { s, fixer, toPending } = setup({ instructionsOf: () => undefined })
    const { id } = await toPending()
    s.states[id] = { kind: "unchanged" }
    await fixer.retry(id)
    expect(s.toasts).toEqual(["无法重新修改"])
    expect(s.created).toHaveLength(1)
  })
})

test("埋点只记生效的选择:取消、失败的不算,连点只记一次", async () => {
  const { s, fixer, toPending } = setup()
  const first = await toPending()
  s.files.set(PAGE, "x1")
  s.adoptAnswer = async () => false
  await fixer.adopt(first.id)
  expect(s.decided).toEqual([])
  s.adoptAnswer = async () => true
  await Promise.all([fixer.adopt(first.id), fixer.adopt(first.id)])
  expect(s.decided).toEqual(["adopted"])

  const kept = setup()
  await kept.fixer.discard((await kept.toPending()).id)
  expect(kept.s.decided).toEqual(["discarded"])

  const failed = setup({ writeBack: async () => Promise.reject(new Error("EACCES")) })
  await failed.fixer.adopt((await failed.toPending()).id)
  expect(failed.s.decided).toEqual([])
})

test("采用后若删稿失败,状态仍是已采用", async () => {
  const { s, fixer, toPending } = setup({ deleteFile: async () => Promise.reject(new Error("EBUSY")) })
  const { id, meta } = await toPending()
  await fixer.adopt(id)
  const state = deriveFixState({
    sessionID: id,
    meta,
    decision: s.records[id]!.decision,
    files: { draft: "v2", source: "v2" },
    messages: [],
  })
  expect(state.kind).toBe("adopted")
  expect(s.toasts).toEqual([])
})
