/**
 * migrate.ts 的部署与迁移函数 —— 全部走注入参数,不触发任何 `app.*`
 * (configDir/sourcePath 的默认值表达式永不求值)。
 *
 * 重点钉住 migrateLegacyOctoConfig 的两条不变量:**copy-if-missing、绝不覆盖**
 * (用户定制与新版本部署优先),以及 carve-out —— proxy_config.json 与
 * prototype/ 不随迁(消费方刻意钉死 `~/.config/octo`)。
 */
import { afterAll, describe, expect, mock, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const root = realpathSync(mkdtempSync(join(tmpdir(), "migrate-test-")))

// migrate.ts / constants.ts 具名导入 electron,bun 的 ESM 加载器对 CJS 字符串导出
// 做具名链接会失败,必须 mock。`default` 不能省:electron-store 是 ESM 且
// default-import electron。注册必须先于下面的动态 import。
const electronMock = { app: { getPath: () => join(root, "user-data"), isPackaged: false }, dialog: {} }
mock.module("electron", () => ({ ...electronMock, default: electronMock }))

const Migrate = await import("./migrate")

afterAll(() => rmSync(root, { recursive: true, force: true }))

function dir(name: string): string {
  const d = join(root, name)
  mkdirSync(d, { recursive: true })
  return d
}

function writeJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(data), "utf8")
}

function readJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"))
}

describe("deploySkillsJson", () => {
  test("目标缺失时整份复制", () => {
    const configDir = dir("sj-copy")
    const source = dir("sj-copy-src")
    writeJson(join(source, "skills.json"), { "my-skill": { description: "x", type: "agent" } })

    Migrate.deploySkillsJson({ configDir, sourcePath: join(source, "skills.json") })

    expect(readJson(join(configDir, "skills.json"))).toEqual({ "my-skill": { description: "x", type: "agent" } })
  })

  test("目标已存在时只 merge 缺失的 type,不覆盖已有内容也不新增条目", () => {
    const configDir = dir("sj-merge")
    const source = dir("sj-merge-src")
    writeJson(join(configDir, "skills.json"), {
      "my-skill": { description: "自定义" },
      "typed-skill": { description: "t", type: "builtin" },
      "user-skill": { description: "y" },
    })
    writeJson(join(source, "skills.json"), {
      "my-skill": { description: "x", type: "agent" },
      "typed-skill": { description: "x", type: "agent" },
      "new-skill": { description: "z", type: "agent" },
    })

    Migrate.deploySkillsJson({ configDir, sourcePath: join(source, "skills.json") })

    const merged = readJson(join(configDir, "skills.json"))
    expect(merged["my-skill"]).toEqual({ description: "自定义", type: "agent" })
    expect(merged["typed-skill"]).toEqual({ description: "t", type: "builtin" })
    expect(merged["user-skill"]).toEqual({ description: "y" })
    expect(merged["new-skill"]).toBeUndefined()
  })

  test("源文件缺失时告警跳过,不抛错", () => {
    const configDir = dir("sj-missing")

    expect(() =>
      Migrate.deploySkillsJson({ configDir, sourcePath: join(root, "sj", "no-such.json") }),
    ).not.toThrow()
    expect(existsSync(join(configDir, "skills.json"))).toBe(false)
  })
})

describe("deployBuiltinSkills", () => {
  function makeSource(tag: string, names: string[]): string {
    const src = dir(`bs-src-${tag}`)
    for (const name of names) {
      mkdirSync(join(src, name), { recursive: true })
      writeFileSync(join(src, name, "SKILL.md"), `---\nname: ${name}\n---\n`)
    }
    return src
  }

  test("逐个复制缺失的 skill 目录", () => {
    const configDir = dir("bs-copy")
    const source = makeSource("copy", ["alpha", "beta"])

    Migrate.deployBuiltinSkills({ configDir, skillsSource: source })

    expect(existsSync(join(configDir, "skill", "alpha", "SKILL.md"))).toBe(true)
    expect(existsSync(join(configDir, "skill", "beta", "SKILL.md"))).toBe(true)
  })

  test("已存在的目录保持原样 —— 用户定制优先", () => {
    const configDir = dir("bs-keep")
    const source = makeSource("keep", ["alpha"])
    const customized = join(configDir, "skill", "alpha")
    mkdirSync(customized, { recursive: true })
    writeFileSync(join(customized, "SKILL.md"), "user customized")

    Migrate.deployBuiltinSkills({ configDir, skillsSource: source })

    expect(readFileSync(join(customized, "SKILL.md"), "utf8")).toBe("user customized")
  })

  test("spreadsheets 跳过不部署 —— 同名目录必须是用户自定义技能", () => {
    const configDir = dir("bs-spreadsheets")
    const source = makeSource("sp", ["spreadsheets", "alpha"])

    Migrate.deployBuiltinSkills({ configDir, skillsSource: source })

    expect(existsSync(join(configDir, "skill", "spreadsheets"))).toBe(false)
    expect(existsSync(join(configDir, "skill", "alpha"))).toBe(true)
  })
})

