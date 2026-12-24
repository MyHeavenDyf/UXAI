import { describe, expect, test } from "bun:test"
import { ConfigProvider, Effect, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { Flag } from "@opencode-ai/core/flag/flag"
import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import { ExperimentalHttpApiServer } from "../../src/server/routes/instance/httpapi/server"
import { Server } from "../../src/server/server"
import { tmpdir } from "../fixture/fixture"
import fs from "node:fs/promises"
import path from "path"

type Backend = "legacy" | "httpapi"

// ── 与 httpapi-sdk.test.ts 相同的 in-process server 启动方式 ──
function app(backend: Backend) {
  Flag.OPENCODE_EXPERIMENTAL_HTTPAPI = backend === "httpapi"
  if (backend === "legacy") return Server.Legacy().app
  const handler = HttpRouter.toWebHandler(ExperimentalHttpApiServer.routes, { disableLogger: true }).handler
  return {
    fetch: (request: Request) => handler(request, ExperimentalHttpApiServer.context),
  }
}

function serverFetch(backend: Backend) {
  const serverApp = app(backend)
  return Object.assign(
    async (request: RequestInfo | URL, init?: RequestInit) =>
      await serverApp.fetch(request instanceof Request ? request : new Request(request, init)),
    { preconnect: globalThis.fetch.preconnect },
  ) satisfies typeof globalThis.fetch
}

function client(backend: Backend, directory?: string) {
  // dialog 用的是 globalSDK.client: throwOnError: true
  return createOpencodeClient({ baseUrl: "http://localhost:4096", directory, throwOnError: true, fetch: serverFetch(backend) })
}

// ── dialog-repo-associate.tsx sdkErrorMessage 的镜像副本(修复后版) ──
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

async function submitAndCatch(sdk: ReturnType<typeof client>, directory: string, url: string | number) {
  try {
    await (sdk.project.addGitRemote as unknown as (
      p: { directory: string; url: string | number },
      o?: { throwOnError: boolean },
    ) => Promise<unknown>)({ directory, url }, { throwOnError: true })
    return { thrown: undefined as unknown }
  } catch (err) {
    return { thrown: err }
  }
}

function banner(title: string) {
  console.log("\n" + "═".repeat(76))
  console.log(title)
  console.log("═".repeat(76))
}

function show(backend: string, scenario: string, thrown: unknown) {
  const extract = dialogExtract(thrown)
  console.log(`\n▶ 后端=${backend}  场景=${scenario}`)
  console.log(`  SDK throw 的值     : ${JSON.stringify(thrown)}`)
  console.log(`  弹窗 catch 提取到  : ${typeof extract === "string" ? JSON.stringify(extract) : String(extract)}`)
  console.log(`  → 用户在红色提示 span(line 237)看到:`)
  console.log(`    ${typeof extract === "string" ? extract : "(非字符串,Solid 会渲染成 [object Object])"}`)
}

describe("复现: dialog-repo-associate.tsx 提示乱码", () => {
  test("三个场景:空 body 错误 / 服务层错误(httpapi) / 服务层错误(legacy)", async () => {
    await using tmp = await tmpdir({ git: false, config: { formatter: false, lsp: false } })
    // 真实存在的中文目录(模拟用户选了含中文的本地文件夹)
    const cnDir = path.join(tmp.path, "产品研发部-项目A")
    await fs.mkdir(cnDir, { recursive: true })

    banner("场景 A: HttpApi 返回【空 body 的 4xx】(如 payload 解码失败等) — SDK 兜底消息")
    const sdkA = client("httpapi")
    // url 传非字符串触发服务端 schema 解码失败 → HttpApi 回空 body 400
    const a = await submitAndCatch(sdkA, cnDir, 123)
    show("httpapi", "空 body 400", a.thrown)
    // 修复断言:兜底消息中的 URL 已 percent 解码,目录名可读,不再是 %2F/%E4 转义串
    const msgA = dialogExtract(a.thrown)
    expect(msgA).toContain("产品研发部-项目A")
    expect(msgA).not.toContain("%2F")
    expect(msgA).toContain("(empty response body)")

    banner("场景 B: 服务层真实错误(git 不可用)— HttpApi 本机默认渠道(local)开启")
    const ghost = `${tmp.path}-不存在的目录`
    const b = await submitAndCatch(client("httpapi"), ghost, "git@github.com:foo/bar.git")
    show("httpapi", "服务层错误(声明过的 ApiInternalServerError)", b.thrown)

    banner("场景 C: 同样的服务层错误 — legacy Hono 后端(stable 渠道默认)")
    const c = await submitAndCatch(client("legacy"), ghost, "git@github.com:foo/bar.git")
    show("legacy", "服务层错误(NamedError 信封)", c.thrown)

    banner("场景 D: legacy zod 400(URL 格式不合法,前端校验被绕过时)")
    const d = await submitAndCatch(client("legacy"), tmp.path, "bad-scheme://x")
    show("legacy", "zod 400 校验错误", d.thrown)

    expect(a.thrown).toBeDefined()
    expect(b.thrown).toBeDefined()
    expect(c.thrown).toBeDefined()
    expect(d.thrown).toBeDefined()
    void Effect
    void Layer
    void ConfigProvider
  })
})
