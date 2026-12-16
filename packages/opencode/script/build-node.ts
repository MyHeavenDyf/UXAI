#!/usr/bin/env bun

import { Script } from "@opencode-ai/script"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const dir = path.resolve(__dirname, "..")

process.chdir(dir)

await import("./generate.ts")

// Load migrations from migration directories
const migrationDirs = (
  await fs.promises.readdir(path.join(dir, "migration"), {
    withFileTypes: true,
  })
)
  .filter((entry) => entry.isDirectory() && /^\d{4}\d{2}\d{2}\d{2}\d{2}\d{2}/.test(entry.name))
  .map((entry) => entry.name)
  .sort()

const migrations = await Promise.all(
  migrationDirs.map(async (name) => {
    const file = path.join(dir, "migration", name, "migration.sql")
    const sql = await Bun.file(file).text()
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(name)
    const timestamp = match
      ? Date.UTC(
          Number(match[1]),
          Number(match[2]) - 1,
          Number(match[3]),
          Number(match[4]),
          Number(match[5]),
          Number(match[6]),
        )
      : 0
    return { sql, timestamp, name }
  }),
)
console.log(`Loaded ${migrations.length} migrations`)

// Generate skills.json from built-in skills
const skillsDir = path.join(dir, "src", "agent", "skills")
const skillEntries: Record<string, { description: string; import: boolean; type: string }> = {}
if (fs.existsSync(skillsDir)) {
  const skillFiles = fs.globSync("**/SKILL.md", { cwd: skillsDir })
  for (const relPath of skillFiles) {
    const fullPath = path.join(skillsDir, relPath)
    const content = fs.readFileSync(fullPath, "utf-8")
    const dirName = path.basename(path.dirname(fullPath))
    const descMatch = content.match(/^---\s*\n.*?description:\s*(.+?)\s*\n.*?---/s)
    const agentName = relPath.split(/[/\\]/)[0] // e.g. "octo_insight"
    skillEntries[dirName] = {
      description: descMatch ? descMatch[1] : "",
      import: false,
      type: agentName,
    }
  }
}
const skillsJsonPath = path.join(dir, "dist", "node", "skills.json")
fs.mkdirSync(path.dirname(skillsJsonPath), { recursive: true })
fs.writeFileSync(skillsJsonPath, JSON.stringify(skillEntries, null, 2))
console.log(`Generated skills.json with ${Object.keys(skillEntries).length} skills`)

// Copy built-in skills to dist/node/skill/ (flattened structure)
const distSkillDir = path.join(dir, "dist", "node", "skill")
fs.mkdirSync(distSkillDir, { recursive: true })
// 兼容旧构建：移除曾作为技能复制的 XLSX 规则，仅清理生成目录，不触及用户技能。
fs.rmSync(path.join(distSkillDir, "spreadsheets"), { recursive: true, force: true })
if (fs.existsSync(skillsDir)) {
  const skillFiles = fs.globSync("**/SKILL.md", { cwd: skillsDir })
  for (const relPath of skillFiles) {
    const skillSourceDir = path.dirname(path.join(skillsDir, relPath))
    const skillName = path.basename(skillSourceDir)
    const destDir = path.join(distSkillDir, skillName)
    fs.cpSync(skillSourceDir, destDir, { recursive: true, force: true })
  }
  console.log(`Copied built-in skills to ${distSkillDir}`)
}

// 将设计系统原型复制到 dist/node/prototype/，供 electron-builder 打包和 deployProtoTools 部署
const protoToolDir = path.join(dir, "src", "tool", "proto_tool")
const distNodeDir = path.join(dir, "dist", "node")
const prototypeSrc = path.join(protoToolDir, "prototype")
if (fs.existsSync(prototypeSrc)) {
  const prototypeDest = path.join(distNodeDir, "prototype")
  fs.cpSync(prototypeSrc, prototypeDest, { recursive: true })
  console.log(`Copied prototype/ to ${prototypeDest}`)
}

// DSH plugins: the packaged desktop sidecar cannot see the monorepo layout, so
// the plugin packages are copied next to the server bundle and referenced with
// OPENCODE_RUNTIME_PLUGIN_ROOT (see packages/desktop/src/main/runtime-env.ts).
const runtimePlugins = [
  "octo-runtime",
  "octo-model-bridge",
  "octo-tool-bridge",
  "octo-mcp-bridge",
  "octo-agent-presets",
  "octo-task-bridge",
  "octo-agent-persona",
  "octo-agent-tools",
]
const runtimePluginsDest = path.join(distNodeDir, "runtime-plugins")
fs.rmSync(runtimePluginsDest, { recursive: true, force: true })
for (const name of runtimePlugins) {
  const source = path.join(dir, "..", name)
  if (!fs.existsSync(path.join(source, "index.js"))) {
    // A missing plugin would ship a runtime that cannot talk to the host.
    throw new Error(`build-node: runtime plugin "${name}" is missing at ${source}`)
  }
  fs.cpSync(source, path.join(runtimePluginsDest, name), { recursive: true })
}
console.log(`Copied DSH plugins to ${runtimePluginsDest}`)

// 将 resourceLibraryScript 复制到 dist/node/scripts/，供 deployResourceLibraryScripts 部署
const resourceLibrarySrc = path.join(dir, "src", "scripts", "resourceLibraryScript")
if (fs.existsSync(resourceLibrarySrc)) {
  const resourceLibraryDest = path.join(distNodeDir, "scripts", "resourceLibraryScript")
  fs.mkdirSync(path.dirname(resourceLibraryDest), { recursive: true })
  fs.cpSync(resourceLibrarySrc, resourceLibraryDest, { recursive: true })
  console.log(`Copied resourceLibraryScript/ to ${resourceLibraryDest}`)
}

await Bun.build({
  target: "node",
  entrypoints: ["./src/node.ts"],
  outdir: "./dist/node",
  format: "esm",
  sourcemap: "linked",
  external: ["jsonc-parser", "@lydell/node-pty"],
  define: {
    OCTO_MIGRATIONS: JSON.stringify(migrations),
    OCTO_CHANNEL: `'${Script.channel}'`,
  },
  files: {
    "opencode-web-ui.gen.ts": "",
  },
})

console.log("Build complete")
