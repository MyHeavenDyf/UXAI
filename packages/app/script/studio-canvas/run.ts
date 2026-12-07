import path from "node:path"
import { coverage, modules, suites } from "./coverage"
import { readJUnit } from "./report"

const root = path.resolve(import.meta.dir, "../../../..")
const artifacts = path.join(root, "packages/app/.artifacts/studio-canvas")
const args = process.argv.slice(2)
const argument = (name: string) => args[args.indexOf(name) + 1]
const catalog = (await Bun.file(path.join(import.meta.dir, "catalog.tsv")).text()).trimEnd().split("\n").map((line) => {
  const fields = line.split("\t")
  const mapping = coverage[fields[0]]
  if (!mapping) throw new Error(`Missing coverage: ${fields[0]}`)
  return { id: fields[0], priority: fields[1], steps: fields[2], expected: fields[3], dependencies: fields[4] ?? "",
    module: modules[Math.floor((Number(fields[0]) - 1) / 10)], ...mapping }
})
if (catalog.length !== 120 || new Set(catalog.map((item) => item.id)).size !== 120)
  throw new Error("Expected exactly 120 unique review cases")

const requested = args.includes("--case") ? argument("--case").split(",").map((id) => id.replace(/^NC-/, "").padStart(3, "0")) : []
requested.forEach((id) => { if (!coverage[id]) throw new Error(`Unknown case ${id}`) })
const selected = catalog.filter((item) => !requested.length || requested.includes(item.id))
const fingerprint = (item: typeof catalog[number]) => new Bun.CryptoHasher("sha256").update(JSON.stringify(item)).digest("hex")

if (args.includes("--catalog-json")) {
  await Bun.write(path.resolve(argument("--catalog-json")), JSON.stringify(selected.map((item) => ({
    ...item, scripts: item.checks.map((check) => `packages/${suites[check.suite].package}/${suites[check.suite].file}`),
    command: `cd packages/app && bun run script/studio-canvas/run.ts --case ${item.id}`,
    browserScript: ["001", "002", "111", "113", "117", "118", "119"].includes(item.id)
      ? "packages/app/script/studio-canvas/browser.spec.ts" : "",
  })), null, 2))
  process.exit(0)
}

if (args.includes("--list")) {
  selected.forEach((item) => console.log(`${item.id} ${item.priority} ${item.checks.length ? "自动化" : ""}${item.manual ? "+人工" : ""} ${item.steps}`))
  process.exit(0)
}

if (args.includes("--manual")) {
  selected.filter((item) => item.manual).forEach((item) => console.log(
    `\nNC-${item.id} ${item.module} ${item.priority}\n步骤：${item.steps}\n预期：${item.expected}\n人工检查：${item.manual}\n待评审口径：${item.dependencies || "无"}\n`,
  ))
  process.exit(0)
}

if (args.includes("--record")) {
  const id = argument("--record").replace(/^NC-/, "").padStart(3, "0")
  const item = catalog.find((item) => item.id === id)
  if (!item?.manual) throw new Error("This case has no manual acceptance steps")
  const result = args.includes("--result") ? argument("--result") : ""
  const reviewer = args.includes("--reviewer") ? argument("--reviewer").trim() : ""
  if (!["pass", "fail"].includes(result) || !reviewer || !args.includes("--evidence"))
    throw new Error("Use --record ID --result pass|fail --reviewer NAME --evidence FILE")
  const evidence = path.resolve(argument("--evidence"))
  if (!(await Bun.file(evidence).exists()) || !(await Bun.file(evidence).size)) throw new Error("Evidence file must exist and be non-empty")
  await Bun.write(path.join(artifacts, "manual", `${id}.json`), JSON.stringify({
    id, result, reviewer, evidence, evidenceHash: new Bun.CryptoHasher("sha256").update(await Bun.file(evidence).arrayBuffer()).digest("hex"),
    specificationHash: fingerprint(item), recordedAt: new Date().toISOString(),
  }, null, 2))
  console.log(`Recorded human assessment ${id}: ${result} (${reviewer}). This did not run automated checks.`)
  process.exit(0)
}

