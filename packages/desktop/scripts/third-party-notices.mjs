// Generate the packaged runtime dependency inventory for THIRD_PARTY_NOTICES.
//
// Scans the staged DSH closure (`packages/desktop/runtime/dsh/node_modules/.pnpm`)
// and writes one row per unique package with its declared license. The output is
// committed so a release review can read the exact inventory without installing
// anything.
//
// Usage (from packages/desktop, after scripts/stage-runtime-resources.ts):
//   node scripts/third-party-notices.mjs [--root <dir>] [--out <file>]
import { readFileSync, readdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const argv = process.argv.slice(2)
const flag = (name) => {
  const index = argv.indexOf(name)
  return index === -1 ? undefined : path.resolve(argv[index + 1])
}

const store = flag("--root") ?? path.join(desktop, "runtime", "dsh", "node_modules", ".pnpm")
const out = flag("--out") ?? path.join(desktop, "..", "..", "docs", "goal", "deepseek-harness-migration", "THIRD_PARTY_PACKAGES.md")

const licenseOf = (manifest) => {
  const declared = manifest.license ?? manifest.licenses?.[0]?.type
  return typeof declared === "object" ? declared?.type ?? "UNKNOWN" : declared ?? "UNKNOWN"
}

const packages = new Map()
for (const entry of readdirSync(store)) {
  for (const scope of ["node_modules", "node_modules/@*"]) {
    const base = path.join(store, entry, scope)
    let names
    try {
      names = readdirSync(base)
    } catch {
      continue
    }
    for (const name of names) {
      // A scoped directory contains package directories one level down.
      const dirs = name.startsWith("@") ? readdirSync(path.join(base, name)).map((n) => path.join(base, name, n)) : [path.join(base, name)]
      for (const dir of dirs) {
        let manifest
        try {
          manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"))
        } catch {
          continue
        }
        if (!manifest.name || !manifest.version) continue
        packages.set(`${manifest.name}@${manifest.version}`, licenseOf(manifest))
      }
    }
  }
}

const rows = [...packages.entries()].sort(([a], [b]) => a.localeCompare(b))
const counts = new Map()
for (const [, license] of rows) counts.set(license, (counts.get(license) ?? 0) + 1)
const summary = [...counts.entries()].sort((a, b) => b[1] - a[1])

writeFileSync(
  out,
  [
    "# 随包运行时第三方依赖清单（生成物）",
    "",
    "本文件由 `packages/desktop/scripts/third-party-notices.mjs` 从暂存的 DSH 运行时闭包生成，请勿手工编辑。",
    "许可证以各包 `package.json` 的 `license` 字段为准；`UNKNOWN` 需要人工核对。",
    "",
    `- 包数量：**${rows.length}**`,
    `- 生成时间：${new Date().toISOString()}`,
    `- 源目录：\`${store}\``,
    "",
    "## 汇总",
    "",
    "| 许可证 | 包数 |",
    "|---|---|",
    ...summary.map(([license, count]) => `| ${license} | ${count} |`),
    "",
    "## 清单",
    "",
    "| 包 | 许可证 |",
    "|---|---|",
    ...rows.map(([name, license]) => `| ${name} | ${license} |`),
    "",
  ].join("\n"),
)
console.log(JSON.stringify({ packages: rows.length, licenses: Object.fromEntries(summary), out }))