describe("registerDesignSystems", () => {
  function makePack(configDir: string, name: string, reg: unknown) {
    writeFileSync(join(dir(join(configDir.slice(root.length + 1), "skill", name)), "SKILL.md"), `---\nname: ${name}\n---\n`)
    writeJson(join(configDir, "skill", name, "OCTO_DESIGN_SYSTEM.json"), reg)
  }

  test("有登记文件的包写进 skill / agent / designSystemSkills，普通 skill 不登记", () => {
    const configDir = dir("ds-new")
    makePack(configDir, "gts-design-system", { name: "GTS 设计系统", summary: "中性色为主" })
    mkdirSync(join(configDir, "skill", "plain-skill"), { recursive: true })
    writeFileSync(join(configDir, "skill", "plain-skill", "SKILL.md"), "x")

    Migrate.registerDesignSystems({ configDir })

    const cfg = readJson(join(configDir, "skill_config.json"))
    expect(cfg.skill["gts-design-system"]).toEqual({ name: "GTS 设计系统", description: "中性色为主", import: true, type: "octo_make" })
    expect(cfg.agent.octo_make).toEqual(["gts-design-system"])
    expect(cfg.designSystemSkills.skillList).toEqual([{ label: "gts-design-system" }])
    expect(cfg.skill["plain-skill"]).toBeUndefined()
  })

  test("只补缺失项，不改用户已有配置，重复运行不重复追加", () => {
    const configDir = dir("ds-merge")
    makePack(configDir, "gts-design-system", { name: "GTS 设计系统" })
    writeJson(join(configDir, "skill_config.json"), {
      skill: { "gts-design-system": { name: "我改过的名字", import: false } },
      agent: { octo_make: ["html-prototype"] },
      panel: { octo_make: [{ label: "html-prototype" }] },
      designSystemSkills: { selectedSkillName: "ICT3.1", skillList: [{ label: "ICT3.1" }] },
    })

    Migrate.registerDesignSystems({ configDir })
    Migrate.registerDesignSystems({ configDir })

    const cfg = readJson(join(configDir, "skill_config.json"))
    expect(cfg.skill["gts-design-system"]).toEqual({ name: "我改过的名字", import: false })
    expect(cfg.agent.octo_make).toEqual(["html-prototype", "gts-design-system"])
    expect(cfg.panel).toEqual({ octo_make: [{ label: "html-prototype" }] })
    expect(cfg.designSystemSkills).toEqual({ selectedSkillName: "ICT3.1", skillList: [{ label: "ICT3.1" }, { label: "gts-design-system" }] })
  })

  test("没有设计系统包时不创建 skill_config.json", () => {
    const configDir = dir("ds-none")
    mkdirSync(join(configDir, "skill", "plain-skill"), { recursive: true })

    Migrate.registerDesignSystems({ configDir })

    expect(existsSync(join(configDir, "skill_config.json"))).toBe(false)
  })
})