// Batch by test file, retain case order in the report. A shared assertion runs
// once; JUnit names map its actual result back to each referencing case.
const runID = new Date().toISOString().replace(/[:.]/g, "-")
const directory = path.join(artifacts, runID)
const results = new Map<string, { name: string; status: string }[]>()
const executions: { suite: string; exitCode: number; log: string; junit: string; error?: string }[] = []
const keys = [...new Set(selected.flatMap((item) => item.checks.map((check) => check.suite)))]

for (const key of keys) {
  const suite = suites[key]
  const patterns = [...new Set(selected.flatMap((item) => item.checks.filter((check) => check.suite === key).map((check) => check.pattern)))]
  const junit = path.join(directory, `${key}.xml`)
  const log = path.join(directory, `${key}.log`)
  await Bun.write(log, "")
  const command = [process.execPath, ...(suite.package === "app" ? ["--conditions=browser"] : []), "test",
    ...(suite.package === "app" ? ["--preload", "./happydom.ts"] : []), `./${suite.file}`,
    "--timeout", "30000", "--test-name-pattern", patterns.map((pattern) => `(?:${pattern})`).join("|"),
    "--reporter=junit", `--reporter-outfile=${junit}`]
  console.log(`Testing ${key}: packages/${suite.package}/${suite.file}`)
  const child = Bun.spawn(command, { cwd: path.join(root, "packages", suite.package), stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ])
  await Bun.write(log, `${stdout}\n${stderr}`)
  const xml = await Bun.file(junit).exists() ? await Bun.file(junit).text() : ""
  const records = readJUnit(xml)
  results.set(key, records)
  executions.push({ suite: key, exitCode, log, junit,
    ...(exitCode !== 0 && !records.some((record) => record.status === "fail") ? { error: "Process failed without a matching failed testcase; inspect log." } : {}),
  })
  console.log(`  ${records.filter((record) => record.status === "pass").length} passed; ${records.filter((record) => record.status === "fail").length} failed; exit ${exitCode}`)
}

const report = await Promise.all(selected.map(async (item) => {
  const checks = item.checks.map((check) => {
    const matches = (results.get(check.suite) ?? []).filter((record) => new RegExp(check.pattern).test(record.name))
    const execution = executions.find((execution) => execution.suite === check.suite)!
    return { ...check, matches, status: execution.error || !matches.length || matches.some((match) => match.status === "skip") ? "blocked"
      : matches.some((match) => match.status === "fail") ? "fail" : "pass" }
  })
  const manualFile = Bun.file(path.join(artifacts, "manual", `${item.id}.json`))
  const recorded = await manualFile.exists() ? await manualFile.json() as {
    result: string; reviewer: string; evidence: string; evidenceHash: string; specificationHash: string;
  } : undefined
  const evidence = recorded && Bun.file(recorded.evidence)
  const manual = recorded?.specificationHash === fingerprint(item) && evidence && await evidence.exists() &&
    new Bun.CryptoHasher("sha256").update(await evidence.arrayBuffer()).digest("hex") === recorded.evidenceHash ? recorded : undefined
  const status = checks.some((check) => check.status === "fail") || manual?.result === "fail" ? "failed"
    : checks.some((check) => check.status === "blocked") ? "blocked"
    : item.manual && manual?.result !== "pass" ? "manual_required" : "passed"
  return { ...item, checks, manualAssessment: manual ?? null, status }
}))
await Bun.write(path.join(directory, "report.json"), JSON.stringify({ runID, executions, cases: report }, null, 2))
await Bun.write(path.join(artifacts, "latest-report.json"), JSON.stringify({ runID, executions, cases: report }, null, 2))
const counts = Object.fromEntries(["passed", "failed", "blocked", "manual_required"].map((status) => [status, report.filter((item) => item.status === status).length]))
console.log(JSON.stringify({ counts, report: path.join(directory, "report.json") }, null, 2))
const failed = report.some((item) => item.status === "failed" || item.status === "blocked")
const pending = report.some((item) => item.status === "manual_required")
process.exit(failed ? 1 : pending && !args.includes("--automated-only") ? 2 : 0)
