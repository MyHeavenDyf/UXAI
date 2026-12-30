/**
 * SPEC-DES-013 发起评审的编排:在途保护、切换对话、发起失败。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/critic-launch.test.ts(在 packages/app 下)
 */
import { describe, expect, test } from "bun:test"
import { createCriticLauncher, type CriticCommandInput, type CriticLaunchDeps } from "./critic-launch"
import type { CriticSnapshot } from "./critic-review"

const SNAP: CriticSnapshot = {
  snapshotFile: "/p/.critic-1-page.html",
  outputDir: "/p/.critic/page-1",
  reportDir: "/p/.critic/page-1/report",
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function setup(overrides: Partial<CriticLaunchDeps> = {}) {
  const state = {
    current: "ses_a" as string | undefined,
    launching: [] as boolean[],
    tracked: [] as string[],
    starting: new Set<string>(),
    remembered: [] as string[],
    startErrors: {} as Record<string, string>,
    toasts: [] as Array<{ title: string; description?: string; variant?: string }>,
    commands: [] as CriticCommandInput[],
    created: [] as Array<{ parentID: string; agent: string; title: string }>,
    started: new Set<string>(),
    settled: [] as string[],
  }
  let n = 0
  const command = deferred<unknown>()
  const deps: CriticLaunchDeps = {
    currentSessionID: () => state.current,
    modelKey: () => ({ providerID: "deepseek", modelID: "v4-pro" }),
    isBusy: () => false,
    blockedBy: () => undefined,
    setLaunching: (v) => state.launching.push(v),
    snapshot: async () => SNAP,
    createSession: async (input) => {
      state.created.push(input)
      return `critic_${++n}`
    },
    remember: (id) => state.remembered.push(id),
    track: (id) => state.tracked.push(id),
    setStarting: (id, v) => (v ? state.starting.add(id) : state.starting.delete(id)),
    syncSession: async () => {},
    runCommand: (input) => {
      state.commands.push(input)
      return command.promise
    },
    setStartError: (id, message) => (state.startErrors[id] = message),
    hasStarted: (id) => state.started.has(id),
    errorMessage: (err, fallback) => (err instanceof Error ? err.message : typeof err === "string" ? err : fallback),
    notify: (toast) => state.toasts.push(toast),
    log: () => {},
    warn: () => {},
    onSettled: (id) => state.settled.push(id),
    ...overrides,
  }
  return { state, command, launcher: createCriticLauncher(deps) }
}

const flush = () => new Promise((r) => setTimeout(r, 0))

describe("createCriticLauncher", () => {
  test("正常发起:建子会话、加进当前对话、执行命令(报告目录作为 [Artifact Folder]),不等待命令返回", async () => {
    const { state, command, launcher } = setup()
    const result = await launcher.launch("/p/page.html")
    expect(result).toEqual({ kind: "started", criticID: "critic_1", tracked: true })
    expect(state.created).toEqual([{ parentID: "ses_a", agent: "octo_critic", title: "DMG 预审 · page.html" }])
    expect(state.remembered).toEqual(["critic_1"])
    expect(state.tracked).toEqual(["critic_1"])
    expect(state.starting.has("critic_1")).toBe(true)
    expect(state.launching).toEqual([true, false])

    const cmd = state.commands[0]!
    expect(cmd.sessionID).toBe("critic_1")
    expect(cmd.command).toBe("DMG预审")
    expect(cmd.agent).toBe("octo_critic")
    expect(cmd.model).toBe("deepseek/v4-pro")
    expect(cmd.arguments).toBe("评估下这个页面: /p/.critic-1-page.html, 评估结果保存到目录: /p/.critic/page-1/")
    expect(cmd.parts[0]!.text.startsWith("[Artifact Folder]: /p/.critic/page-1/report\n")).toBe(true)
    expect(cmd.parts[1]!.metadata).toEqual({
      criticReview: { source: "/p/page.html", snapshot: "/p/.critic-1-page.html", skill: "DMG预审" },
    })

    command.resolve(undefined)
    await flush()
    expect(state.starting.has("critic_1")).toBe(false)
    expect(state.settled).toEqual(["critic_1"])
    expect(state.toasts).toEqual([])
  })

  test("Auto 模型在执行命令时透传候选列表与思考档位", async () => {
    const { state, command, launcher } = setup({
      modelKey: () => ({
        providerID: "auto",
        modelID: "auto",
        variant: "high",
        candidates: ["provider-a/model-a", "provider-b/model-b"],
        autoCandidates: ["provider-a/model-a", "provider-b/model-b"],
      }),
    })
    await launcher.launch("/p/page.html")
    const cmd = state.commands[0]!
    expect(cmd.model).toBe("auto/auto")
    expect(cmd.variant).toBe("high")
    expect(cmd.candidates).toEqual(["provider-a/model-a", "provider-b/model-b"])
    expect(cmd.autoCandidates).toEqual(["provider-a/model-a", "provider-b/model-b"])
    command.resolve(undefined)
    await flush()
  })

  test("手动模型执行命令时仍透传 Auto 候选范围", async () => {
    const { state, command, launcher } = setup({
      modelKey: () => ({
        providerID: "deepseek",
        modelID: "v4-pro",
        autoCandidates: ["provider-a/model-a", "provider-b/model-b"],
      }),
    })
    await launcher.launch("/p/page.html")
    const cmd = state.commands[0]!
    expect(cmd.model).toBe("deepseek/v4-pro")
    expect(cmd.candidates).toBeUndefined()
    expect(cmd.autoCandidates).toEqual(["provider-a/model-a", "provider-b/model-b"])
    command.resolve(undefined)
    await flush()
  })

  test("在途保护:拍快照 / 建会话期间再次发起直接忽略(双击「重新评审」)", async () => {
    const snap = deferred<CriticSnapshot>()
    const { state, launcher } = setup({ snapshot: () => snap.promise })
    const first = launcher.launch("/p/page.html")
    expect(launcher.launching()).toBe(true)
    expect(await launcher.launch("/p/page.html")).toEqual({ kind: "skipped", reason: "launching" })
    snap.resolve(SNAP)
    await first
    expect(state.created).toHaveLength(1)
    expect(launcher.launching()).toBe(false)
    // 发起结束后可再次发起
    expect((await launcher.launch("/p/page.html")).kind).toBe("started")
  })

  test("本对话已有评审进行中 → 提示,不发起", async () => {
    const { state, launcher } = setup({ isBusy: () => true })
    expect(await launcher.launch("/p/page.html")).toEqual({ kind: "skipped", reason: "busy" })
    expect(state.toasts[0]!.title).toBe("当前对话已有评审在进行")
    expect(state.created).toHaveLength(0)
  })

  test("这个页面的上一次修改还没处理完 → 提示原因,不发起;其他页面照常", async () => {
    const { state, launcher } = setup({ blockedBy: (p) => (p === "/p/page.html" ? "请先处理上一份修改稿" : undefined) })
    expect(await launcher.launch("/p/page.html")).toEqual({ kind: "skipped", reason: "busy" })
    expect(state.toasts).toEqual([{ title: "请先处理上一份修改稿" }])
    expect(await launcher.launch("/p/other.html")).toMatchObject({ kind: "started" })
  })

  test("会话或模型未就绪 → 提示,不发起", async () => {
    const { state, launcher } = setup({ modelKey: () => undefined })
    expect(await launcher.launch("/p/page.html")).toEqual({ kind: "skipped", reason: "not-ready" })
    expect(state.toasts[0]!.title).toBe("评审发起失败")
    expect(state.launching).toEqual([])
  })

  test("快照失败 → 提示,不建会话,在途标志清除", async () => {
    const { state, launcher } = setup({
      snapshot: async () => {
        throw new Error("ENOENT")
      },
    })
    expect(await launcher.launch("/p/page.html")).toEqual({ kind: "failed", stage: "snapshot" })
    expect(state.toasts[0]!.title).toBe("评审发起失败")
    expect(state.created).toHaveLength(0)
    expect(state.launching).toEqual([true, false])
  })

  test("拍快照期间切走对话 → 不建会话", async () => {
    const snap = deferred<CriticSnapshot>()
    const { state, launcher } = setup({ snapshot: () => snap.promise })
    const pending = launcher.launch("/p/page.html")
    state.current = "ses_b"
    snap.resolve(SNAP)
    expect(await pending).toEqual({ kind: "skipped", reason: "switched" })
    expect(state.created).toHaveLength(0)
  })

  test("建会话期间切走对话 → 命令照发,但不加进当前对话的集合", async () => {
    const created = deferred<string>()
    const { state, launcher } = setup({ createSession: () => created.promise })
    const pending = launcher.launch("/p/page.html")
    await flush()
    state.current = "ses_b"
    created.resolve("critic_x")
    expect(await pending).toEqual({ kind: "started", criticID: "critic_x", tracked: false })
    expect(state.tracked).toEqual([])
    expect(state.starting.has("critic_x")).toBe(false)
    expect(state.remembered).toEqual(["critic_x"])
    expect(state.commands[0]!.sessionID).toBe("critic_x")
  })

  test("命令在评审开始前失败 → 记录原因并提示", async () => {
    const { state, command, launcher } = setup()
    await launcher.launch("/p/page.html")
    command.resolve('Command not found: "DMG预审". Available commands: init, review, compact')
    await flush()
    // 卡片用报错原文;提示里去掉服务端附带的可用命令列表
    expect(state.startErrors.critic_1).toBe('Command not found: "DMG预审". Available commands: init, review, compact')
    expect(state.toasts).toEqual([
      { title: "评审未能开始", description: 'Command not found: "DMG预审".', variant: "error" },
    ])
    expect(state.starting.has("critic_1")).toBe(false)
  })

  test("评审已开始后请求才失败(连接中断) → 只记录,不提示发起失败", async () => {
    const { state, command, launcher } = setup()
    await launcher.launch("/p/page.html")
    state.started.add("critic_1")
    command.reject(new Error("socket hang up"))
    await flush()
    expect(state.startErrors.critic_1).toBe("socket hang up")
    expect(state.toasts).toEqual([])
  })
})
