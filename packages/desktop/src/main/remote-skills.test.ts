/**
 * remote-skills.ts：按列表同步远程 Skill（下载 zip、装进 skill 目录、登记 skill_config.json、列表里没有了就卸下）。
 * 全部走注入参数（configDir、user、fetchImpl），不碰 electron。
 */
import { describe, expect, mock, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateRawSync } from "node:zlib"

const electronMock = { app: { getPath: () => tmpdir(), isPackaged: false }, dialog: {} }
mock.module("electron", () => ({ ...electronMock, default: electronMock }))
mock.module("electron-log/main.js", () => ({ default: { log() {}, warn() {} } }))
mock.module("./auth-login", () => ({ currentUserFields: async () => ({ account: "E1001" }), onAuthTokenChange: () => () => {} }))
mock.module("./storage", () => ({ octoConfigDir: () => tmpdir() }))
const { syncRemoteSkills } = await import("./remote-skills")
const { unzip } = await import("./unzip")

/** 测试用 zip（deflate） */
function zip(files: Record<string, string>) {
  const locals: Buffer[] = [], centrals: Buffer[] = []
  let off = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), body = deflateRawSync(data), nm = Buffer.from(name)
    const l = Buffer.alloc(30)
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(0x0800, 6); l.writeUInt16LE(8, 8); l.writeUInt32LE(body.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(nm.length, 26)
    locals.push(l, nm, body)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42)
    centrals.push(c, nm)
    off += 30 + nm.length + body.length
  }
  const cd = Buffer.concat(centrals), e = Buffer.alloc(22)
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 8); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16)
  return Buffer.concat([...locals, cd, e])
}

const LIST = "https://ds.intra/api/list"
function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "remote-skills-")))
  writeFileSync(join(dir, "remote-skills.json"), JSON.stringify({ sources: [{ id: "design-system", listUrl: LIST, items: "systems", name: "skillName", zip: "skillZipUrl", title: "name", description: "description", agent: "octo_make", registerAs: "designSystemSkills" }] }))
  const served: Record<string, unknown> = {}
  const calls: { url: string; user: unknown }[] = []
  const fetchImpl = async (url: string, user: { account: string; name?: string } | null | undefined) => {
    calls.push({ url, user })
    const v = served[url]
    if (v === undefined) throw new Error(`404 ${url}`)
    return { json: async () => v, arrayBuffer: async () => v as Buffer } as unknown as Response
  }
  return { dir, served, calls, sync: () => syncRemoteSkills({ configDir: dir, user: { account: "E1001", name: "张三" }, fetchImpl }) }
}
const cfgOf = (dir: string) => JSON.parse(readFileSync(join(dir, "skill_config.json"), "utf8"))

