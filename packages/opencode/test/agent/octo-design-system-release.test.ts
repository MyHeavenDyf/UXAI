// 会话绑定设计系统版本：旧会话保持绑定版本，新会话用最新版本，用户说“升级设计系统”后改绑。
// 运行（在 packages/opencode 下）：bun test test/agent/octo-design-system-release.test.ts
import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { OctoDesignSystemPlugin } from "../../src/agent/octo-design-system"

const NAME = "gts-design-system"
const skill = path.join(Global.Path.octoConfig, "skill")
const base = path.join(skill, ".ds-releases", NAME)

const reg = (release: string) => ({ id: "gts", name: "GTS 设计系统", summary: `摘要 ${release}`, knowledge: { entry: "SKILL.md" } })
const setPointer = (current: string) =>
  fs.writeFile(path.join(base, "pointer.json"), JSON.stringify({ current, notes: { r3: "主色改为黑色" } }))

const sessions: Record<string, Array<{ info: { role: string; agent: string }; parts: Array<{ type: string; text: string; metadata?: Record<string, unknown> }> }>> = {}
const say = (id: string, text: string) =>
  (sessions[id] ??= []).push({ info: { role: "user", agent: "octo_make" }, parts: [{ type: "text", text, metadata: { designSystem: NAME } }] })
const client = { session: { messages: async ({ path: p }: { path: { id: string } }) => ({ data: sessions[p.id] ?? [] }) } }

async function systemFor(id: string) {
  const hooks = await OctoDesignSystemPlugin({ client } as unknown as Parameters<typeof OctoDesignSystemPlugin>[0])
  const output = { system: [] as string[] }
  await hooks["experimental.chat.system.transform"]!({ sessionID: id } as never, output as never)
  return output.system.join("\n")
}

describe("design system release binding", () => {
  test("old session keeps its release, new session gets the latest, upgrade rebinds", async () => {
    expect(skill.includes("opencode-test-data-")).toBe(true) // test/preload.ts redirects XDG to a temp dir; never touch a real Octo config
    await fs.rm(path.join(skill, ".ds-releases"), { recursive: true, force: true })
    for (const r of ["r2", "r3"]) {
      await fs.mkdir(path.join(base, r), { recursive: true })
      await fs.writeFile(path.join(base, r, "OCTO_DESIGN_SYSTEM.json"), JSON.stringify(reg(r)))
    }
    await setPointer("r2")

    say("A", "做一个告警列表页")
    const a1 = await systemFor("A")
    expect(a1).toContain(path.join(base, "r2"))
    expect(a1).toContain("（版本 r2）")
    expect(a1).not.toContain("<design-system-update>")

    await setPointer("r3") // 管理员发布 r3

    say("A", "加一列负责人")
    const a2 = await systemFor("A")
    expect(a2).toContain(path.join(base, "r2"))
    expect(a2).not.toContain(path.join(base, "r3"))
    expect(a2).toContain("<design-system-update>")
    expect(a2).toContain("主色改为黑色")

    say("B", "做一个告警列表页")
    const b1 = await systemFor("B")
    expect(b1).toContain(path.join(base, "r3"))
    expect(b1).not.toContain("<design-system-update>")

    say("A", "升级设计系统")
    const a3 = await systemFor("A")
    expect(a3).toContain(path.join(base, "r3"))
    expect(a3).not.toContain("<design-system-update>")

    say("A", "再加一个导出按钮")
    expect(await systemFor("A")).toContain(path.join(base, "r3"))

    const bindings = JSON.parse(await fs.readFile(path.join(skill, ".ds-releases", "bindings.json"), "utf8"))
    expect(bindings).toEqual({ A: { [NAME]: "r3" }, B: { [NAME]: "r3" } })
  })

  test("concurrent calls in one turn do not fail and keep every binding", async () => {
    await setPointer("r2")
    const ids = Array.from({ length: 12 }, (_, i) => `P${i}`)
    ids.forEach((id) => say(id, "做一个页面"))
    // 同一会话并发多次 + 多个会话并发，模拟正文和标题同时触发
    const outs = await Promise.all(ids.flatMap((id) => [systemFor(id), systemFor(id), systemFor(id)]))
    outs.forEach((o) => expect(o).toContain(path.join(base, "r2")))
    const bindings = JSON.parse(await fs.readFile(path.join(skill, ".ds-releases", "bindings.json"), "utf8"))
    ids.forEach((id) => expect(bindings[id]).toEqual({ [NAME]: "r2" }))
    const leftovers = (await fs.readdir(path.join(skill, ".ds-releases"))).filter((f) => f.endsWith(".tmp"))
    expect(leftovers).toEqual([])
  })

  test("design systems without release dirs keep the old behaviour", async () => {
    await fs.mkdir(path.join(skill, "legacy-ds"), { recursive: true })
    await fs.writeFile(path.join(skill, "legacy-ds", "OCTO_DESIGN_SYSTEM.json"), JSON.stringify(reg("legacy")))
    sessions.C = [{ info: { role: "user", agent: "octo_make" }, parts: [{ type: "text", text: "做页面", metadata: { designSystem: "legacy-ds" } }] }]
    const c = await systemFor("C")
    expect(c).toContain(path.join(skill, "legacy-ds"))
    expect(c).not.toContain("版本")
  })
})
