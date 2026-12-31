import path from "node:path"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { cpus, tmpdir } from "node:os"
import { baseline, manifest } from "./baseline"
import { executors, selectors } from "./variants"
import { recordBlocked } from "./report"
import { buildSummary, renderMarkdown, type RunInfo, type RunRecord, type Suite } from "./summary"

const args = process.argv.slice(2)
const flags = args.filter((arg) => arg.startsWith("--"))
const value = (name: string) => {
  const prefix = name + "="
  const item = flags.find((flag) => flag.startsWith(prefix))
  return item ? item.slice(prefix.length) : undefined
}
const only = flags.filter((flag) => flag.startsWith("--only=")).map((flag) => flag.slice("--only=".length))
const cases = (value("--cases") ?? "")
  .split(",")
  .map((item) => item.trim())
  .filter(Boolean)
const options = ["--require-clean", "--m3", "--dry-run"]
const valueOptions = ["--only", "--cases", "--installer", "--installed-app", "--plan", "--plan-version", "--attempt"]
const known = (flag: string) =>
  options.includes(flag) || valueOptions.some((name) => flag === name || flag.startsWith(name + "=")) || Boolean(selectors[flag])
const unknown = flags.filter((flag) => !known(flag))
const unknownOnly = only.filter((id) => !executors.some((executor) => executor.id === id))
const unknownCases = cases.filter(
  (item) => !selectors[item] && !selectors["--" + item] && !executors.some((executor) => executor.id === item),
)
if (unknown.length || unknownOnly.length || unknownCases.length) {
  console.error(
    `未知参数：${[...unknown, ...unknownOnly, ...unknownCases].join(", ")}\n用法：bun ./e2e/octo/run.ts [${Object.keys(selectors).join(" ")}] [--cases=<selector,id>] [--only=<执行器 ID>] [--plan=<plan.json>] [--installer=<dmg>] [--installed-app=<exe>] [--dry-run] ${options.join(" ")}`,
  )
  process.exit(2)
}
const requireClean = flags.includes("--require-clean")
const dryRun = flags.includes("--dry-run")
const planPath = value("--plan")
type PlanFile = { planVersion?: string; scope?: string[]; selectors?: string[]; installer?: string; installedApp?: string }
const plan: PlanFile = planPath ? (JSON.parse(readFileSync(path.resolve(planPath), "utf8")) as PlanFile) : {}
if (planPath && (only.length || cases.length || flags.some((flag) => selectors[flag]))) {
  console.error("--plan 不能与选择器、--cases 或 --only 同时使用；计划文件必须给出完整执行范围")
  process.exit(2)
}
const resolveCase = (item: string) => selectors[item] ?? selectors["--" + item] ?? (executors.some((executor) => executor.id === item) ? [item] : [])
const planScope = plan.scope ?? plan.selectors?.flatMap(resolveCase) ?? []
const selected = flags.flatMap((flag) => selectors[flag] ?? [])
const caseScope = cases.flatMap(resolveCase)
const scope = planPath ? planScope : only.length ? only : [...new Set([...selected, ...caseScope])]
const planVersion = value("--plan-version") ?? plan.planVersion
const installerPath = value("--installer") ?? plan.installer
const installedApp = value("--installed-app") ?? plan.installedApp ?? process.env.OCTO_INSTALLED_APP
const attempt = Number(value("--attempt") ?? 1)
if (!Number.isInteger(attempt) || attempt < 1) {
  console.error("--attempt 必须是正整数")
  process.exit(2)
}
if (!scope.length && !flags.includes("--m3")) {
  console.error("没有指定执行范围。请显式传入选择器、--cases、--only、--plan 或 --m3；不再默认执行 browser:H01")
  process.exit(2)
}
const unknownScope = scope.filter((id) => !executors.some((executor) => executor.id === id))
if (unknownScope.length) {
  console.error("执行范围包含未知执行器：" + unknownScope.join(", "))
  process.exit(2)
}
const id = randomUUID()
if (Bun.version !== baseline.bun) throw new Error("Bun must be " + baseline.bun + " (use bunx --bun bun@1.3.13)")
const platform = process.platform + "-" + process.arch
if (platform !== baseline.platform) throw new Error("This baseline is for " + baseline.platform)

