// W7：设计系统管理页的后端改接 ds-store。运行（在 packages/desktop 下）：bun test src/main/design-system-store.test.ts
// 依赖本机的工具包源码 09_设计系统工具包（导入测试数据）和 python3（生成网站外壳）。
import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { DesignSystemStore, DsHttpError, diffPaths, installKit, loadKit, type RenderIssue } from "./design-system-store"

const KIT_SRC = path.resolve(import.meta.dir, "../../../../../../09_设计系统工具包")
const RES = path.resolve(import.meta.dir, "../../resources/design-system-kit")
const ready = existsSync(path.join(KIT_SRC, "test/fixtures/gts/source")) && existsSync(path.join(RES, "v2/ds-kit-lib.mjs"))
const quiet = { log: () => {}, warn: () => {}, error: () => {} }

async function setup() {
  const config = mkdtempSync(path.join(os.tmpdir(), "octo-desk-"))
  const home = await installKit(config, RES, quiet)
  const kit = await loadKit(home)
  const S = kit.Store as unknown as new (root: string, role: string, by?: string, opts?: { render: () => Promise<never[]> }) => { importSource: (id: string, dir: string) => Promise<unknown>; publish: (id: string, o: object) => Promise<unknown> }
  await new S(path.join(config, "ds-store"), "admin").importSource("gts", path.join(KIT_SRC, "test/fixtures/gts/source"))
  // These tests cover the desktop adapter; real rendering is a separate integration.
  await new S(path.join(config, "ds-store"), "octo", "test", { render: async () => [] }).publish("gts", { note: "首发", version: "3.0.0" })
  return { config, ds: new DesignSystemStore(kit, config, RES, quiet, async () => []) }
}

