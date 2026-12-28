import { expect, test } from "bun:test"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { copyReportBundle } from "@/schedule/insight-assets"
import { tmpdir } from "../fixture/fixture"

test("report bundles preserve relative assets, nested CSS and JS without collecting unrelated files", async () => {
  await using tmp = await tmpdir()
  const outputs = path.join(tmp.path, "outputs")
  const source = path.join(tmp.path, "report.html")
  await mkdir(outputs)
  await mkdir(path.join(tmp.path, "styles"))
  await mkdir(path.join(tmp.path, "images"))
  await writeFile(
    source,
    [
      '<link rel="stylesheet" href="styles/theme.css?v=1">',
      '<img src="./images/plot%201.png#chart"><a href="other.png">previous</a>',
      '<source srcset="images/icon.png 1x,images/icon2.png 2x">',
      "<style>body {background:url(./images/inline.png)}</style>",
      '<script type="module">import "./view.js"</script>',
      '<!-- <img src="missing.png"> -->',
    ].join("\n"),
  )
  await writeFile(path.join(tmp.path, "styles/theme.css"), '@import "base.css";')
  await writeFile(path.join(tmp.path, "styles/base.css"), 'body{background:url("../images/bg.png")}')
  await writeFile(path.join(tmp.path, "images/plot 1.png"), "plot")
  await writeFile(path.join(tmp.path, "images/bg.png"), "background")
  for (const name of ["icon.png", "icon2.png", "inline.png"]) await writeFile(path.join(tmp.path, "images", name), name)
  await writeFile(path.join(tmp.path, "other.png"), "old")
  await writeFile(path.join(tmp.path, "view.js"), 'import "./chart.js"')
  await writeFile(path.join(tmp.path, "chart.js"), 'import "./view.js"')
  const entry = await copyReportBundle(source, outputs, "report")
  if (!entry) throw new Error("missing report copy")
  const folder = path.dirname(entry)
  expect(path.dirname(folder)).toBe(outputs)
  expect(await readFile(entry, "utf8")).toEqual(await readFile(source, "utf8"))
  expect((await readdir(folder)).sort()).toEqual(["chart.js", "images", "report.html", "styles", "view.js"])
  expect(await readFile(path.join(folder, "images/plot 1.png"), "utf8")).toBe("plot")
  expect(await readFile(path.join(folder, "images/bg.png"), "utf8")).toBe("background")
  expect((await readdir(path.join(folder, "images"))).sort()).toEqual([
    "bg.png",
    "icon.png",
    "icon2.png",
    "inline.png",
    "plot 1.png",
  ])
})

test("Markdown images stay with the report and references outside its directory prevent relocation", async () => {
  await using tmp = await tmpdir()
  const outputs = path.join(tmp.path, "outputs")
  const folder = path.join(tmp.path, "reports")
  await mkdir(outputs)
  await mkdir(folder)
  const source = path.join(folder, "daily.md")
  await writeFile(path.join(tmp.path, "private.png"), "private")
  await writeFile(source, "![chart](../private.png)")
  await expect(copyReportBundle(source, outputs, "daily")).rejects.toThrow()
  expect(await readdir(outputs)).toEqual([])
  await writeFile(source, "![chart](chart.png)")
  await writeFile(path.join(folder, "chart.png"), "chart")
  const entry = await copyReportBundle(source, outputs, "daily")
  if (!entry) throw new Error("missing markdown copy")
  expect(await readFile(path.join(path.dirname(entry), "chart.png"), "utf8")).toBe("chart")
})
