import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { AppRuntime } from "../../src/effect/app-runtime"
import { WithInstance } from "../../src/project/with-instance"
import { Permission } from "../../src/permission"
import type { PermissionID } from "../../src/permission/schema"
import { Approvals } from "../../src/runtime/approval"
import { RuntimeSessionMap } from "../../src/runtime/session-map"

/**
 * M10-C-5：审批/提问的别名表与判定收敛。
 *
 * 现状缺陷（两侧各判一次，且会给出不同结论）：
 *   - 宿主侧（`approval.ts` / `tool-bridge.ts`）：对别名对的**每一个名字**各跑一次
 *     `evaluate(key, "*", ruleset)`，任一名字 deny 即拒绝（deny 跨别名优先）。
 *   - 插件侧（`packages/octo-agent-tools`）：把匹配两个名字的规则合并成**一次**
 *     last-wins 判定，只看最后一条。
 *   规则 `[{webfetch: deny}, {web_fetch: allow}]` 下：宿主拒绝，插件放行（模型看得见
 *   一个必然被拒的工具）。
 *
 * 收敛后：别名表只在 `src/runtime/permission-alias.ts` 定义一次；判定只在宿主侧，
 * 插件经 loopback 向宿主取掩码，只做转发（外加与别名无关的 MCP 绑定判定）。
 */

const TOKEN = "m10-c5-token"
const headers = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }

/** 规则顺序刻意让「后一条是 allow、前一条在别名另一侧是 deny」。 */
const DIVERGENT_PERMISSION = {
  webfetch: "deny",
  web_fetch: "allow",
  todowrite: "deny",
  todo_write: "allow",
  subagent: "deny",
}

const NAMES = ["web_fetch", "todo_write", "subagent", "websearch"]

let root: string
let workspace: string
let bridge: { url: string; close: () => Promise<void> }
const ORIGINAL_ENV = { ...process.env }

const mask = async (body: Record<string, unknown>) => {
  const response = await fetch(bridge.url + "/runtime/tool/permission-mask", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
  return { status: response.status, body: (await response.json()) as { deny?: string[]; skipped?: string; error?: { message: string } } }
}

async function listPending() {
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

async function answer(requestID: PermissionID, reply: "once" | "reject") {
  return WithInstance.provide({
    directory: workspace,
    fn: () =>
      AppRuntime.runPromise(
        Effect.gen(function* () {
          const permission = yield* Permission.Service
          yield* permission.reply({ requestID, reply })
        }),
      ),
  })
}

async function waitForPending(count: number) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const items = await listPending()
    if (items.length >= count) return items
    await Bun.sleep(20)
  }
  return listPending()
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "octo-m10-c5-"))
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
  await mkdir(workspace, { recursive: true })
  await writeFile(
    path.join(workspace, "opencode.json"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      default_agent: "open",
      agent: {
        open: { mode: "primary", permission: { websearch: "allow", extract_document: "allow", webfetch: "ask" } },
        // 别名两侧给出相反结论的规则集（见 DIVERGENT_PERMISSION）。
        alias: { mode: "subagent", permission: DIVERGENT_PERMISSION },
      },
    }),
  )

  const { startToolBridge } = await import("../../src/runtime/tool-bridge")
  bridge = await startToolBridge({ directory: workspace, token: TOKEN, provider: "opencode", model: "test-model" })
}, 120_000)

afterAll(async () => {
  await bridge?.close()
  for (const key of Object.keys(process.env)) if (!(key in ORIGINAL_ENV)) delete process.env[key]
  Object.assign(process.env, ORIGINAL_ENV)
})

describe("M10-C-5：单一映射表", () => {
  const pairs: Array<[string, string]> = [
    ["web_fetch", "webfetch"],
    ["subagent", "task"],
    ["ask_user_question", "question"],
    ["todo_write", "todowrite"],
  ]
  const files = ["src/runtime/approval.ts", "src/runtime/tool-bridge.ts", "../octo-agent-tools/index.js"]

  test("别名对只在 permission-alias.ts 定义一次（三处重复已收敛）", async () => {
    for (const file of files) {
      const text = await readFile(path.join(import.meta.dir, "..", "..", file), "utf8")
      for (const [, product] of pairs) {
        // 只查引号字面量：注释里的说明文字不算定义。
        expect({ file, product, inline: text.includes(`"${product}"`) || text.includes(`'${product}'`) }).toEqual({
          file,
          product,
          inline: false,
        })
      }
    }
    const source = await readFile(path.join(import.meta.dir, "..", "..", "src/runtime/permission-alias.ts"), "utf8")
    for (const [dsh, product] of pairs) expect(source).toContain(`["${dsh}", "${product}"]`)
  })
})

