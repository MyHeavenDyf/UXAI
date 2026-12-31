import path from "node:path"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { cpus, tmpdir } from "node:os"
import { baseline, manifest } from "./baseline"
import { executors, selectors } from "./variants"
import { recordBlocked } from "./report"
import { buildSummary, renderMarkdown, type RunInfo, type RunRecord, type Suite } from "./summary"

const flags = process.argv.slice(2).filter((arg) => arg.startsWith("--"))
const only = flags.filter((flag) => flag.startsWith("--only=")).map((flag) => flag.slice("--only=".length))
const options = ["--require-clean", "--m3"]
const unknown = flags.filter((flag) => !options.includes(flag) && !flag.startsWith("--only=") && !selectors[flag])
const unknownOnly = only.filter((id) => !executors.some((executor) => executor.id === id))
if (unknown.length || unknownOnly.length) {
  console.error(
    `未知参数：${[...unknown, ...unknownOnly].join(", ")}\n用法：bun ./e2e/octo/run.ts [${Object.keys(selectors).join(" ")}] [--only=<执行器 ID>] ${options.join(" ")}`,
  )
  process.exit(2)
}
const requireClean = flags.includes("--require-clean")
const selected = flags.flatMap((flag) => selectors[flag] ?? [])
const scope = only.length ? only : selected.length ? selected : ["browser:H01"]
const id = randomUUID()
if (Bun.version !== baseline.bun) throw new Error("Bun must be " + baseline.bun)
const platform = process.platform + "-" + process.arch
if (platform !== baseline.platform) throw new Error("This baseline is for " + baseline.platform)