describe("远程 Skill 同步", () => {
  test("unzip 解出 deflate 内容和中文名", () => {
    expect(unzip(zip({ "a/说明.md": "你好".repeat(100) }))).toEqual([{ name: "a/说明.md", data: Buffer.from("你好".repeat(100)) }])
  })

  test("中文 Skill 名（如「设计系统管理」）照常安装；带路径分隔符、点的名字跳过", async () => {
    const s = setup()
    const name = "设计系统管理"
    s.served[LIST] = { systems: [{ skillName: name, skillZipUrl: "/a.zip" }, { skillName: "../evil", skillZipUrl: "/b.zip" }, { skillName: "a.b", skillZipUrl: "/b.zip" }] }
    s.served["https://ds.intra/a.zip"] = zip({ [`${name}/SKILL.md`]: `---\nname: ${name}\n---\n` })
    s.served["https://ds.intra/b.zip"] = zip({ "SKILL.md": "x" })
    expect(await s.sync()).toEqual({ changed: true })
    expect(readFileSync(join(s.dir, "skill", name, "SKILL.md"), "utf8")).toContain(`name: ${name}`)
    expect(cfgOf(s.dir).agent.octo_make).toEqual([name])
    expect(s.calls.map((c) => c.url)).not.toContain("https://ds.intra/b.zip")
  })

  test("装进 skill 目录（去掉同名顶层目录）、登记 skill / agent / 设计系统下拉；带登录令牌", async () => {
    const s = setup()
    s.served[LIST] = { systems: [{ id: "ict", name: "ICT 规范", description: "说明", skillName: "design-system-ict", skillZipUrl: "/api/ws/ict/releases/r1/skill.zip" }, { id: "draft", name: "没发布" }] }
    s.served["https://ds.intra/api/ws/ict/releases/r1/skill.zip"] = zip({ "design-system-ict/SKILL.md": "---\nname: design-system-ict\n---\n", "design-system-ict/tokens/tokens.css": ":root{}" })
    expect(await s.sync()).toEqual({ changed: true })
    expect(readFileSync(join(s.dir, "skill/design-system-ict/SKILL.md"), "utf8")).toContain("name: design-system-ict")
    expect(existsSync(join(s.dir, "skill/design-system-ict/tokens/tokens.css"))).toBe(true)
    const cfg = cfgOf(s.dir)
    expect(cfg.skill["design-system-ict"]).toEqual({ import: true, type: "octo_make", name: "ICT 规范", description: "说明" })
    expect(cfg.agent.octo_make).toEqual(["design-system-ict"])
    expect(cfg.designSystemSkills.skillList).toEqual([{ label: "design-system-ict" }])
    expect(s.calls.every((c) => (c.user as { account: string }).account === "E1001")).toBe(true)
    // 再同步一次：地址没变就不重新下载
    s.calls.length = 0
    expect(await s.sync()).toEqual({ changed: false })
    expect(s.calls.map((c) => c.url)).toEqual([LIST])
  })

  test("新版本（地址变了）重新下载覆盖；列表里没有了就卸下并从登记里去掉；列表拉不到时什么也不动", async () => {
    const s = setup()
    s.served[LIST] = { systems: [{ name: "ICT", skillName: "design-system-ict", skillZipUrl: "/z/r1.zip" }] }
    s.served["https://ds.intra/z/r1.zip"] = zip({ "SKILL.md": "v1" })
    await s.sync()
    s.served[LIST] = { systems: [{ name: "ICT", skillName: "design-system-ict", skillZipUrl: "/z/r2.zip" }] }
    s.served["https://ds.intra/z/r2.zip"] = zip({ "SKILL.md": "v2" })
    await s.sync()
    expect(readFileSync(join(s.dir, "skill/design-system-ict/SKILL.md"), "utf8")).toBe("v2")
    const cfg0 = cfgOf(s.dir)
    cfg0.designSystemSkills.selectedSkillName = "design-system-ict"
    writeFileSync(join(s.dir, "skill_config.json"), JSON.stringify(cfg0))
    delete s.served[LIST]
    expect(await s.sync()).toEqual({ changed: false })
    expect(existsSync(join(s.dir, "skill/design-system-ict"))).toBe(true)
    s.served[LIST] = { systems: [] }
    expect(await s.sync()).toEqual({ changed: true })
    expect(existsSync(join(s.dir, "skill/design-system-ict"))).toBe(false)
    const cfg = cfgOf(s.dir)
    expect(cfg.skill["design-system-ict"]).toBeUndefined()
    expect(cfg.agent.octo_make).toEqual([])
    expect(cfg.designSystemSkills).toEqual({ skillList: [] })
  })

  test("zip 里有不安全路径或没有 SKILL.md：不装；已装的旧版保留", async () => {
    const s = setup()
    s.served[LIST] = { systems: [{ skillName: "design-system-a", skillZipUrl: "/a.zip" }, { skillName: "design-system-b", skillZipUrl: "/b.zip" }] }
    s.served["https://ds.intra/a.zip"] = zip({ "../evil.txt": "x", "SKILL.md": "a" })
    s.served["https://ds.intra/b.zip"] = zip({ "README.md": "b" })
    await s.sync()
    expect(existsSync(join(s.dir, "skill/design-system-a"))).toBe(false)
    expect(existsSync(join(s.dir, "skill/design-system-b"))).toBe(false)
    expect(existsSync(join(s.dir, "evil.txt"))).toBe(false)
  })

  test("开启了登录但还没登录：不同步", async () => {
    const s = setup()
    s.served[LIST] = { systems: [] }
    expect(await syncRemoteSkills({ configDir: s.dir, user: null })).toEqual({ changed: false })
  })
})

describe("用户字段", () => {
  test("列表和 zip 地址拼上 account、name（统一登录门户方案，不再带令牌）；匿名原样", async () => {
    const { withUserFields } = await import("./remote-skills")
    expect(withUserFields("https://ds.intra/api/list", { account: "E1001", name: "张三" })).toBe(`https://ds.intra/api/list?account=E1001&name=${encodeURIComponent("张三")}`)
    expect(withUserFields("https://ds.intra/api/ws/a/releases/r1/skill.zip?v=1", { account: "E1001" })).toBe("https://ds.intra/api/ws/a/releases/r1/skill.zip?v=1&account=E1001")
    expect(withUserFields("https://ds.intra/api/list", undefined)).toBe("https://ds.intra/api/list")
  })
})
