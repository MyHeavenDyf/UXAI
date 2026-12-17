import { $ } from "bun"
import { existsSync, readdirSync, statSync } from "node:fs"
import { dirname, join } from "node:path"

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
  }
}

/** Newest mtime under `path` (file or directory, recursive); 0 when it does not exist. */
function newest(path: string) {
  if (!existsSync(path)) return 0
  const info = statSync(path)
  if (info.isFile()) return info.mtimeMs
  return readdirSync(path, { withFileTypes: true }).reduce(
    (latest, entry) => Math.max(latest, newest(join(path, entry.name))),
    0,
  )
}

/**
 * The three steps below used to run unconditionally on every `bun run dev:desktop`,
 * even though their outputs almost never change between two starts: the sidecar
 * bundle alone is a 26MB build of 600+ TypeScript files. Rebuilding only when an
 * input is newer than the output keeps a cold start from paying for it.
 * Set OCTO_PREDEV_FORCE=1 to rebuild everything regardless.
 */
const stale = (output: string, inputs: string[]) =>
  process.env.OCTO_PREDEV_FORCE === "1" ||
  newest(output) === 0 ||
  inputs.some((input) => newest(input) > newest(output))

const channel = process.env.OCTO_CHANNEL ?? "dev"

if (stale("resources/icons", [`icons/${channel}`])) {
  await $`bun ./scripts/copy-icons.ts ${channel}`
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