const dir = "e2e/test-results/octo-" + id
mkdirSync(dir, { recursive: true })
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const chromeBin = process.env.OCTO_CHROME_BIN || (existsSync(chrome) ? chrome : undefined)
const node = process.env.OCTO_NODE_BIN || path.resolve("../desktop/runtime/node/bin/node")
const dsh = process.env.OCTO_DSH_BIN || path.resolve("../desktop/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
const sdk = process.env.OPENCODE_PLUGIN_SDK_DIR || path.resolve("../desktop/resources/plugin-sdk")
const packaged = path.resolve("../desktop/dist/m2-local/mac/Octo Agent Dev.app/Contents/MacOS/Octo Agent Dev")
const version = (file: string) => (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version
const nodeVersion = execFileSync(node, ["-p", "process.versions.node"], { encoding: "utf8" }).trim()
const dshVersion = version(path.resolve(dsh, "../../package.json"))
if (nodeVersion !== baseline.node) throw new Error(`Node must be ${baseline.node}, staged runtime is ${nodeVersion}`)
if (dshVersion !== baseline.dsh) throw new Error(`DSH must be ${baseline.dsh}, staged runtime is ${dshVersion}`)

const startedAt = new Date().toISOString()
const head = (await Bun.$`git rev-parse HEAD`.text()).trim()
const branch = (await Bun.$`git rev-parse --abbrev-ref HEAD`.text()).trim()
const dirtyFiles = (await Bun.$`git status --porcelain=v1`.text())
  .trim()
  .split("\n")
  .filter(Boolean)
const baselineAncestor = Bun.spawnSync(["git", "merge-base", "--is-ancestor", baseline.candidate, head]).exitCode === 0
console.log("evidence", dir, scope.join(", "), head, dirtyFiles.length ? `dirty(${dirtyFiles.length})` : "clean")

const precondition = (kind: "browser" | "packaged") => {
  const required = kind === "packaged" ? [packaged] : [node, dsh, path.join(sdk, "plugin", "package.json"), chromeBin ?? chrome]
  const missing = required.filter((file) => !existsSync(file))
  return missing.length ? `缺少运行前置：${missing.join(", ")}` : null
}

const runs: RunRecord[] = []
// Every executor runs even when an earlier one failed: a complete picture of what passed,
// failed and was not run matters more than stopping early, and teardown kills leftovers.
for (const executorId of scope) {
  const executor = executors.find((item) => item.id === executorId)!
  const from = new Date().toISOString()
  const blocked = precondition(executor.kind)
  if (blocked) {
    await recordBlocked(dir, executor.id, blocked, head)
    runs.push({ executor: executor.id, command: executor.command, exitCode: null, startedAt: from, endedAt: new Date().toISOString(), reason: blocked })
    console.log(executor.id, "blocked:", blocked)
    continue
  }
  console.log(executor.id, "→", dir + "/" + executor.case)
  const result = Bun.spawnSync(
    [node, "node_modules/@playwright/test/cli.js", "test", "-c", "e2e/octo/playwright.config.ts", executor.file],
    {
      env: {
        ...process.env,
        OCTO_NODE_BIN: node,
        OCTO_DSH_BIN: dsh,
        OPENCODE_PLUGIN_SDK_DIR: sdk,
        OCTO_RUN_ID: id,
        OCTO_CASE: executor.case,
        OCTO_EXECUTOR: executor.id,
        OCTO_HEAD: head,
        OCTO_BUN_BIN: process.env.OCTO_BUN_BIN || process.execPath,
        OCTO_CHROME_BIN: chromeBin,
        ...executor.env,
      },
      stdout: "inherit",
      stderr: "inherit",
    },
  )
  runs.push({ executor: executor.id, command: executor.command, exitCode: result.exitCode, startedAt: from, endedAt: new Date().toISOString(), reason: null })
}

// M3: install the local package into a throw-away directory outside the repository and run the
// acceptance against that copy. It is a procedure, not a Manifest variant, so it is reported as a suite.
const suites: Suite[] = []
if (flags.includes("--m3")) {
  const command = "bun ./e2e/octo/run.ts --m3"
  const dmg = path.resolve("../desktop/dist/octo-desktop-mac-x64.dmg")
  if (!existsSync(dmg)) {
    suites.push({ name: "M3 本机安装包验收", command, exitCode: null, junit: "", counts: { total: 0, passed: 0, failed: 0, skipped: 0 }, reason: `缺少安装包：${dmg}` })
  } else {
    const temp = mkdtempSync(path.join(tmpdir(), "octo-m3-"))
    try {
      const size = statSync(dmg).size
      const sha256 = execFileSync("shasum", ["-a", "256", dmg], { encoding: "utf8" }).split(/\s+/)[0]!
      const mount = path.join(temp, "mnt")
      mkdirSync(mount, { recursive: true })
      execFileSync("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mount, dmg], { encoding: "utf8" })
      const bundle = readdirSync(mount).find((name) => name.endsWith(".app"))
      if (!bundle) throw new Error(`安装包内没有 .app：${dmg}`)
      try {
        execFileSync("ditto", [path.join(mount, bundle), path.join(temp, bundle)])
      } finally {
        execFileSync("hdiutil", ["detach", mount], { encoding: "utf8" })
      }
      console.log("M3 installed", path.join(temp, bundle), size, sha256)
      const result = Bun.spawnSync(
        [node, "node_modules/@playwright/test/cli.js", "test", "-c", "e2e/octo/playwright.config.ts", "m3.installer.ts"],
        {
          env: {
            ...process.env,
            OCTO_NODE_BIN: node,
            OCTO_RUN_ID: id,
            OCTO_CASE: "M3",
            OCTO_EXECUTOR: "packaged:M3",
            OCTO_HEAD: head,
            OCTO_M3_APP: path.join(temp, bundle, "Contents/MacOS", bundle.replace(/\.app$/, "")),
            OCTO_M3_INSTALLER: dmg,
            OCTO_M3_INSTALLER_SHA256: sha256,
            OCTO_M3_INSTALLER_SIZE: String(size),
          },
          stdout: "inherit",
          stderr: "inherit",
        },
      )
      const evidence = [...new Bun.Glob("packaged-M3/**/m3.json").scanSync({ cwd: dir })][0]
      const steps = evidence
        ? ((JSON.parse(readFileSync(path.join(dir, evidence), "utf8")) as { steps?: { status: string }[] }).steps ?? [])
        : []
      suites.push({
        name: "M3 本机安装包验收",
        command,
        exitCode: result.exitCode,
        junit: "packaged-M3/junit.xml",
        counts: {
          total: steps.length,
          passed: steps.filter((step) => step.status === "passed").length,
          failed: steps.filter((step) => step.status === "failed").length,
          skipped: steps.filter((step) => step.status === "not_run").length,
        },
        evidence: evidence ? [evidence] : [],
      })
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }
  await Bun.write(dir + "/suites.json", JSON.stringify(suites, null, 2))
}

const run: RunInfo = {
  id,
  branch,
  head,
  headEnd: (await Bun.$`git rev-parse HEAD`.text()).trim(),
  dirty: dirtyFiles.length > 0,
  dirtyFiles,
  formal: dirtyFiles.length === 0 && baselineAncestor,
  requireClean,
  baselineAncestor,
  startedAt,
  endedAt: new Date().toISOString(),
  scope,
  environment: {
    platform,
    os: typeof process.getSystemVersion === "function" ? process.getSystemVersion() : process.platform,
    cpu: cpus()[0]?.model ?? "unknown",
    bun: Bun.version,
    node: nodeVersion,
    dsh: dshVersion,
    playwright: version("node_modules/@playwright/test/package.json"),
    chrome: chromeBin ?? "missing",
  },
  runs,
}
await Bun.write(dir + "/baseline.json", JSON.stringify({ id, head, exitCode: runs.at(-1)?.exitCode ?? null, baseline, manifest, run }, null, 2))
const summary = buildSummary(dir)
await Bun.write(dir + "/summary.json", JSON.stringify(summary, null, 2))
await Bun.write(dir + "/summary.md", renderMarkdown(summary))
console.log(renderMarkdown(summary))
const bad = summary.counts.failed + summary.counts.blocked + summary.counts.skipped
const suiteBad = summary.suites.some((suite) => suite.exitCode !== 0 || suite.counts.failed > 0)
process.exit(summary.integrity.ok && !bad && !suiteBad ? 0 : 1)
