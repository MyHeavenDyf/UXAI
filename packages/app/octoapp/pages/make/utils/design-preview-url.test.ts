import { expect, test } from "bun:test"
import { getArtifactServeUrl } from "./artifact-file-api"
import { resolveMediaUrl } from "../components/result-viewer/media-url"

test("预览标签页和文件面板生成相同的资源根，不暴露本地目录", () => {
  const sdk = "http://localhost:4096"
  const folder = "首页 示例-012345abcdef"
  const path = folder + "/index.html"
  const tab = getArtifactServeUrl(sdk, "/project", "ses_example", "outputs/" + path)
  const pane = getArtifactServeUrl(sdk, "/project", "ses_example", path)
  expect(pane).toBe(tab)
  expect(tab).toBe(`${sdk}/artifact/d2c/session/ses_example/${encodeURIComponent(folder)}/index.html`)
  expect(getArtifactServeUrl(sdk + "/", "/project", "", ".octo/ses_example/outputs/" + path, "project")).toBe(tab)
  const project = getArtifactServeUrl(sdk, "/project", "", "output/0123456789ab/" + path, "project")
  expect(new URL("../assets/logo.svg", new URL("css/main.css", project)).href)
    .toBe(`${sdk}/artifact/d2c/project/0123456789ab/${encodeURIComponent(folder)}/assets/logo.svg`)
})

test("普通 HTML 保留 artifact/serve 入口", () => {
  const url = getArtifactServeUrl("http://localhost:4096", "/project", "ses_example", "outputs/a/index.html")
  expect(new URL(url).pathname).toBe("/artifact/serve")
  expect(new URL(url).searchParams.get("path")).toBe("outputs/a/index.html")
})

test("Web 截图在会话和项目目录使用受限预览地址，其他图片保持原行为", () => {
  const sdk = "http://localhost:4096"
  const path = "home-012345abcdef/screenshot.png"
  expect(resolveMediaUrl(`/app/.octo/ses_example/outputs/${path}`, 2, sdk, "/app"))
    .toBe(`${sdk}/artifact/d2c/session/ses_example/${path}?v=2`)
  expect(resolveMediaUrl(`C:/app/output/0123456789ab/${path}`, 3, sdk, "C:/app"))
    .toBe(`${sdk}/artifact/d2c/project/0123456789ab/${path}?v=3`)
  expect(resolveMediaUrl("/app/screenshot.png", 1, sdk, "/app")).toBe(resolveMediaUrl("/app/screenshot.png", 1))
  expect(resolveMediaUrl(`/other/.octo/ses_example/outputs/${path}`, 4, sdk, "/app")).toStartWith("local:///")
})