const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
const chromeBin = process.env.OCTO_CHROME_BIN || (existsSync(chrome) ? chrome : undefined)
const node = process.env.OCTO_NODE_BIN || path.resolve("../desktop/runtime/node/bin/node")
const dsh = process.env.OCTO_DSH_BIN || path.resolve("../desktop/runtime/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js")
const sdk = process.env.OPENCODE_PLUGIN_SDK_DIR || path.resolve("../desktop/resources/plugin-sdk")
const version = (file: string) => (JSON.parse(readFileSync(file, "utf8")) as { version: string }).version
const nodeVersion = existsSync(node) ? execFileSync(node, ["-p", "process.versions.node"], { encoding: "utf8" }).trim() : "missing"
const dshVersion = existsSync(dsh) ? version(path.resolve(dsh, "../../package.json")) : "missing"
const browserScope = scope.some((executorId) => executors.find((executor) => executor.id === executorId)?.kind === "browser")
if (browserScope && nodeVersion !== baseline.node) throw new Error(`Node must be ${baseline.node}, staged runtime is ${nodeVersion}`)
if (browserScope && dshVersion !== baseline.dsh) throw new Error(`DSH must be ${baseline.dsh}, staged runtime is ${dshVersion}`)
const desktopRoot = path.resolve("../desktop")
const isDevPackagePath = (file: string) => {
  const resolved = path.resolve(file)
  return resolved.startsWith(desktopRoot + path.sep) || resolved.includes("m2-local")
}
const devPackage = Boolean(installedApp && isDevPackagePath(installedApp))
const installerFile = installerPath ? path.resolve(installerPath) : undefined
const installerExists = Boolean(installerFile && existsSync(installerFile))
const installerSha256 = installerExists
  ? execFileSync("shasum", ["-a", "256", installerFile!], { encoding: "utf8" }).split(/\s+/)[0]
  : undefined
const packageInfo = {
  installer: installerFile,
  sha256: installerSha256,
  installedApp,
  buildCommit: process.env.OCTO_BUILD_COMMIT,
  devPackage,
}
const precondition = (kind: "browser" | "packaged") => {
  if (kind === "packaged") {
    if (!installedApp) return "缺少 --installed-app（正式 H18 必须使用安装副本）"
    if (devPackage) return "开发包路径被拒绝：" + installedApp
    if (!existsSync(installedApp)) return "已安装应用不存在：" + installedApp
    return null
  }
  const required = [node, dsh, path.join(sdk, "plugin", "package.json"), chromeBin ?? chrome]
  const missing = required.filter((file) => !existsSync(file))
  return missing.length ? `缺少运行前置：${missing.join(", ")}` : null
}

console.log("run plan", JSON.stringify({ scope, planVersion, attempt, dryRun, installedApp, installerFile, devPackage, bun: Bun.version, node: nodeVersion, dsh: dshVersion }))
if (dryRun) {
  for (const executorId of scope) {
    const executor = executors.find((item) => item.id === executorId)!
    console.log(`- ${executor.id} (${executor.kind}, ${executor.units.length} variants) ${executor.command}`)
  }
  if (flags.includes("--m3")) console.log(`- M3 installer acceptance (${installerFile ?? "default dmg"})`)
  const blockers = scope
    .map((executorId) => {
      const executor = executors.find((item) => item.id === executorId)!
      return { id: executor.id, reason: precondition(executor.kind) }
    })
    .filter((item) => item.reason)
  if (blockers.length) {
    for (const blocker of blockers) console.error(`- blocked ${blocker.id}: ${blocker.reason}`)
    process.exit(1)
  }
  process.exit(0)
}

const dir = "e2e/test-results/octo-" + id
mkdirSync(dir, { recursive: true })

const startedAt = new Date().toISOString()
const head = (await Bun.$`git rev-parse HEAD`.text()).trim()
const branch = (await Bun.$`git rev-parse --abbrev-ref HEAD`.text()).trim()
const dirtyFiles = (await Bun.$`git status --porcelain=v1`.text())
  .trim()
  .split("\n")
  .filter(Boolean)
const baselineAncestor = Bun.spawnSync(["git", "merge-base", "--is-ancestor", baseline.candidate, head]).exitCode === 0
console.log("evidence", dir, scope.join(", "), head, dirtyFiles.length ? `dirty(${dirtyFiles.length})` : "clean")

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
        OCTO_ATTEMPT: String(attempt),
        ...(planVersion ? { OCTO_PLAN_VERSION: planVersion } : {}),
        ...(installedApp ? { OCTO_INSTALLED_APP: installedApp } : {}),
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
  const dmg = installerFile ?? path.resolve("../desktop/dist/octo-desktop-mac-x64.dmg")
  if (!existsSync(dmg)) {
    suites.push({
      name: "M3 本机安装包验收",
      command,
      exitCode: null,
      junit: "",
      counts: { total: 0, passed: 0, failed: 0, skipped: 0 },
      reason: `缺少安装包：${dmg}`,
      gate: "G1",
      mode: "B",
      priority: "P0",
      apiFallback: false,
      devPackage: false,
    })
  } else {
    const temp = mkdtempSync(path.join(tmpdir(), "octo-m3-"))
    try {
      const size = statSync(dmg).size
      const sha256 = execFileSync("shasum", ["-a", "256", dmg], { encoding: "utf8" }).split(/\s+/)[0]!
      packageInfo.installer = dmg
      packageInfo.sha256 = sha256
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
            OCTO_ATTEMPT: String(attempt),
            ...(planVersion ? { OCTO_PLAN_VERSION: planVersion } : {}),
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
        gate: "G1",
        mode: "B",
        priority: "P0",
        apiFallback: false,
        devPackage: false,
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
  formal: dirtyFiles.length === 0 && baselineAncestor && !devPackage,
  requireClean,
  baselineAncestor,
  startedAt,
  endedAt: new Date().toISOString(),
  scope,
  planVersion,
  package: packageInfo,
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