// 连后台模式（内网）：设计系统只来自后台已发布的版本。用 ds-remote.json 打开（和桌面端一样）。
describe("连后台模式：设计系统只认后台已发布的", () => {
  delete process.env.OCTO_DS_REMOTE_URL
  function remoteDir(name: string, systems: Record<string, { skillName: string; status: string }> | undefined) {
    const configDir = dir(name)
    writeJson(join(configDir, "ds-remote.json"), { url: "http://127.0.0.1:9" })
    if (systems) writeJson(join(configDir, "ds-store", "registry.json"), { $schema: "octo-ds-registry/1", systems })
    return configDir
  }
  function pack(configDir: string, name: string) {
    writeJson(join(configDir, "skill", name, "OCTO_DESIGN_SYSTEM.json"), { name })
    writeFileSync(join(configDir, "skill", name, "SKILL.md"), `---\nname: ${name}\n---\n`)
  }

  test("不部署代码里内置的设计系统包，其他内置技能照常部署", () => {
    const configDir = remoteDir("rm-deploy", undefined)
    const source = dir("rm-deploy-src")
    writeJson(join(source, "gts-design-system", "OCTO_DESIGN_SYSTEM.json"), { name: "GTS" })
    mkdirSync(join(source, "plain-skill"), { recursive: true })
    writeFileSync(join(source, "plain-skill", "SKILL.md"), "x")

    Migrate.deployBuiltinSkills({ configDir, skillsSource: source })

    expect(existsSync(join(configDir, "skill", "gts-design-system"))).toBe(false)
    expect(existsSync(join(configDir, "skill", "plain-skill", "SKILL.md"))).toBe(true)
  })

  test("只登记后台已发布的；内置的、停用的移出下拉，目录移到 ds-kit/replaced 保留", () => {
    const configDir = remoteDir("rm-register", {
      ict: { skillName: "ict-design-system", status: "published" },
      old: { skillName: "old-design-system", status: "disabled" },
    })
    pack(configDir, "ict-design-system") // 后台发布、已同步
    pack(configDir, "gts-design-system") // 代码内置，后台没有
    mkdirSync(join(configDir, "skill", "plain-skill"), { recursive: true })
    writeJson(join(configDir, "skill_config.json"), {
      skill: { "old-design-system": { name: "旧的" }, "html-prototype": { name: "原型" } },
      agent: { octo_make: ["html-prototype", "old-design-system"] },
      panel: { octo_make: [{ label: "html-prototype" }] },
      designSystemSkills: { selectedSkillName: "old-design-system", skillList: [{ label: "old-design-system" }] }, // 停用后目录已卸下，名字还在
    })

    Migrate.registerDesignSystems({ configDir })

    const cfg = readJson(join(configDir, "skill_config.json"))
    expect(cfg.designSystemSkills).toEqual({ skillList: [{ label: "ict-design-system" }] })
    expect(cfg.agent.octo_make).toEqual(["html-prototype", "ict-design-system"])
    expect(Object.keys(cfg.skill).sort()).toEqual(["html-prototype", "ict-design-system"])
    expect(cfg.panel).toEqual({ octo_make: [{ label: "html-prototype" }] })
    expect(existsSync(join(configDir, "skill", "gts-design-system"))).toBe(false)
    expect(existsSync(join(configDir, "skill", "plain-skill"))).toBe(true)
    const kept = readdirSync(join(configDir, "ds-kit", "replaced"))
    expect(kept.some((n) => n.startsWith("gts-design-system-unmanaged-"))).toBe(true)
  })

  test("还没从后台同步过（本机镜像为空）：一个设计系统都不登记", () => {
    const configDir = remoteDir("rm-empty", undefined)
    pack(configDir, "gts-design-system")
    writeJson(join(configDir, "skill_config.json"), { designSystemSkills: { skillList: [{ label: "gts-design-system" }] } })

    Migrate.registerDesignSystems({ configDir })

    expect(readJson(join(configDir, "skill_config.json")).designSystemSkills).toEqual({ skillList: [] })
    expect(existsSync(join(configDir, "skill", "gts-design-system"))).toBe(false)
  })

  test("没有变化时不改写 skill_config.json", () => {
    const configDir = remoteDir("rm-stable", { ict: { skillName: "ict-design-system", status: "published" } })
    pack(configDir, "ict-design-system")
    Migrate.registerDesignSystems({ configDir })
    const before = readFileSync(join(configDir, "skill_config.json"), "utf8")
    Migrate.registerDesignSystems({ configDir })
    expect(readFileSync(join(configDir, "skill_config.json"), "utf8")).toBe(before)
  })
})

