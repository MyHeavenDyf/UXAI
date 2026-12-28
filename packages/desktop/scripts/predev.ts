import { $ } from "bun"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { cacheMarkerFor, isStale, writeCacheManifest } from "./predev-stale"

// macOS 打开自定义协议时的系统确认框显示的是注册协议的 app bundle 名称。
// 开发态跑的是 Electron.app(CFBundleDisplayName = "Electron"),导致分享页点
// 「在 Octo Agent 内继续」时系统弹框显示「打开 Electron」。这里把开发态 bundle
// 名改成「Octo Agent」,使弹框显示「打开 Octo Agent」。node_modules 重装后 predev 会重跑。
if (process.platform === "darwin") {
  const electronPath = (await import("electron")).default
  const plist = join(dirname(electronPath), "../Info.plist")
  if (existsSync(plist)) {
    await $`plutil -replace CFBundleDisplayName -string "Octo Agent" ${plist}`
    await $`plutil -replace CFBundleName -string "Octo Agent" ${plist}`
    // macOS TCC only prompts for Desktop/Documents/Downloads access when the
    // app declares why it needs it. Without these keys the access is denied
    // silently, and every child process (including the DSH Node runtime) fails
    // with `process.cwd failed ... uv_cwd EPERM` for workspaces in those folders.
    await $`plutil -replace NSDesktopFolderUsageDescription -string "需要访问桌面上的工作区文件" ${plist}`
    await $`plutil -replace NSDocumentsFolderUsageDescription -string "需要访问文稿中的工作区文件" ${plist}`
    await $`plutil -replace NSDownloadsFolderUsageDescription -string "需要访问下载文件夹中的工作区文件" ${plist}`
  }
}

/**
 * The three steps below used to run unconditionally on every `bun run dev:desktop`,
 * even though their outputs almost never change between two starts: the sidecar
 * bundle alone is a 26MB build of 600+ TypeScript files. Rebuilding only when an
 * input is newer than the output keeps a cold start from paying for it.
 * Set OCTO_PREDEV_FORCE=1 to rebuild everything regardless.
 *
 * Icons additionally need a channel-aware cache (任务书 M9-28): `resources/icons` is shared by all
 * channels while the input is `icons/<channel>`, so after a dev run the output is newer than
 * beta/prod sources and they keep dev icons. `isStale` therefore also requires the manifest next
 * to the output to record the *current* channel (and input list) — see ./predev-stale.ts.
 */
const force = process.env.OCTO_PREDEV_FORCE === "1"
const stale = (output: string, inputs: string[]) => isStale(output, inputs, { force })

const channel = process.env.OCTO_CHANNEL ?? "dev"

const iconsOutput = "resources/icons"
const iconsInputs = [`icons/${channel}`]
const iconsMarker = cacheMarkerFor(iconsOutput)
if (isStale(iconsOutput, iconsInputs, { force, channel, marker: iconsMarker })) {
  await $`bun ./scripts/copy-icons.ts ${channel}`
  // copy-icons 会 rm -rf 输出目录,所以 manifest 只能在它之后写。
  writeCacheManifest(iconsMarker, { channel, inputs: iconsInputs })
} else {
  console.log(`[predev] icons up to date (${channel})`)
}

// generate.ts 还读 api.json(模型快照的唯一数据源),所以它也算输入。
if (
  stale("../opencode/dist/node/node.js", [
    "../opencode/src",
    "../opencode/script",
    "../opencode/migration",
    "../opencode/api.json",
    "../opencode/package.json",
  ])
) {
  await $`cd ../opencode && bun script/build-node.ts`
} else {
  console.log("[predev] opencode node bundle up to date")
}

if (
  stale("resources/plugin-sdk/seed-manifest.json", [
    "../plugin/src",
    "../plugin/package.json",
    "../opencode/package.json",
  ])
) {
  await $`bun ./scripts/prepare-plugin-sdk.ts`
} else {
  console.log("[predev] plugin SDK seed up to date")
}
