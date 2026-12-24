import { describe, expect, test } from "bun:test"
import { HttpRouter } from "effect/unstable/http"
import { Flag } from "@opencode-ai/core/flag/flag"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { ExperimentalHttpApiServer } from "../../src/server/routes/instance/httpapi/server"
import { Server } from "../../src/server/server"
import { tmpdir } from "../fixture/fixture"
import path from "path"
import fs from "node:fs/promises"

// ── 与 httpapi-sdk.test.ts 相同的 in-process server ──
function app(backend: "legacy" | "httpapi") {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = backend === "httpapi"
  if (backend === "legacy") return Server.Legacy().app
  const handler = HttpRouter.toWebHandler(ExperimentalHttpApiServer.routes, { disableLogger: true }).handler
  return { fetch: (request: Request) => handler(request, ExperimentalHttpApiServer.context) }
}

function serverFetch(backend: "legacy" | "httpapi") {
  const serverApp = app(backend)
  return Object.assign(
    async (request: RequestInfo | URL, init?: RequestInit) =>
      await serverApp.fetch(request instanceof Request ? request : new Request(request, init)),
    { preconnect: globalThis.fetch.preconnect },
  ) satisfies typeof globalThis.fetch
}

function client(backend: "legacy" | "httpapi", directory?: string) {
  return createOpencodeClient({
    baseUrl: "http://localhost:4096",
    directory,
    throwOnError: true,
    fetch: serverFetch(backend),
  })
}

// dialog-repo-associate.tsx sdkErrorMessage 的镜像副本(修复后版:兼容 HttpApi {message} 与 legacy {data:{message}})
function dialogExtract(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === "string") return err
  if (typeof err === "object" && err !== null) {
    const body = err as { message?: unknown; data?: { message?: unknown } }
    if (typeof body.message === "string" && body.message) return body.message
    if (typeof body.data?.message === "string" && body.data.message) return body.data.message
  }
  return "关联代码仓失败"
}

// GBK 编码的 "‘git’ 不是内部或外部命令，也不是可运行的程序或批处理文件。"
// (中文 Windows 上 cmd.exe / git 在 ANSI 代码页 936 下输出的错误,字节级模拟)
const GBK_CMD_ERROR =
  "\\047\\147\\151\\164\\047\\040\\262\\273\\312\\307\\304\\332\\262\\277\\273\\362\\315\\342\\262\\277\\303\\374\\301\\356\\243\\254\\322\\262\\262\\273\\312\\307\\277\\311\\324\\313\\320\\320\\265\\304\\263\\314\\320\\362\\273\\362\\305\\372\\264\\246\\300\\355\\316\\304\\274\\376\\241\\243"

describe("复现: 中文 Windows GBK 输出 → 提示乱码(菱形问号=U+FFFD)", () => {
  test("addGitRemote: git 子进程输出 GBK 编码 stderr → 弹窗提示显示乱码", async () => {
    await using tmp = await tmpdir({ git: false, config: { formatter: false, lsp: false } })

    // 1) 伪造一个 git:任何调用都以 code=1 退出,stderr 输出 GBK 字节(模拟中文 Windows cmd/git)
    const fakeBin = path.join(tmp.path, "fake-bin")
    await fs.mkdir(fakeBin)
    await Bun.write(
      path.join(fakeBin, "git"),
      `#!/bin/sh\nprintf '${GBK_CMD_ERROR}' >&2\nexit 1\n`,
    )
    await fs.chmod(path.join(fakeBin, "git"), 0o755)
    const prevPath = process.env.PATH
    process.env.PATH = `${fakeBin}:${process.env.PATH}`

    try {
      // 2) 走弹窗的真实链路: SDK(throwOnError) → httpapi(本机 local 渠道默认) → Project service
      const sdk = client("httpapi", tmp.path)
      let thrown: unknown
      try {
        await sdk.project.addGitRemote(
          { directory: tmp.path, url: "git@github.com:foo/bar.git" },
          { throwOnError: true },
        )
      } catch (err) {
        thrown = err
      }

      const raw = await app("httpapi").fetch(
        new Request(new URL(`/project/git/remote?directory=${encodeURIComponent(tmp.path)}`, "http://localhost"), {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencode-directory": tmp.path },
          body: JSON.stringify({ url: "git@github.com:foo/bar.git" }),
        }),
      )

      console.log("\n" + "═".repeat(76))
      console.log("服务端 500 原始响应体(修复后:GBK 已在后端 decodeProcessOutput 处正确解码):")
      console.log((await raw.text()).slice(0, 300))
      console.log("─".repeat(76))
      const extract = dialogExtract(thrown)
      console.log("SDK throw 的值:", JSON.stringify(thrown))
      console.log("弹窗 catch 提取到:")
      console.log(`  ${extract}`)
      console.log("─".repeat(76))
      console.log("→ 用户在弹窗红色提示(line 237)实际看到的:")
      console.log(`  ${extract}`)
      if (typeof extract === "string") {
        const cps = [...extract].map((c) => c.codePointAt(0)!)
        const fffd = cps.filter((c) => c === 0xfffd).length
        console.log(`  (共 ${cps.length} 个字符, 其中 U+FFFD(菱形问号) ${fffd} 个)`)
      }
      // 修复断言:GBK 输出被正确解码,弹窗显示原文而非 U+FFFD 乱码
      expect(extract).toBe("'git' 不是内部或外部命令，也不是可运行的程序或批处理文件。")
      expect([...extract].some((c) => c.codePointAt(0) === 0xfffd)).toBe(false)
      expect(thrown).toBeDefined()
    } finally {
      process.env.PATH = prevPath
    }
  })

  test("同样的 GBK stderr 在 legacy 后端: 真实错误被兜底文案吞掉(不乱码但丢信息)", async () => {
    await using tmp = await tmpdir({ git: false, config: { formatter: false, lsp: false } })
    const fakeBin = path.join(tmp.path, "fake-bin")
    await fs.mkdir(fakeBin)
    await Bun.write(
      path.join(fakeBin, "git"),
      `#!/bin/sh\nprintf '${GBK_CMD_ERROR}' >&2\nexit 1\n`,
    )
    await fs.chmod(path.join(fakeBin, "git"), 0o755)
    const prevPath = process.env.PATH
    process.env.PATH = `${fakeBin}:${process.env.PATH}`
    try {
      let thrown: unknown
      try {
        await client("legacy", tmp.path).project.addGitRemote(
          { directory: tmp.path, url: "git@github.com:foo/bar.git" },
          { throwOnError: true },
        )
      } catch (err) {
        thrown = err
      }
      console.log("\nlegacy 后端 throw:", JSON.stringify(thrown))
      const extract = dialogExtract(thrown)
      console.log("弹窗显示(修复后:从 data.message 提取):", extract)
      // 修复断言:legacy 信封 {name,data:{message}} 的真实错误不再被兜底文案吞掉
      expect(extract).toBe("'git' 不是内部或外部命令，也不是可运行的程序或批处理文件。")
      expect(thrown).toBeDefined()
    } finally {
      process.env.PATH = prevPath
    }
  })
})