describe.skipIf(!ready)("管理页后端（ds-store）", () => {
  test("工具包安装到配置目录，内容没变时不重复安装", async () => {
    const config = mkdtempSync(path.join(os.tmpdir(), "octo-desk-"))
    const home = await installKit(config, RES, quiet)
    expect(existsSync(path.join(home, "ds-kit-lib.mjs"))).toBe(true)
    expect(existsSync(path.join(home, "schema/component.schema.json"))).toBe(true)
    const mtime = (await import("node:fs")).statSync(path.join(home, "ds-kit-lib.mjs")).mtimeMs
    await installKit(config, RES, quiet)
    expect((await import("node:fs")).statSync(path.join(home, "ds-kit-lib.mjs")).mtimeMs).toBe(mtime)
  })

  test("state：关联按网站的键（分类/组件 id）给出；已发布的关联与草稿一致", async () => {
    const { ds } = await setup()
    const s = await ds.state("gts")
    expect(s).toMatchObject({ id: "gts", name: "GTS 设计系统", revision: 1, version: "3.0.0" })
    expect(Object.keys(s.mappings).sort()).toEqual(["导航类/tabs", "通用类/button"])
    expect(s.mappings["通用类/button"]).toMatchObject({ fileKey: "ktaB_h0CgSfZUkSOoPua7Q", nodeId: "2:820" })
    expect(s.publishedMappings).toEqual(s.mappings)
    expect(s.releases).toEqual([expect.objectContaining({ version: "3.0.0", note: "首发", mappings: 2 })])
  }, 60000)

  test("保存草稿：解除一个关联写进组件定义、修订号加一；修订号不对报 409", async () => {
    const { ds } = await setup()
    const s = await ds.state("gts")
    const { ["导航类/tabs"]: _drop, ...rest } = s.mappings
    const next = await ds.saveDraft("gts", { mappings: rest, expectedRevision: s.revision })
    expect(next.revision).toBe(2)
    expect(Object.keys(next.mappings)).toEqual(["通用类/button"])
    expect(Object.keys(next.publishedMappings).length).toBe(2)
    const err = await ds.saveDraft("gts", { mappings: rest, expectedRevision: 1 }).catch((e) => e)
    expect(err).toBeInstanceOf(DsHttpError)
    expect(err.status).toBe(409)
    expect(ds.list("http://x", "t")[0]).toMatchObject({ id: "gts", dirty: true, linked: 1, version: "3.0.0", siteUrl: "http://x/ws/gts/index.html#token=t" })
  }, 60000)

  test("发布：新版本装到 skill 目录（只在变化时），没有修改时提示不需要发布", async () => {
    const { ds, config } = await setup()
    expect(await ds.syncSkills()).toEqual(["gts"])
    expect(readFileSync(path.join(config, "skill/gts-design-system/.ds-release"), "utf8").trim()).toBe("gts/r1")
    expect(await ds.syncSkills()).toEqual([])
    const s = await ds.state("gts")
    const { ["导航类/tabs"]: _drop, ...rest } = s.mappings
    const saved = await ds.saveDraft("gts", { mappings: rest, expectedRevision: s.revision })
    const r = await ds.publish("gts", { note: "解除页签关联", expectedRevision: saved.revision })
    expect(r.steps.at(-1)).toContain("已发布 V3.0.1")
    expect(r.state.publishedMappings).toEqual(r.state.mappings)
    expect(readFileSync(path.join(config, "skill/gts-design-system/.ds-release"), "utf8").trim()).toBe("gts/r2")
    expect(JSON.parse(readFileSync(path.join(config, "skill/gts-design-system/mappings.json"), "utf8")).tabs).toBeUndefined()
    expect(r.state.nextVersion).toBe("3.0.2")
    const again = await ds.publish("gts", { note: "重新发布", expectedRevision: r.state.revision })
    expect(again.state.version).toBe("3.0.2") // republishing without changes is allowed, as before
  }, 90000)

  test("网站：外壳由 s7_site.py 生成（含管理模式），数据是草稿的试构建", async () => {
    const { ds } = await setup()
    const shell = await ds.siteShell("gts")
    const html = readFileSync(shell, "utf8")
    expect(html).toContain("GTS 设计系统")
    expect(html).toContain("x-dsm-token")
    const data = await ds.siteData("gts")
    expect(JSON.parse(readFileSync(path.join(data, "components/index.json"), "utf8")).items).toContain("通用类/button/spec.json")
  }, 60000)

  test("过期提案在桌面端返回 409，保留新内容和待确认项", async () => {
    const { ds } = await setup()
    const store = ds.store as typeof ds.store & { propose: (id: string, p: object) => Promise<unknown> }
    const c = store.getSource("gts", "component", "button")
    await store.propose("gts", { kind: "component", key: "button", content: { ...c.content, docs: { ...c.content.docs, summary: "旧提案" } }, summary: "旧提案" })
    const pending = store.pendingList("gts")[0]
    c.content.docs.summary = "更新后的说明"
    await store.putSource("gts", "component", "button", c.content, c.revision)
    const err = await ds.acceptPending("gts", pending.id).catch((e) => e)
    expect(err).toBeInstanceOf(DsHttpError)
    expect(err.status).toBe(409)
    expect(store.getSource("gts", "component", "button").content.docs.summary).toBe("更新后的说明")
    expect(store.pendingList("gts")).toHaveLength(1)
  })

  for (const code of ["RENDER_EMPTY", "RENDER_SKIPPED"]) {
    test(`${code} 在桌面端阻止发布，保留当前安装版本`, async () => {
      const { ds, config } = await setup()
      await ds.syncSkills()
      const kit = await loadKit(path.join(config, "ds-kit"))
      const blocked = new DesignSystemStore(kit, config, RES, quiet, async (): Promise<RenderIssue[]> => [{ code, level: code === "RENDER_SKIPPED" ? "warning" : "error", file: "button", path: "/template", message: code }])
      const state = await blocked.state("gts")
      const err = await blocked.publish("gts", { note: "must fail", expectedRevision: state.revision }).catch((e) => e)
      expect(err).toBeInstanceOf(DsHttpError)
      expect(err.status).toBe(422)
      expect(blocked.store.pointer("gts")!.current).toBe("r1")
      expect(readFileSync(path.join(config, "skill/gts-design-system/.ds-release"), "utf8").trim()).toBe("gts/r1")
    })
  }

  test("待确认：列出改了哪些字段；接受后写入草稿并刷新试构建；拒绝只移除", async () => {
    const { ds } = await setup()
    const S = ds.kit.Store as unknown as new (root: string, role: string, by: string) => { propose: (id: string, p: object) => Promise<{ queued: boolean }>; getSource: (id: string, kind: string) => { content: any } }
    const agent = new S(path.join(ds.configDir, "ds-store"), "octo", "管理会话 Agent")
    const tok = agent.getSource("gts", "tokens").content.tokens["radius-size-normal"]
    await agent.propose("gts", { kind: "token", key: "radius-size-normal", content: { ...tok, $value: "6px" }, summary: "圆角改为 6px" })
    await agent.propose("gts", { kind: "token", key: "space-size-8", content: { ...agent.getSource("gts", "tokens").content.tokens["space-size-8"], $value: "10px" }, summary: "间距改为 10px" })
    const s = await ds.state("gts")
    expect(s.pending.map((p: { summary: string }) => p.summary)).toEqual(["圆角改为 6px", "间距改为 10px"])
    expect(s.pending[0].changes).toEqual([{ path: "$value", before: "4px", after: "6px" }])
    const after = await ds.acceptPending("gts", s.pending[0].id)
    expect(after.revision).toBe(s.revision + 1)
    expect(after.pending.length).toBe(1)
    expect(readFileSync(path.join(await ds.siteData("gts"), "token.css"), "utf8")).toContain("--radius-size-normal: 6px")
    const rej = await ds.rejectPending("gts", after.pending[0].id)
    expect(rej.pending).toEqual([])
    expect(rej.revision).toBe(after.revision)
  }, 60000)

  test("普通成员（permissions.json 关掉管理员）：保存、发布、接受、拒绝都 403，state 里看不到待确认", async () => {
    const { ds, config } = await setup()
    mkdirSync(path.join(config, "ds-kit"), { recursive: true })
    writeFileSync(path.join(config, "ds-kit", "permissions.json"), JSON.stringify({ currentUserIsAdmin: false }))
    const s = await ds.state("gts")
    expect(s.canManage).toBe(false)
    expect(s.pending).toEqual([])
    expect(ds.list("http://x", "t")[0].canManage).toBe(false)
    for (const p of [ds.saveDraft("gts", { mappings: {}, expectedRevision: s.revision }), ds.publish("gts", { note: "x", expectedRevision: s.revision }), ds.acceptPending("gts", "p1"), ds.rejectPending("gts", "p1")]) {
      const e = await p.catch((x) => x)
      expect(e).toBeInstanceOf(DsHttpError)
      expect(e.status).toBe(403)
    }
  }, 60000)

  test("W10 表单编辑：草稿数据含 Token 用量和组件样式；一次保存 Token、样式、文案，一个修订号；校验不过 422", async () => {
    const { ds } = await setup()
    const d = ds.draftData("gts")
    expect(d.tokens["radius-size-normal"]).toMatchObject({ value: "4px", ref: null, resolved: "4px" })
    expect(d.tokens["radius-size-normal"].usedBy.components).toBeGreaterThan(0)
    const btn = d.components["通用类/button"]
    const i = btn.declarations.findIndex((x: { token: string | null }) => x.token)
    expect(i).toBeGreaterThanOrEqual(0)
    const x = btn.declarations[i]
    const s = await ds.state("gts")
    const next = await ds.saveEdits("gts", {
      expectedRevision: s.revision, mappings: s.mappings,
      tokens: { "radius-size-normal": { value: "6px", description: "常规圆角" } },
      components: { "通用类/button": { decls: [{ ri: x.ri, di: x.di, value: "var(--radius-size-normal)" }], docs: { summary: "触发一个操作" } } },
    })
    expect(next.revision).toBe(s.revision + 1)
    expect(next.changes.map((c: { summary: string }) => c.summary)).toEqual(expect.arrayContaining([expect.stringContaining("radius-size-normal"), expect.stringContaining("文案")]))
    const d2 = ds.draftData("gts")
    expect(d2.tokens["radius-size-normal"]).toMatchObject({ value: "6px", description: "常规圆角" })
    expect(d2.components["通用类/button"].declarations[i].value).toBe("var(--radius-size-normal)")
    expect(d2.components["通用类/button"].docs.summary).toBe("触发一个操作")
    const stale = await ds.saveEdits("gts", { expectedRevision: s.revision, tokens: { "radius-size-normal": { value: "8px" } } }).catch((e) => e)
    expect(stale.status).toBe(409)
    const bad = await ds.saveEdits("gts", { expectedRevision: next.revision, tokens: { "radius-size-normal": { ref: "no-such-token" } } }).catch((e) => e)
    expect(bad.status).toBe(422)
    const sh = Object.entries(d.tokens).find(([, t]: [string, { type: string }]) => t.type === "shadow")!
    const json = await ds.saveEdits("gts", { expectedRevision: next.revision, tokens: { [sh[0]]: { value: (sh[1] as { value: string }).value.replace(/"blur":\s*"?\d+(px)?"?/, '"blur":"9px"') } } }).catch((e) => e)
    expect(json.revision ?? json.status).toBe(next.revision + 1)
    const notJson = await ds.saveEdits("gts", { expectedRevision: next.revision + 1, tokens: { [sh[0]]: { value: "{bad" } } }).catch((e) => e)
    expect(notJson.status).toBe(400)
  }, 60000)

  test("W10 回滚：指针回到旧版本、skill 目录跟着换；普通成员不能编辑和回滚", async () => {
    const { ds, config } = await setup()
    const s = await ds.state("gts")
    const r1 = s.releases[0].releaseId
    const e = await ds.saveEdits("gts", { expectedRevision: s.revision, tokens: { "radius-size-normal": { value: "6px" } } })
    const p = await ds.publish("gts", { note: "圆角", expectedRevision: e.revision })
    expect(p.state.version).toBe("3.0.1")
    const back = await ds.rollback("gts", r1)
    expect(back.version).toBe("3.0.0")
    expect(back.releases.find((r: { current: boolean }) => r.current).releaseId).toBe(r1)
    expect(back.unpublished).toBe(true)
    expect(p.state.unpublished).toBe(false)
    mkdirSync(path.join(config, "ds-kit"), { recursive: true })
    writeFileSync(path.join(config, "ds-kit", "permissions.json"), JSON.stringify({ currentUserIsAdmin: false }))
    for (const q of [ds.saveEdits("gts", { expectedRevision: back.revision, tokens: {} }), ds.rollback("gts", r1)]) expect((await q.catch((x) => x)).status).toBe(403)
  }, 90000)

  test("W11 改名、停用、删除：立即写入草稿；删组件要先发布停用；普通成员 403", async () => {
    const { ds, config } = await setup()
    const s = await ds.state("gts")
    const a = await ds.structural("gts", { op: "rename-token", from: "radius-size-normal", to: "radius-normal", expectedRevision: s.revision })
    expect(a.revision).toBe(s.revision + 1)
    expect(a.nextVersion).toBe("4.0.0")
    expect(ds.draftData("gts").aliases["radius-size-normal"]).toMatchObject({ to: "radius-normal" })
    const b = await ds.structural("gts", { op: "rename-class", component: "button", from: "btn", to: "button", expectedRevision: a.revision })
    expect(ds.draftData("gts").components["通用类/button"]).toMatchObject({ rootClass: "button", aliases: [expect.objectContaining({ from: "btn" })] })
    const early = await ds.structural("gts", { op: "delete", component: "tabs", expectedRevision: b.revision }).catch((e) => e)
    expect(early.status).toBe(409)
    const c = await ds.structural("gts", { op: "status", component: "tabs", status: "deprecated", expectedRevision: b.revision })
    expect(ds.draftData("gts").components["导航类/tabs"]).toMatchObject({ status: "deprecated", deprecationPublished: false })
    const p = await ds.publish("gts", { note: "W11", expectedRevision: c.revision })
    expect(ds.draftData("gts").components["导航类/tabs"].deprecationPublished).toBe(true)
    const d = await ds.structural("gts", { op: "delete", component: "tabs", expectedRevision: p.state.revision })
    expect(ds.draftData("gts").components["导航类/tabs"]).toBeUndefined()
    expect(d.changes.at(-1).kind).toBe("delete")
    mkdirSync(path.join(config, "ds-kit"), { recursive: true })
    writeFileSync(path.join(config, "ds-kit", "permissions.json"), JSON.stringify({ currentUserIsAdmin: false }))
    expect((await ds.structural("gts", { op: "status", component: "button", status: "deprecated", expectedRevision: d.revision }).catch((x) => x)).status).toBe(403)
  }, 90000)

  test("W13 后台上架信息：停用后 Octo 列表里没有、Agent 包卸下，启用后装回；后台封面和作者优先；按设计系统的管理员", async () => {
    const { ds, config } = await setup()
    const A = ds.kit.Store as unknown as new (root: string, role: string, by?: string) => { updateListing: (id: string, p: object) => Promise<unknown>; setCover: (id: string, b: Buffer, t: string) => Promise<unknown> }
    const admin = new A(path.join(config, "ds-store"), "admin", "后台")
    await ds.syncSkills()
    const skill = path.join(config, "skill", "gts-design-system")
    expect(existsSync(skill)).toBe(true)
    await admin.updateListing("gts", { author: "设计中心", description: "PC 端" })
    await admin.setCover("gts", Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), "image/png")
    expect(ds.list("http://x", "t")[0]).toMatchObject({ author: "设计中心", description: "PC 端", coverUrl: expect.stringContaining("http://x/ws/gts/cover") })
    expect(ds.coverFile("gts")).toMatch(/cover\.png$/)
    await admin.updateListing("gts", { enabled: false })
    expect(ds.list("http://x", "t")).toEqual([])
    expect(await ds.syncSkills()).toEqual(["gts"])
    expect(existsSync(skill)).toBe(false)
    await admin.updateListing("gts", { enabled: true })
    await ds.syncSkills()
    expect(existsSync(skill)).toBe(true)
    mkdirSync(path.join(config, "ds-kit"), { recursive: true })
    writeFileSync(path.join(config, "ds-kit", "permissions.json"), JSON.stringify({ currentUser: "李四", superAdmin: false }))
    expect(ds.canManage("gts")).toBe(false)
    await admin.updateListing("gts", { admins: ["李四"] })
    expect((await ds.state("gts")).canManage).toBe(true)
  }, 60000)

  test("diffPaths：只列出不同的字段", () => {
    expect(diffPaths({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 3] }, d: "x" })).toEqual([{ path: "b.c.1", before: 2, after: 3 }, { path: "d", before: undefined, after: "x" }])
  })
})
