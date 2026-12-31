/**
 * B/C 链共享归档执行体测试：归档写谓词（纯函数）+ 管线门禁。
 *
 * 谓词从 make/index.tsx 抽取为纯函数（Runner 跨页链共用）；门禁覆盖
 * 「enabled false → 不起管线（调用方不登记追踪——回复推送的 allSettled 不悬挂）」。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/archive-core.test.ts（在 packages/app 下）
 */
import { describe, expect, spyOn, test } from "bun:test"
import { archivableCodeWrite, archivableFolderWrite, archiveCodeHtmlFile, isArchivableHtmlWrite } from "./archive-core"

describe("archivableCodeWrite（code 模式 html 产物判定）", () => {
  const dir = "/Users/ai/demo"

  test("项目内 write + .html → true", () => {
    expect(archivableCodeWrite("write", `${dir}/index.html`, dir, true)).toBe(true)
  })

  test("项目外路径 → false", () => {
    expect(archivableCodeWrite("write", "/elsewhere/index.html", dir, true)).toBe(false)
  })

  test(".octo 内部目录 → false", () => {
    expect(archivableCodeWrite("write", `${dir}/.octo/s1/outputs/a.html`, dir, true)).toBe(false)
  })

  test("非 .html 扩展 → false", () => {
    expect(archivableCodeWrite("write", `${dir}/main.ts`, dir, true)).toBe(false)
  })

  test("非 write/edit 工具 → false", () => {
    expect(archivableCodeWrite("bash", `${dir}/index.html`, dir, true)).toBe(false)
  })

  test("非 code 工作区（projectScope false）→ false", () => {
    expect(archivableCodeWrite("write", `${dir}/index.html`, dir, false)).toBe(false)
  })

  test("dir 未解析 → false", () => {
    expect(archivableCodeWrite("write", `${dir}/index.html`, undefined, true)).toBe(false)
  })

  test("反斜杠路径归一（Windows）→ true", () => {
    expect(archivableCodeWrite("edit", `${dir.replace(/\//g, "\\")}\\page.html`, dir, true)).toBe(true)
  })
})

describe("archivableFolderWrite（普通工作区产物目录判定）", () => {
  test("`.octo/<sid>/outputs/` 内 html → true", () => {
    expect(archivableFolderWrite("write", "/w/.octo/s1/outputs/a.html", false)).toBe(true)
  })

  test("code 工作区（projectScope true）→ false", () => {
    expect(archivableFolderWrite("write", "/w/.octo/s1/outputs/a.html", true)).toBe(false)
  })

  test("outputs 之外的 .octo 路径 → false", () => {
    expect(archivableFolderWrite("write", "/w/.octo/s1/artifacts/a.html", false)).toBe(false)
  })

  test("非 write/edit 工具 → false", () => {
    expect(archivableFolderWrite("read", "/w/.octo/s1/outputs/a.html", false)).toBe(false)
  })
})

describe("isArchivableHtmlWrite（统一判定 = code ∪ folder）", () => {
  const dir = "/w"

  test("code 命中", () => {
    expect(isArchivableHtmlWrite("write", `${dir}/a.html`, dir, true)).toBe(true)
  })

  test("folder 命中", () => {
    expect(isArchivableHtmlWrite("edit", `${dir}/.octo/s/outputs/b.html`, dir, false)).toBe(true)
  })

  test("两侧都不命中", () => {
    expect(isArchivableHtmlWrite("write", `${dir}/a.ts`, dir, true)).toBe(false)
    expect(isArchivableHtmlWrite("write", `${dir}/x.html`, dir, false)).toBe(false)
  })
})

describe("archiveCodeHtmlFile（管线门禁）", () => {
  const base = {
    filePath: "/w/a.html",
    rootSid: "s1",
    sessionTitle: () => "New session",
  }

  test("enabled false → 不起管线（false，不登记追踪）", () => {
    expect(archiveCodeHtmlFile({ ...base, enabled: () => false, onSettled: () => {} })).toBe(false)
  })

  test("同名普通 HTML 可进入归档，已导入或校验失败的副本跳过且结束追踪", async () => {
    const api = Object.getOwnPropertyDescriptor(window, "api")
    Object.defineProperty(window, "api", { configurable: true, value: {} })
    const fetcher = spyOn(globalThis, "fetch")
    try {
      for (const filePath of [
        "/w/output/D2C_首页/index.html",
        "/w/.octo/ses_123/outputs/D2C_首页 PC (2)/index.html",
        "/w/output/D2C_首页/home.html",
        "/w/归档/副本/step.HTM",
        "/w/home.html",
      ]) {
        for (const kind of ["plain", "design", "invalid"]) {
          fetcher.mockResolvedValueOnce(kind === "invalid" ? new Response(null, { status: 404 }) : Response.json({ kind }))
          let checks = 0
          await new Promise<void>((done) => {
            // 普通文件重新检查归档开关时关闭它，避免实际上传。
            const enabled = () => ++checks === 1
            expect(archiveCodeHtmlFile({ ...base, filePath, enabled, onSettled: () => done() })).toBe(true)
          })
          expect(checks).toBe(kind === "plain" ? 2 : 1)
        }
      }
    } finally {
      fetcher.mockRestore()
      if (api) Object.defineProperty(window, "api", api)
      else Reflect.deleteProperty(window, "api")
    }
  })
})
