// W7：会话版本从设计系统仓库 ds-store 解析（工具包 octo-ds-kit）。
// 运行（在 packages/opencode 下）：bun test test/agent/octo-design-system-store.test.ts
// 依赖本机的工具包源码 09_设计系统工具包；不在时跳过。
import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { adminPrompt, resolveFromStore, type DsKit } from "../../src/agent/octo-design-system"

const KIT_SRC = path.resolve(import.meta.dir, "../../../../../../09_设计系统工具包")
const ready = existsSync(path.join(KIT_SRC, "src/lib.ts"))
const NAME = "gts-design-system"

async function setup() {
  const kit = (await import(path.join(KIT_SRC, "src/lib.ts"))) as DsKit & { Store: new (...a: never[]) => any }
  const config = mkdtempSync(path.join(os.tmpdir(), "octo-cfg-"))
  const root = path.join(config, "ds-store")
  const S = kit.Store as unknown as new (root: string, role: string, by?: string, opts?: { render: () => Promise<never[]> }) => any
  await new S(root, "admin").importSource("gts", path.join(KIT_SRC, "test/fixtures/gts/source"))
  const octo = new S(root, "octo", "test", { render: async () => [] })
  await octo.publish("gts", { note: "首发", version: "3.0.0" })
  const bump = async (note: string) => {
    const t = octo.getSource("gts", "tokens")
    t.content.tokens["radius-size-normal"].$value = t.content.tokens["radius-size-normal"].$value === "6px" ? "4px" : "6px"
    await octo.putSource("gts", "tokens", undefined, t.content, t.revision)
    return octo.publish("gts", { note })
  }
  return { kit: kit as DsKit, config, bump }
}

describe.skipIf(!ready)("设计系统仓库解析会话版本：所有会话用最新版本", () => {
  test("新会话用当前版本；发布新版本后旧会话下一轮就切到新版本，切换那一轮带 switchedFrom", async () => {
    const { kit, config, bump } = await setup()
    const a = await resolveFromStore(kit, config, NAME, "s-old")
    expect(a).toMatchObject({ release: "3.0.0" })
    expect(a!.switchedFrom).toBeUndefined()
    expect(a!.root).toBe(path.join(config, "ds-store", "gts", "releases", "r1", "agent"))
    await bump("圆角改为 6px")
    const b = await resolveFromStore(kit, config, NAME, "s-old")
    expect(b).toMatchObject({ release: "3.0.1", switchedFrom: "3.0.0", latestNote: "圆角改为 6px" })
    expect(b!.root).toBe(path.join(config, "ds-store", "gts", "releases", "r2", "agent"))
    expect((await resolveFromStore(kit, config, NAME, "s-old"))!.switchedFrom).toBeUndefined() // only on the switching turn
    expect(await resolveFromStore(kit, config, NAME, "s-new")).toMatchObject({ release: "3.0.1" })
    const bindings = JSON.parse(readFileSync(path.join(config, "ds-store", "bindings.json"), "utf8"))
    expect(bindings.sessions["s-old"].gts).toMatchObject({ releaseId: "r2", upgradedFrom: "r1" })
  }, 60000)

  test("进入仓库前在 .ds-releases 绑过版本的旧会话：也切到最新版本，并提示从旧版切换", async () => {
    const { kit, config } = await setup()
    const legacy = path.join(config, "skill", ".ds-releases")
    mkdirSync(path.join(legacy, NAME, "r5"), { recursive: true })
    writeFileSync(path.join(legacy, "bindings.json"), JSON.stringify({ "s-legacy": { [NAME]: "r5" } }))
    expect(await resolveFromStore(kit, config, NAME, "s-legacy")).toMatchObject({ release: "3.0.0", switchedFrom: "r5（旧版）" })
    expect((await resolveFromStore(kit, config, NAME, "s-legacy"))!.switchedFrom).toBeUndefined()
  }, 60000)

  test("不在仓库里的设计系统：返回 undefined，插件回到旧逻辑", async () => {
    const { kit, config } = await setup()
    expect(await resolveFromStore(kit, config, "other-design-system", "s")).toBeUndefined()
    expect(await resolveFromStore(kit, mkdtempSync(path.join(os.tmpdir(), "octo-empty-")), NAME, "s")).toBeUndefined()
  }, 60000)
})

describe.skipIf(!ready)("管理会话的提示（W9）", () => {
  test("说明管理的是哪个设计系统、当前版本、草稿修订号和待确认数量", async () => {
    const { config } = await setup()
    const text = await adminPrompt(config, "gts")
    expect(text).toContain('<design-system-admin id="gts" name="GTS 设计系统">')
    expect(text).toContain("system 参数填 gts")
    expect(text).toContain("当前发布版本：V3.0.0；草稿修订号 1；待确认 0 项")
  }, 60000)
})