describe("migrateLegacyOctoConfig", () => {
  function makeLegacy(base: string): string {
    mkdirSync(join(base, "skill", "user-skill"), { recursive: true })
    writeFileSync(join(base, "skill", "user-skill", "SKILL.md"), "user")
    mkdirSync(join(base, "skill", "fastui-vue-creator"), { recursive: true })
    writeFileSync(join(base, "skill", "fastui-vue-creator", "SKILL.md"), "builtin-old")
    writeJson(join(base, "octo.json"), { theme: "dark" })
    writeJson(join(base, "skills.json"), { "user-skill": { description: "x" } })
    // 两个 carve-out:proxy_config.json 由 proxy-config.ts 钉死,prototype/ 由 server 端硬编码消费
    writeJson(join(base, "proxy_config.json"), { proxy: "secret" })
    mkdirSync(join(base, "prototype", "v1"), { recursive: true })
    return base
  }

  test("覆盖激活时 copy-if-missing 过去,绝不覆盖已有项,carve-out 不迁", () => {
    const legacy = makeLegacy(dir("mc-legacy"))
    const target = dir("mc-target")
    // target 已有用户改过的 skill 与自己的 octo.json,都必须原样保留
    mkdirSync(join(target, "skill", "fastui-vue-creator"), { recursive: true })
    writeFileSync(join(target, "skill", "fastui-vue-creator", "SKILL.md"), "user-modified")
    writeJson(join(target, "octo.json"), { theme: "light" })

    Migrate.migrateLegacyOctoConfig({ sourceDir: legacy, targetDir: target })

    expect(readFileSync(join(target, "skill", "fastui-vue-creator", "SKILL.md"), "utf8")).toBe("user-modified")
    expect(readFileSync(join(target, "skill", "user-skill", "SKILL.md"), "utf8")).toBe("user")
    expect(readJson(join(target, "octo.json"))).toEqual({ theme: "light" })
    expect(readJson(join(target, "skills.json"))).toEqual({ "user-skill": { description: "x" } })
    expect(existsSync(join(target, "proxy_config.json"))).toBe(false)
    expect(existsSync(join(target, "prototype"))).toBe(false)
  })

  test("源目录不存在时静默 no-op", () => {
    const target = dir("mc-noop")

    expect(() =>
      Migrate.migrateLegacyOctoConfig({ sourceDir: join(root, "mc", "no-such"), targetDir: target }),
    ).not.toThrow()
    expect(existsSync(join(target, "skills.json"))).toBe(false)
  })

  test("同路径(未覆盖激活)时走 rescue:救回坏窗口期间 server 写进 xdg-config 的配置", () => {
    const standard = dir("mc-standard")
    mkdirSync(join(standard, "skill", "fastui-vue-creator"), { recursive: true })
    writeFileSync(join(standard, "skill", "fastui-vue-creator", "SKILL.md"), "deployed")
    const rescue = dir("mc-rescue")
    writeJson(join(rescue, "octo.json"), { savedDuringBrokenWindow: true })
    mkdirSync(join(rescue, "skill", "window-skill"), { recursive: true })
    writeFileSync(join(rescue, "skill", "window-skill", "SKILL.md"), "rescued")

    Migrate.migrateLegacyOctoConfig({ sourceDir: standard, targetDir: standard, rescueDir: rescue })

    expect(readJson(join(standard, "octo.json"))).toEqual({ savedDuringBrokenWindow: true })
    expect(readFileSync(join(standard, "skill", "window-skill", "SKILL.md"), "utf8")).toBe("rescued")
    expect(readFileSync(join(standard, "skill", "fastui-vue-creator", "SKILL.md"), "utf8")).toBe("deployed")
  })

  test("同路径且无 rescue 时 no-op", () => {
    const standard = dir("mc-same")
    writeJson(join(standard, "octo.json"), { a: 1 })

    expect(() => Migrate.migrateLegacyOctoConfig({ sourceDir: standard, targetDir: standard })).not.toThrow()
    expect(readJson(join(standard, "octo.json"))).toEqual({ a: 1 })
  })
})

describe("deployRipgrep", () => {
  const rgName = process.platform === "win32" ? "rg.exe" : "rg"

  test("复制二进制到注入的 bin 目录", () => {
    const source = dir("rg-src")
    writeFileSync(join(source, "rg.bin"), "fake binary")
    const target = dir("rg-target")

    Migrate.deployRipgrep({ targetDir: target, sourcePath: join(source, "rg.bin") })

    expect(readFileSync(join(target, rgName), "utf8")).toBe("fake binary")
  })

  test("目标已存在时跳过", () => {
    const source = dir("rg-src2")
    writeFileSync(join(source, "rg.bin"), "new binary")
    const target = dir("rg-target2")
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, rgName), "existing binary")

    Migrate.deployRipgrep({ targetDir: target, sourcePath: join(source, "rg.bin") })

    expect(readFileSync(join(target, rgName), "utf8")).toBe("existing binary")
  })
})