describe("M10-C-5：宿主侧是唯一判定方", () => {
  test("别名两侧结论相反时，宿主掩码按 deny 优先隐藏该工具", async () => {
    const { status, body } = await mask({ agent: "alias", names: NAMES })
    expect(status).toBe(200)
    // web_fetch / todo_write：别名另一侧是 deny ⇒ 必须隐藏（插件侧旧判定会放行）。
    expect(body.deny).toContain("web_fetch")
    expect(body.deny).toContain("todo_write")
    expect(body.deny).toContain("subagent")
    // 没有别名冲突的工具不受影响。
    expect(body.deny).not.toContain("websearch")
  }, 60_000)

  test("未配置的 agent 不得返回空掩码（fail closed）", async () => {
    const { status, body } = await mask({ agent: "ghost", names: NAMES })
    expect(status).toBe(404)
    expect(body.error?.message ?? "").toContain("is not configured")
  }, 60_000)

  test("宿主审批在同样的规则下拒绝，且不弹框", async () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh-c5-alias",
      octoSessionID: "ses_c5_alias",
      directory: workspace,
      agent: "alias",
      migrated: false,
    })
    await expect(Approvals.request({ sessionId: "dsh-c5-alias", toolName: "web_fetch" })).resolves.toBe("rejected")
    await expect(Approvals.request({ sessionId: "dsh-c5-alias", toolName: "todo_write" })).resolves.toBe("rejected")
    expect(await listPending()).toHaveLength(0)
    RuntimeSessionMap.remove("dsh-c5-alias")
  }, 60_000)

  test("没有别名冲突的工具仍然照常询问/放行（不得过度收敛）", async () => {
    RuntimeSessionMap.upsert({
      dshSessionID: "dsh-c5-open",
      octoSessionID: "ses_c5_open",
      directory: workspace,
      agent: "open",
      migrated: false,
    })
    const decision = Approvals.request({ sessionId: "dsh-c5-open", toolName: "web_fetch" })
    const pending = await waitForPending(1)
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ permission: "webfetch", patterns: ["webfetch"] })
    await answer(pending[0]!.id, "once")
    await expect(decision).resolves.toBe("allowed-once")
    RuntimeSessionMap.remove("dsh-c5-open")
  }, 60_000)
})

describe("M10-C-5：插件侧只转发宿主结论", () => {
  test("插件掩码 = 宿主规则掩码 ∪ MCP 绑定掩码，插件不再自行判定规则", async () => {
    const plugin = (await import("../../../octo-agent-tools/index.js")) as {
      computeDeny: (names: string[], ruleDeny: string[], mcpScope?: { servers: Set<string>; known: string[] }) => { deny: string[]; skipped?: string }
    }
    const host = await mask({ agent: "alias", names: NAMES })
    expect(host.status).toBe(200)
    const forwarded = plugin.computeDeny(NAMES, host.body.deny ?? [], undefined)
    expect(forwarded.deny).toContain("web_fetch")
    expect(forwarded.deny).toContain("todo_write")
    // 宿主没拒绝的，插件不得自己加码，也不得漏掉。
    expect(forwarded.deny.filter((name) => !(host.body.deny ?? []).includes(name))).toEqual([])

    // MCP 绑定判定仍然在插件侧（与别名无关），且与规则掩码取并集。
    const withMcp = plugin.computeDeny([...NAMES, "mcp__srv-a__echo"], host.body.deny ?? [], {
      servers: new Set(["srv-b"]),
      known: ["srv-a", "srv-b"],
    })
    expect(withMcp.deny).toContain("mcp__srv-a__echo")
    expect(withMcp.deny).toContain("web_fetch")
  }, 60_000)
})
