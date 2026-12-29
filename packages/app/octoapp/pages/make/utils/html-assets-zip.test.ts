/**
 * createIndexHtmlZip（C2D 风格扁平 ZIP）纯逻辑测试。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/html-assets-zip.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import JSZip from "jszip"
import { createIndexHtmlZip } from "./html-assets-zip"

const encoder = new TextEncoder()

function fakeFs(files: Record<string, string>) {
  return (p: string) =>
    Promise.resolve(p in files ? (encoder.encode(files[p]).buffer as ArrayBuffer) : null)
}

async function loadZip(blob: Blob) {
  return await JSZip.loadAsync(await blob.arrayBuffer())
}

describe("createIndexHtmlZip（index.html 固定在根的扁平 ZIP）", () => {
  test("无 filePath：仅 index.html，内容用传入值", async () => {
    const blob = await createIndexHtmlZip({ htmlContent: "<html><body>hi</body></html>", htmlFilePath: "" })
    const zip = await loadZip(blob)
    expect(Object.keys(zip.files)).toEqual(["index.html"])
    expect(await zip.file("index.html")!.async("string")).toBe("<html><body>hi</body></html>")
  })

  test("CSS @import/url 二级引用 + ESM import 链全部收集，保留相对路径", async () => {
    const files: Record<string, string> = {
      "D:/site/html/main.css": `@import url(./sub.css);\nbody { background: url(bg.png); }`,
      "D:/site/html/sub.css": `.a { background: url(./deep.png); }`,
      "D:/site/html/bg.png": "png-bytes",
      "D:/site/html/deep.png": "deep-bytes",
      "D:/site/html/main.js": `import { a } from "./a.js";\nconsole.log(a)`,
      "D:/site/html/a.js": `export const a = 1`,
    }
    const blob = await createIndexHtmlZip({
      htmlContent:
        '<html><head><link rel="stylesheet" href="./main.css"></head><body><script type="module" src="./main.js"></script></body></html>',
      htmlFilePath: "D:/site/html/page.html",
      readFileBuffer: fakeFs(files),
    })
    const zip = await loadZip(blob)
    expect(Object.keys(zip.files).sort()).toEqual(
      ["index.html", "main.css", "sub.css", "bg.png", "deep.png", "main.js", "a.js"].sort(),
    )
    expect(await zip.file("index.html")!.async("string")).toContain("./main.css")
  })

  test("跨父级（..）引用被丢弃（C2D 视图约定：入口在根，无法承载子目录结构）", async () => {
    const files: Record<string, string> = {
      "D:/site/outside/img.png": "outside-bytes",
      "D:/site/html/inside.png": "inside-bytes",
    }
    const blob = await createIndexHtmlZip({
      htmlContent: '<html><body><img src="../outside/img.png"><img src="./inside.png"></body></html>',
      htmlFilePath: "D:/site/html/page.html",
      readFileBuffer: fakeFs(files),
    })
    const zip = await loadZip(blob)
    expect(Object.keys(zip.files).sort()).toEqual(["index.html", "inside.png"])
  })

  test("htmlDir 内名为 index.html 的引用文件与入口自身被排除（撞名保护）", async () => {
    const files: Record<string, string> = {
      "D:/site/html/index.html": "referenced-index",
      "D:/site/html/page.html": "self",
      "D:/site/html/other.png": "ok",
    }
    const blob = await createIndexHtmlZip({
      htmlContent: '<html><body><a href="./index.html">nav</a><a href="./page.html">self</a><img src="./other.png"></body></html>',
      htmlFilePath: "D:/site/html/page.html",
      readFileBuffer: fakeFs(files),
    })
    const zip = await loadZip(blob)
    expect(Object.keys(zip.files).sort()).toEqual(["index.html", "other.png"])
    // 入口内容必须是传入值，不能被盘上同名引用文件覆盖
    expect(await zip.file("index.html")!.async("string")).toContain('<a href="./index.html">nav</a>')
  })

  test("传入内容为权威内容（盘上同名旧文件不回填——同名再生成场景）", async () => {
    const files: Record<string, string> = {
      "D:/site/html/page.html": "OLD DISK CONTENT",
    }
    const blob = await createIndexHtmlZip({
      htmlContent: "NEW GENERATED CONTENT",
      htmlFilePath: "D:/site/html/page.html",
      readFileBuffer: fakeFs(files),
    })
    const zip = await loadZip(blob)
    expect(await zip.file("index.html")!.async("string")).toBe("NEW GENERATED CONTENT")
  })

  test("importmap 映射的本地模块被打包", async () => {
    const files: Record<string, string> = {
      "D:/site/html/vue.esm.js": `export default 1`,
    }
    const blob = await createIndexHtmlZip({
      htmlContent:
        '<html><head><script type="importmap">{"imports":{"vue":"./vue.esm.js"}}</script></head><body></body></html>',
      htmlFilePath: "D:/site/html/page.html",
      readFileBuffer: fakeFs(files),
    })
    const zip = await loadZip(blob)
    expect(Object.keys(zip.files).sort()).toEqual(["index.html", "vue.esm.js"])
  })

  test("运行时加载入口（loadModule 字面量路径）的整棵资源子树被收集", async () => {
    // vue3-sfc-loader 场景：入口 js 经 loadModule 运行时加载（对静态 import 正则不可见），
    // 其内 import 的 svg 依赖该入口可见后才能被 BFS 收集
    const files: Record<string, string> = {
      "D:/site/html/app.js": `import aa from './aa.svg';\nconsole.log(aa)`,
      "D:/site/html/aa.svg": "svg-bytes",
    }
    const blob = await createIndexHtmlZip({
      htmlContent:
        '<html><body><script type="module">const { loadModule } = window.vue3SfcLoader; loadModule("./app.js", options)</script></body></html>',
      htmlFilePath: "D:/site/html/page.html",
      readFileBuffer: fakeFs(files),
    })
    const zip = await loadZip(blob)
    expect(Object.keys(zip.files).sort()).toEqual(["index.html", "app.js", "aa.svg"].sort())
  })
})
