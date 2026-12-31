import { expect, spyOn, test } from "bun:test"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { checkDesignPreview, designPreviewCandidate, getArtifactServeUrl, probeDesignPreview } from "./artifact-file-api"

test("会话预览标签页和文件面板生成相同的资源根，不暴露本地目录", () => {
  const sdk = "http://localhost:4096"
  const folder = "D2C_首页 示例"
  const path = folder + "/index.html"
  const file = "/project/.octo/ses_example/outputs/" + path
  const tab = designPreviewCandidate(file, sdk, "/project")!
  expect(tab).toBe(`${sdk}/artifact/d2c/session/ses_example/${encodeURIComponent(folder)}/index.html`)
  expect(designPreviewCandidate(file, sdk + "/", "/project/")).toBe(tab)
  expect(new URL("../assets/logo.svg", new URL("css/main.css", tab)).href).toBe(
    `${sdk}/artifact/d2c/session/ses_example/${encodeURIComponent(folder)}/assets/logo.svg`,
  )
})

test("项目工作区 D2C 页面使用工作区定位相对资源，文件面板无会话 ID 也能打开", () => {
  const sdk = "http://localhost:4096"
  const directory = "D:\\项目 A"
  const folder = "D2C_首页 (2)"
  const path = `output/${folder}/index.html`
  const tab = designPreviewCandidate(directory + "/" + path, sdk, directory)!
  expect(designPreviewCandidate(directory + "\\" + path.replaceAll("/", "\\"), sdk, directory)).toBe(tab)
  expect(new URL("assets/a.png", tab).href).toBe(
    `${sdk}/artifact/d2c/output/${base64Encode(directory)}/${encodeURIComponent(folder)}/assets/a.png`,
  )
  expect(designPreviewCandidate(directory + "/output/首页/index.html", sdk, directory)).toBe(
    `${sdk}/artifact/d2c/output/${base64Encode(directory)}/${encodeURIComponent('首页')}/index.html`,
  )
  for (const other of ["output/0123456789ab/首页-012345abcdef/index.html", "src/" + path, "output/" + path]) {
    expect(designPreviewCandidate(directory + "/" + other, sdk, directory)).toBeUndefined()
  }
})

test("同名 HTML 默认走普通入口，探测区分已导入、无标记和校验失败", async () => {
  const sdk = "http://localhost:4096"
  const path = "output/D2C_checkout/index.html"
  const url = designPreviewCandidate("/project/" + path, sdk, "/project")!
  const ordinary = getArtifactServeUrl(sdk, "/project", "", path, "project")
  expect(ordinary).toContain("/artifact/serve?")
  const fetcher = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ kind: "plain" }))
    .mockResolvedValueOnce(Response.json({ kind: "design" }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
  try {
    expect(await checkDesignPreview(url)).toBe("plain")
    expect(fetcher.mock.calls[0]?.[0]).toBe(url + "?check=1")
    expect(await checkDesignPreview(url)).toBe("design")
    expect(await checkDesignPreview(url)).toBe("blocked")
  } finally {
    fetcher.mockRestore()
  }
})

test("普通 HTML 保留 artifact/serve 入口", () => {
  const url = getArtifactServeUrl("http://localhost:4096", "/project", "ses_example", "outputs/a/index.html")
  expect(new URL(url).pathname).toBe("/artifact/serve")
  expect(new URL(url).searchParams.get("path")).toBe("outputs/a/index.html")
})

test("Web 探测只向当前服务发送认证头，页面及相对资源只携带短期票据", async () => {
  const server = { url: "https://server/base/", username: "guest", password: "private" }
  const url = designPreviewCandidate("/w/output/D2C_home/index.html", server.url, "/w")!
  const ticket = crypto.randomUUID()
  const fetcher = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ kind: "design", ticket }))
    .mockResolvedValueOnce(Response.json({ kind: "design", ticket: "//elsewhere" }))
  try {
    expect(await probeDesignPreview(url.replace("server/", "server.example/"), server)).toEqual({ kind: "blocked" })
    expect(fetcher).not.toHaveBeenCalled()
    const result = await probeDesignPreview(url, server)
    expect(fetcher.mock.calls[0]?.[0]).toBe(url + "?check=1")
    expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ redirect: "error", headers: { Authorization: "Basic " + btoa("guest:private") } })
    const root = server.url + "artifact/d2c/t/" + ticket + "/"
    expect(result).toEqual({ kind: "design", url: root + "index.html" })
    if (result.kind === "design") expect(new URL("js/script.mjs", result.url).href).toBe(root + "js/script.mjs")
    expect(await probeDesignPreview(url, server)).toEqual({ kind: "blocked" })
  } finally {
    fetcher.mockRestore()
  }
})

test("桌面导入页面和相对资源只使用校验后的独立地址，不能退回本机路径", async () => {
  const url = "local:///project/output/D2C_home/index.html"
  const ticket = crypto.randomUUID()
  const fetcher = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ kind: "design", ticket }))
    .mockResolvedValueOnce(Response.json({ kind: "design" }))
  try {
    const result = await probeDesignPreview(url, { url: "http://localhost", password: "private" })
    expect(fetcher.mock.calls[0]?.[1]?.headers).toBeUndefined()
    expect(result).toEqual({ kind: "design", url: `local://${ticket}.d2c/index.html` })
    if (result.kind === "design") expect(new URL("../other.png", result.url).href).toBe(`local://${ticket}.d2c/other.png`)
    expect(await probeDesignPreview(url)).toEqual({ kind: "blocked" })
  } finally {
    fetcher.mockRestore()
  }
})

test("截图不作为设计稿预览入口", () => {
  const path = "outputs/D2C_home/screenshot.png"
  const url = getArtifactServeUrl("http://localhost:4096", "/project", "ses_example", path)
  expect(new URL(url).pathname).toBe("/artifact/serve")
})
