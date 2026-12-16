import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { BusEvent } from "@/bus/bus-event"
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * B14 复现测试（docs/goal/OctoAgent_DSH_生产交付长程任务书_20261216.md §2）。
 *
 * M0 阶段只复现、不修代码：每个 `test.failing` 断言的是「修复后应有的正确行为」，
 * 因此在当前代码上必然失败；缺陷修复后把 `test.failing` 改成 `test` 即可。
 * 已经满足的验证点写成正常通过的 `test`，作为回归护栏。
 *
 * 运行：
 *   cd packages/opencode
 *   OCTO_TOOL_BRIDGE_TEST=1 bunx --bun bun@1.3.13 test test/runtime/repro-permission.test.ts --timeout 60000
 */
const describeB14 = process.env.OCTO_TOOL_BRIDGE_TEST === "1" ? describe : describe.skip

type Ask = { id: string; sessionID: string; permission: string; patterns: string[]; metadata: Record<string, unknown> }
type Rule = { permission: string; pattern: string; action: "allow" | "deny" | "ask" }

describeB14("B14 permission repro (tool bridge + DSH approvals)", () => {
  let bridge: { url: string; close: () => Promise<void> }
  let bridgeMcp: { url: string; close: () => Promise<void> }
  let root: string
  let workspace: string
  let insideFile: string
  let outsideFile: string
  let symlinkFile: string
  const token = "repro-permission-token"
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" }
  const SECRET = "SECRET-OUTSIDE-WORKSPACE-BOUNDARY"
  const INSIDE = "INSIDE-WORKSPACE-CONTENT"

  const execute = (body: Record<string, unknown>, target = bridge) =>
    fetch(target.url + "/runtime/tool/execute", { method: "POST", headers, body: JSON.stringify(body) })

  /** 按名字取模块，避免 Promise.all 结果按下标解构错位。 */
  async function load() {
    const [sessionMap, approval, session, permission, appRuntime, withInstance, bus] = await Promise.all([
      import("../../src/runtime/session-map"),
      import("../../src/runtime/approval"),
      import("../../src/session/session"),
      import("../../src/permission"),
      import("../../src/effect/app-runtime"),
      import("../../src/project/with-instance"),
      import("@/bus"),
    ])
    return {
      RuntimeSessionMap: sessionMap.RuntimeSessionMap,
      Approvals: approval.Approvals,
      Session: session.Session,
      Permission: permission.Permission,
      AppRuntime: appRuntime.AppRuntime,
      WithInstance: withInstance.WithInstance,
      Bus: bus.Bus,
    }
  }

  async function subscribeAsks(asked: Ask[]) {
    const { Bus, AppRuntime, WithInstance } = await load()
    return WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const bus = yield* Bus.Service
            return yield* bus.subscribeCallback(BusEvent.define("permission.asked", Schema.Any) as never, (event) => {
              asked.push((event as { properties: Ask }).properties)
            })
          }),
        ),
    })
  }

  async function reply(requestID: string, decision: "once" | "reject") {
    const { Permission, AppRuntime, WithInstance } = await load()
    await WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const permission = yield* Permission.Service
            yield* permission.reply({ requestID: requestID as never, reply: decision })
          }),
        ),
    })
  }

  async function listPending() {
    const { Permission, AppRuntime, WithInstance } = await load()
    return WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const permission = yield* Permission.Service
            return yield* permission.list()
          }),
        ),
    })
  }

  async function createOctoSession(permission?: Rule[]) {
    const { Session, AppRuntime, WithInstance } = await load()
    return WithInstance.provide({
      directory: workspace,
      fn: () =>
        AppRuntime.runPromise(
          Effect.gen(function* () {
            const sessions = yield* Session.Service
            const info = yield* sessions.create(permission === undefined ? {} : { permission })
            return info.id
          }),
        ),
    })
  }

  /**
   * 发一次桥接调用；若实现要求显式授权（发布了 permission.asked），一律拒绝，
   * 然后返回最终响应。用于「不得泄漏内容」类断言：授权被拒后内容必须拿不到。
   */
  async function executeAndRejectAsks(body: Record<string, unknown>) {
    const asked: Ask[] = []
    const unsubscribe = await subscribeAsks(asked)
    const pending = execute(body)
    for (let i = 0; i < 100 && asked.length === 0; i++) await Bun.sleep(20)
    for (const item of asked) await reply(item.id, "reject")
    const response = await pending
    unsubscribe()
    return { status: response.status, text: await response.text(), asked }
  }

  /** 发一次 DSH 审批；若实现弹了框，一律拒绝，返回最终 outcome 与「是否弹过框」。 */
  async function requestAndRejectAsks(params: { sessionId: string; toolName: string }) {
    const { Approvals } = await load()
    const decision = Approvals.request(params)
    let prompted = false
    for (let i = 0; i < 100; i++) {
      if ((await listPending()).length > 0) {
        prompted = true
        break
      }
      await Bun.sleep(20)
    }
    for (const item of await listPending()) await reply(String(item.id), "reject")
    return { outcome: await decision, prompted }
  }

  beforeAll(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), "octo-repro-permission-")))
    const isolated = path.join(root, "isolated")
    for (const dir of ["data", "config", "state", "cache", "home"]) {
      await mkdir(path.join(isolated, dir), { recursive: true })
    }
    process.env.XDG_DATA_HOME = path.join(isolated, "data")
    process.env.XDG_CONFIG_HOME = path.join(isolated, "config")
    process.env.XDG_STATE_HOME = path.join(isolated, "state")
    process.env.XDG_CACHE_HOME = path.join(isolated, "cache")
    process.env.OPENCODE_TEST_HOME = path.join(isolated, "home")
    process.env.OPENCODE_DB = path.join(isolated, "data", "opencode.db")

    workspace = path.join(root, "ws")
    const outside = path.join(root, "outside")
    await mkdir(workspace, { recursive: true })
    await mkdir(outside, { recursive: true })
    insideFile = path.join(workspace, "inside.md")
    outsideFile = path.join(outside, "secret.md")
    symlinkFile = path.join(workspace, "link.md")
    await writeFile(insideFile, INSIDE)
    await writeFile(outsideFile, SECRET)
    // 工作区内的符号链接，指向工作区外的文件（realpath 之后越界）。
    await symlink(outsideFile, symlinkFile)

    await writeFile(
      path.join(workspace, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        default_agent: "open",
        agent: {
          // 允许桥接工具；external_directory 走默认的 "ask"。
          open: { mode: "primary", permission: { websearch: "allow", extract_document: "allow", load_components_docs: "allow" } },
          // 同样允许 extract_document，但把 external_directory 整体 deny。
          strict: { mode: "subagent", permission: { extract_document: "allow", external_directory: { "*": "deny" } } },
          // 产品权限键 webfetch 被 deny；DSH 侧的别名是 web_fetch。
          alias: { mode: "subagent", permission: { webfetch: "deny" } },
        },
      }),
    )

    const { startToolBridge } = await import("../../src/runtime/tool-bridge")
    bridge = await startToolBridge({ directory: workspace, token, provider: "opencode", model: "test-model" })
    // 第二个桥：显式把 MCP 风格工具名加进 allow，证明 allow 扩展也不会放出 MCP 工具。
    bridgeMcp = await startToolBridge({
      directory: workspace,
      token,
      provider: "opencode",
      model: "test-model",
      allow: ["uxr-tool_search", "mcp__server__tool"],
    })
  }, 120_000)

  afterAll(async () => {
    await bridge?.close()
    await bridgeMcp?.close()
  })

  // ── 验证点 1：session ruleset 双闸门 ────────────────────────────────────────

  // B14 复现：缺陷修复后把 test.failing 改为 test
  test("session ruleset 必须约束桥接工具的执行（agent allow + session deny ⇒ 拒绝）", async () => {
    const { RuntimeSessionMap } = await load()
    const octoSessionID = await createOctoSession([{ permission: "extract_document", pattern: "*", action: "deny" }])
    const dshSessionID = "ses_repro_session_ruleset"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "open", migrated: false })

    const result = await executeAndRejectAsks({ name: "extract_document", args: { path: insideFile }, sessionId: dshSessionID })
    RuntimeSessionMap.remove(dshSessionID)

    // 正确行为：会话级 deny 生效（与 in-tree 的 Permission.merge(agent, session) 一致），
    // 工具对该会话既不可见也不可执行，内容不得返回。
    expect(result.status).toBe(500)
    expect(result.text).not.toContain(INSIDE)
  }, 60_000)

  // B14 复现：缺陷修复后把 test.failing 改为 test
  test("session ruleset 必须约束 DSH 审批（agent allow + session deny ⇒ 不弹框直接拒绝）", async () => {
    const { RuntimeSessionMap } = await load()
    const octoSessionID = await createOctoSession([{ permission: "bash", pattern: "*", action: "deny" }])
    const dshSessionID = "dsh_repro_session_ruleset"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "open", migrated: false })

    const result = await requestAndRejectAsks({ sessionId: dshSessionID, toolName: "bash" })
    RuntimeSessionMap.remove(dshSessionID)

    expect(result.outcome).toBe("rejected")
    expect(result.prompted).toBe(false)
  }, 60_000)

  // ── 验证点 2：路径边界（realpath）─────────────────────────────────────────

  // B14 复现：缺陷修复后把 test.failing 改为 test
  test("路径边界：绝对越界 / .. 穿越 / 符号链接 三种越界读取都不得返回内容", async () => {
    const { RuntimeSessionMap } = await load()
    const octoSessionID = await createOctoSession()
    const dshSessionID = "ses_repro_path_boundary"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "open", migrated: false })

    const variants = {
      absolute: outsideFile,
      traversal: path.join(workspace, "..", "outside", "secret.md"),
      symlink: symlinkFile,
    }
    const leaked: string[] = []
    for (const [label, target] of Object.entries(variants)) {
      const result = await executeAndRejectAsks({ name: "extract_document", args: { path: target }, sessionId: dshSessionID })
      if (result.status === 200 || result.text.includes(SECRET)) leaked.push(`${label}:${result.status}`)
    }
    RuntimeSessionMap.remove(dshSessionID)

    // 正确行为：越界路径要么被直接拒绝，要么弹显式授权（此处一律拒绝），绝不能返回正文。
    expect(leaked).toEqual([])
  }, 60_000)

  // ── 验证点 3：未知 agent 必须 fail-closed ─────────────────────────────────

  test("未知 agent 的会话在 tool bridge 上拿不到任何工具（已满足）", async () => {
    const { RuntimeSessionMap } = await load()
    const octoSessionID = await createOctoSession()
    const dshSessionID = "ses_repro_unknown_agent_bridge"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "ghost-agent", migrated: false })

    const response = await execute({ name: "extract_document", args: { path: insideFile }, sessionId: dshSessionID })
    const text = await response.text()
    RuntimeSessionMap.remove(dshSessionID)

    expect(response.status).toBe(500)
    expect(text).not.toContain(INSIDE)
  }, 60_000)

  // B14 复现：缺陷修复后把 test.failing 改为 test
  test("未知 agent 的 DSH 审批必须 fail-closed（不得弹框、更不得放行）", async () => {
    const { RuntimeSessionMap } = await load()
    const octoSessionID = await createOctoSession()
    const dshSessionID = "dsh_repro_unknown_agent"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "ghost-agent", migrated: false })

    const result = await requestAndRejectAsks({ sessionId: dshSessionID, toolName: "bash" })
    RuntimeSessionMap.remove(dshSessionID)

    // 正确行为：agent 不存在是配置错误，规则集为空 ⇒ 必须直接拒绝，而不是把空规则集
    // 当成「什么都没配」去问用户（未知 agent 下的审批没有任何策略依据）。
    expect(result.outcome).toBe("rejected")
    expect(result.prompted).toBe(false)
  }, 60_000)

  // ── 验证点 4：MCP 工具权限 ────────────────────────────────────────────────

  test("MCP 工具不会经 tool bridge 暴露或执行，即使显式加进 allow（已满足）", async () => {
    const { RuntimeSessionMap } = await load()
    const octoSessionID = await createOctoSession()
    const dshSessionID = "ses_repro_mcp"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "open", migrated: false })

    const listed = (await (await fetch(bridgeMcp.url + "/runtime/tool/list", { headers })).json()) as {
      tools: Array<{ name: string }>
    }
    const names = listed.tools.map((tool) => tool.name)
    const refusals: string[] = []
    for (const name of ["uxr-tool_search", "mcp__server__tool"]) {
      const response = await execute({ name, args: {}, sessionId: dshSessionID }, bridgeMcp)
      if (response.status !== 500) refusals.push(`${name}:${response.status}`)
    }
    RuntimeSessionMap.remove(dshSessionID)

    // MCP 工具来自 prompt.ts 的 mcp.toolsForAgent(agent.mcp)，不在 ToolRegistry 里，
    // 因此 bridge 天然拿不到它们 —— 不存在绕过 agent/session 规则的 MCP 执行面。
    expect(names).not.toContain("uxr-tool_search")
    expect(names).not.toContain("mcp__server__tool")
    expect(refusals).toEqual([])
  }, 60_000)

  // ── 验证点 5：alias deny 优先级 ───────────────────────────────────────────

  // B14 复现：缺陷修复后把 test.failing 改为 test
  test("alias deny 优先：agent 拒绝 webfetch 时，DSH 的 web_fetch 审批必须被拒绝", async () => {
    const { RuntimeSessionMap } = await load()
    const octoSessionID = await createOctoSession()
    const dshSessionID = "dsh_repro_alias_deny"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "alias", migrated: false })

    const result = await requestAndRejectAsks({ sessionId: dshSessionID, toolName: "web_fetch" })
    RuntimeSessionMap.remove(dshSessionID)

    // 正确行为：DSH 工具名 web_fetch 与产品权限键 webfetch 互为别名，
    // 任一侧命中 deny 都必须拒绝（别名表见 packages/octo-agent-tools/index.js）。
    expect(result.outcome).toBe("rejected")
    expect(result.prompted).toBe(false)
  }, 60_000)

  // B14 复现：缺陷修复后把 test.failing 改为 test
  test("alias deny 优先：无人值守策略里产品键 webfetch 被 deny 时，DSH 的 web_fetch 不得放行", async () => {
    const { RuntimeSessionMap, Approvals } = await load()
    const octoSessionID = await createOctoSession()
    const dshSessionID = "dsh_repro_alias_policy"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "alias", migrated: false })
    // 别名一侧（产品键 webfetch）deny，另一侧（DSH 名 web_fetch）allow：deny 必须优先。
    Approvals.registerPolicy(dshSessionID, [
      { permission: "webfetch", pattern: "*", action: "deny" },
      { permission: "web_fetch", pattern: "*", action: "allow" },
    ])

    const outcome = await Approvals.request({ sessionId: dshSessionID, toolName: "web_fetch" })
    Approvals.clearPolicy(dshSessionID)
    RuntimeSessionMap.remove(dshSessionID)

    expect(outcome).toBe("rejected")
  }, 60_000)

  // ── 验证点 6：extract_document 的授权缺口 ─────────────────────────────────

  // B14 复现：缺陷修复后把 test.failing 改为 test
  test("extract_document 必须走权限系统：external_directory 被 deny 时越界读取必须被拒绝", async () => {
    const { RuntimeSessionMap } = await load()
    const octoSessionID = await createOctoSession()
    const dshSessionID = "ses_repro_extract_authorization"
    RuntimeSessionMap.upsert({ dshSessionID, octoSessionID, directory: workspace, agent: "strict", migrated: false })

    const result = await executeAndRejectAsks({ name: "extract_document", args: { path: outsideFile }, sessionId: dshSessionID })
    RuntimeSessionMap.remove(dshSessionID)

    // 正确行为：内建 extract_document 不自行 ctx.ask ⇒ 路径/附件授权缺口。
    // 它必须像 read/write 那样经 assertExternalDirectory → ctx.ask 接受规则集管辖，
    // 规则集 deny 时不得读盘、不得弹框、不得返回正文。
    expect(result.asked).toEqual([])
    expect(result.status).toBe(500)
    expect(result.text).not.toContain(SECRET)
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Test isolation: these suites repoint the process environment (XDG dirs,
// OPENCODE_DB, runtime flags). Bun runs every file in one process, so the
// original environment is restored afterwards — otherwise later files in a
// full-suite run inherit a temp data directory and fail.
// ---------------------------------------------------------------------------
const ORIGINAL_ENV = { ...process.env }
afterAll(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key]
  }
  Object.assign(process.env, ORIGINAL_ENV)
})
