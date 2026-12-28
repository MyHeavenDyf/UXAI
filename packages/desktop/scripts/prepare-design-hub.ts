#!/usr/bin/env bun
// 把桌面端内置的 ICT Design Hub 运行时同步到 resources/design-hub，并确保其
// 最小运行时依赖（express / multer / adm-zip）已安装。生成目录不对应源码，
// 由 predev / prebuild 自动刷新；electron-builder 通过 extraResources 放入安装包。
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const srcDir = join(desktopDir, "design-hub")
const outDir = join(desktopDir, "resources", "design-hub")
const lockHash = createHash("sha256").update(readFileSync(join(srcDir, "package-lock.json"))).digest("hex")
const marker = join(outDir, "node_modules", ".design-hub-lock")

if (!existsSync(join(srcDir, "server.js"))) {
  throw new Error(`design-hub source not found: ${srcDir}`)
}

mkdirSync(outDir, { recursive: true })
for (const entry of readdirSync(srcDir)) {
  if (entry === "node_modules") continue
  const target = join(outDir, entry)
  rmSync(target, { recursive: true, force: true })
  cpSync(join(srcDir, entry), target, { recursive: true })
}

const modules = ["express", "multer", "adm-zip"]
const installed = modules.every((name) => existsSync(join(outDir, "node_modules", name, "package.json")))
const markerHash = existsSync(marker) ? readFileSync(marker, "utf8").trim() : ""
if (!installed || markerHash !== lockHash) {
  rmSync(join(outDir, "node_modules"), { recursive: true, force: true })
  const result = spawnSync(
    "npm",
    ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"],
    { cwd: outDir, stdio: "inherit", env: process.env },
  )
  if (result.status !== 0) {
    throw new Error("npm ci failed for design-hub runtime dependencies")
  }
  writeFileSync(marker, lockHash + "\n")
}

console.log(`Prepared design-hub runtime at ${outDir}`)
