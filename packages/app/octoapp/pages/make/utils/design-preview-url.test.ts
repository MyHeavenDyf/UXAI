import { expect, test } from "bun:test"
import { base64Encode } from "@opencode-ai/core/util/encode"
import { getArtifactServeUrl } from "./artifact-file-api"

test("会话预览标签页和文件面板生成相同的资源根，不暴露本地目录", () => {
  const sdk = "http://localhost:4096"
  const folder = "D2C_首页 示例"
  const path = folder + "/index.html"
  const tab = getArtifactServeUrl(sdk, "/project", "ses_example", "outputs/" + path)
  const pane = getArtifactServeUrl(sdk, "/project", "ses_example", path)
  expect(pane).toBe(tab)
  expect(tab).toBe(`${sdk}/artifact/d2c/session/ses_example/${encodeURIComponent(folder)}/index.html`)
  expect(getArtifactServeUrl(sdk + "/", "/project", "", ".octo/ses_example/outputs/" + path, "project")).toBe(tab)
  expect(new URL("../assets/logo.svg", new URL("css/main.css", tab)).href).toBe(
    `${sdk}/artifact/d2c/session/ses_example/${encodeURIComponent(folder)}/assets/logo.svg`,
  )
})

test("项目工作区 D2C 页面使用工作区定位相对资源，文件面板无会话 ID 也能打开", () => {
  const sdk = "http://localhost:4096"
  const directory = "D:\\项目 A"
  const folder = "D2C_首页 (2)"
  const path = `output/${folder}/index.html`
  const tab = getArtifactServeUrl(sdk, directory, "ses_example", path, "project")
  expect(getArtifactServeUrl(sdk, directory, "", path.replaceAll("/", "\\"), "project")).toBe(tab)
  expect(new URL("assets/a.png", tab).href).toBe(
    `${sdk}/artifact/d2c/output/${base64Encode(directory)}/${encodeURIComponent(folder)}/assets/a.png`,
  )
  for (const other of ["output/首页/index.html", "output/0123456789ab/首页-012345abcdef/index.html", "src/" + path, "output/" + path]) {
    expect(getArtifactServeUrl(sdk, directory, "", other, "project")).toContain("/artifact/serve?")
  }
})

test("普通 HTML 保留 artifact/serve 入口", () => {
  const url = getArtifactServeUrl("http://localhost:4096", "/project", "ses_example", "outputs/a/index.html")
  expect(new URL(url).pathname).toBe("/artifact/serve")
  expect(new URL(url).searchParams.get("path")).toBe("outputs/a/index.html")
})

test("截图不作为设计稿预览入口", () => {
  const path = "outputs/D2C_home/screenshot.png"
  const url = getArtifactServeUrl("http://localhost:4096", "/project", "ses_example", path)
  expect(new URL(url).pathname).toBe("/artifact/serve")
})
