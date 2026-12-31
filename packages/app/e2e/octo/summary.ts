import { existsSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { baseline } from "./baseline"
import { executors, keyOf, resultKeyOf, rowKeyOf, rows, selectors, units, type Result, type Status, type Variant } from "./variants"

export type JunitCase = {
  name: string
  classname: string
  status: "passed" | "failed" | "skipped"
  message: string | null
  time: number
}

export type RunRecord = {
  executor: string
  command: string
  exitCode: number | null
  startedAt: string
  endedAt: string
  reason: string | null
}

export type RunInfo = {
  id: string
  branch: string
  head: string
  headEnd: string
  dirty: boolean
  dirtyFiles: string[]
  formal: boolean
  requireClean: boolean
  baselineAncestor: boolean
  startedAt: string
  endedAt: string
  scope: string[]
  environment: Record<string, string>
  runs: RunRecord[]
  planVersion?: string
  package?: {
    installer?: string
    sha256?: string
    installedApp?: string
    buildCommit?: string
    devPackage?: boolean
  }
}

export type Suite = {
  name: string
  command: string
  exitCode: number | null
  junit: string
  counts: { total: number; passed: number; failed: number; skipped: number }
  reason?: string | null
  evidence?: string[]
  gate?: "G1" | "G2"
  mode?: "A" | "B" | "C"
  priority?: "P0" | "P1"
  apiFallback?: boolean
  devPackage?: boolean
}

export type Violation = { code: string; key: string | null; message: string }

export type UnitReport = Variant & {
  key: string
  executor: string
  checks: string[]
  note: string | null
  status: Status
  reason: string | null
  result: Result | null
  attempts: number
}

export type RowReport = Variant & {
  key: string
  status: Status
  reason: string | null
  units: { key: string; worker: string | null; executor: string; status: Status; reason: string | null }[]
}

export type Summary = {
  schema: "octo-summary/1"
  generatedAt: string
  run: RunInfo
  counts: Record<Status, number>
  metrics: {
    manifestRows: number
    applicableUnits: number
    plannedUnits: number
    withResult: number
    executed: number
    coverage: { withResult: number; applicable: number; ratio: number | null }
    scopedCoverage: { withResult: number; planned: number; ratio: number | null }
    manifestCoverage: { withResult: number; rows: number; ratio: number | null }
    passRate: { passed: number; executed: number; ratio: number | null }
    firstPassRate: { passed: number; executed: number; ratio: number | null }
    finalPassRate: { passed: number; executed: number; ratio: number | null }
    blockedRate: { blocked: number; applicable: number; ratio: number | null }
    attempts: number
    byGate: Record<string, Record<Status, number>>
    byMode: Record<string, Record<Status, number>>
    byPriority: Record<string, Record<Status, number>>
  }
  integrity: { ok: boolean; violations: Violation[] }
  results: (Result & { key: string })[]
  rows: RowReport[]
  suites: Suite[]
}

export type ReconcileInput = {
  run: RunInfo
  results: Result[]
  suites?: Suite[]
  junit: (relative: string) => JunitCase[] | null
  stat: (relative: string) => { exists: boolean; size: number }}

const statuses: Status[] = ["passed", "failed", "skipped", "blocked", "not_run", "not_applicable"]

const layerReasons: Record<string, string> = {
  H1: "无录制回放夹具，当前没有 H1 执行器",
  H2: "本清单未绑定 H2 执行器；packages/opencode/test/runtime 的单测结果记录在 suites，不折算为变体结果",
  U1: "未实现页面执行器",
  U2: "未实现安装包执行器",
}

const ratio = (n: number, d: number) => (d === 0 ? null : Number((n / d).toFixed(4)))

const decode = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")

const attribute = (attrs: string, name: string) => decode(new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1] ?? "")

export function parseJunit(xml: string): JunitCase[] {
  return [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((match) => {
    const body = match[2] ?? ""
    const failure = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body)
    const skipped = /<skipped\b/.test(body)
    const message = failure ? attribute(failure[2] ?? "", "message") || decode((failure[3] ?? "").trim()) : null
    return {
      name: attribute(match[1]!, "name"),
      classname: attribute(match[1]!, "classname"),
      status: failure ? "failed" : skipped ? "skipped" : "passed",
      message: message ? message.slice(0, 2000) : null,
      time: Number(attribute(match[1]!, "time") || 0),
    }
  })
}

export function reconcile(input: ReconcileInput): Summary {
  const violations: Violation[] = []
  const add = (code: string, key: string | null, message: string) => violations.push({ code, key, message })
  const scope = input.run.scope.join(", ") || "无"

  const rowKeys = new Set(rows.map(rowKeyOf))
  const byKey = new Map(units.map((unit) => [keyOf(unit), unit]))
  for (const unit of units)
    if (!rowKeys.has(rowKeyOf(unit)))
      add("EXECUTOR_NOT_IN_MANIFEST", keyOf(unit), `执行器 ${unit.executor} 声明了不在 Manifest 中的变体`)
  for (const id of input.run.scope)
    if (!executors.some((executor) => executor.id === id)) add("UNKNOWN_EXECUTOR", id, `执行范围包含未知执行器 ${id}`)
  const planned = new Set(units.filter((unit) => input.run.scope.includes(unit.executor)).map(keyOf))

  const grouped = new Map<string, Result[]>()
  const byVariant = new Map<string, Result[]>()
  const validResults: Result[] = []
  for (const raw of input.results) {
    const result = { ...raw, attempt: raw.attempt ?? 1 }
    const key = keyOf(result)
    if (!byKey.has(key)) {
      add("UNDECLARED_RESULT", resultKeyOf(result), "结果不在 Manifest 与执行器声明中")
      continue
    }
    if (!planned.has(key)) {
      add("OUT_OF_SCOPE_RESULT", resultKeyOf(result), "结果来自本次执行范围之外的执行器")
      continue
    }
    if (!Number.isInteger(result.attempt) || result.attempt < 1)
      add("INVALID_ATTEMPT", resultKeyOf(result), `attempt 必须是正整数，实际为 ${String(result.attempt)}`)
    if (input.run.planVersion && result.planVersion && input.run.planVersion !== result.planVersion)
      add("PLAN_VERSION_MISMATCH", resultKeyOf(result), `结果 planVersion=${result.planVersion}，本次执行=${input.run.planVersion}`)
    if (result.apiFallback) add("API_FALLBACK", resultKeyOf(result), "正式 A 类证据使用了接口代答/接口建会话")
    if (result.devPackage) add("DEV_PACKAGE", resultKeyOf(result), "正式证据来自开发包目录，不是安装副本")
    validResults.push(result)
    const resultKey = resultKeyOf(result)
    grouped.set(resultKey, [...(grouped.get(resultKey) ?? []), result])
    byVariant.set(key, [...(byVariant.get(key) ?? []), result])
  }
  for (const [key, list] of grouped)
    if (list.length > 1) add("DUPLICATE_ATTEMPT", key, `同一变体同一 attempt 出现 ${list.length} 条执行记录`)

  const validate = (result: Result) => {
    const key = resultKeyOf(result)
    if (result.status !== "passed" && !result.reason) add("UNEXPLAINED_SKIP", key, `状态 ${result.status} 没有填写原因`)
    if (result.head !== input.run.head)
      add("STALE_SHA", key, `结果绑定 ${result.head}，本次执行绑定 ${input.run.head}`)
    const missing = result.evidence.filter((file) => {
      const stat = input.stat(file)
      return !stat.exists || stat.size === 0
    })
    // Blocked and skipped variants never ran, so only executed results must carry evidence.
    if ((result.status === "passed" || result.status === "failed") && (!result.evidence.length || missing.length))
      add("MISSING_EVIDENCE", key, `证据文件缺失或为空：${missing.join(", ") || "未声明证据"}`)
    if (result.status !== "passed") return
    if (!result.checks.length) add("PASS_WITHOUT_CHECKS", key, "通过但没有声明任何场景断言")
    if (!result.junit) return add("PASS_WITHOUT_JUNIT", key, "通过但没有关联 JUnit")
    const cases = input.junit(result.junit)
    if (!cases) return add("JUNIT_UNREADABLE", key, `无法解析 ${result.junit}`)
    const testcase = cases.find((item) => item.name === result.testcase)
    if (!testcase) return add("PASS_WITHOUT_JUNIT", key, `JUnit 中没有用例 ${result.testcase}`)
    if (testcase.status === "skipped") add("PASS_ON_SKIPPED_TEST", key, `JUnit 用例 ${result.testcase} 被跳过`)
  }

  const unitReports: UnitReport[] = units.map((unit) => {
    const key = keyOf(unit)
    const list = [...(byVariant.get(key) ?? [])].sort((a, b) => (a.attempt ?? 1) - (b.attempt ?? 1))
    if (!planned.has(key))
      return { ...unit, key, status: "not_run", reason: `未在本次执行范围内（scope: ${scope}）`, result: null, attempts: 0 }
    if (!list.length) {
      add("MISSING_RESULT", key, "计划执行的变体没有结果记录")
      return { ...unit, key, status: "not_run", reason: "计划执行但没有结果记录", result: null, attempts: 0 }
    }
    if (!list.some((result) => (result.attempt ?? 1) === 1))
      add("MISSING_FIRST_ATTEMPT", key, "重试记录存在，但缺少 attempt=1 的首次结果")
    for (const result of list) validate(result)
    const latest = list.at(-1)!
    return { ...unit, key, status: latest.status, reason: latest.reason, result: latest, attempts: list.length }
  })

  for (const run of input.run.runs) {
    const own = unitReports.filter((unit) => unit.executor === run.executor)
    if (run.exitCode === null) {
      if (!run.reason) add("RUN_INCOMPLETE", run.executor, "执行器没有退出码且没有说明原因")
      continue
    }
    if (run.exitCode === 0) continue
    if (own.length && own.every((unit) => unit.status === "passed"))
      add("UNATTRIBUTED_FAILURE", run.executor, `进程退出码 ${run.exitCode}，但没有任何变体记录失败`)
  }
  if (input.run.head !== input.run.headEnd)
    add("HEAD_CHANGED_DURING_RUN", null, `执行期间 HEAD 由 ${input.run.head} 变为 ${input.run.headEnd}`)
  if (input.run.requireClean && input.run.dirty)
    add("DIRTY_WORKTREE", null, `要求干净工作区，但有 ${input.run.dirtyFiles.length} 个未提交文件`)
  if (!input.run.baselineAncestor)
    add("BASELINE_NOT_ANCESTOR", null, `基线候选 ${baseline.candidate} 不是当前 HEAD 的祖先，冻结基线不再适用`)
  if (input.run.package?.devPackage) add("DEV_PACKAGE", null, "本次执行绑定的是开发包目录，不是安装副本")
  for (const suite of input.suites ?? []) {
    if (suite.apiFallback) add("API_FALLBACK", suite.name, "关联套件使用了接口代答/接口建会话")
    if (suite.devPackage) add("DEV_PACKAGE", suite.name, "关联套件使用了开发包目录")
  }

  const brief = (unit: UnitReport) => ({
    key: unit.key,
    worker: unit.worker ?? null,
    executor: unit.executor,
    status: unit.status,
    reason: unit.reason,
  })
  const order: Status[] = ["failed", "blocked", "skipped", "not_run", "passed"]
  const rowReports: RowReport[] = rows.map((row) => {
    const key = rowKeyOf(row)
    const own = unitReports.filter((unit) => rowKeyOf(unit) === key)
    if (!own.length) return { ...row, key, status: "not_applicable", reason: layerReasons[row.layer] ?? "无执行器", units: [] }
    const active = own.filter((unit) => planned.has(unit.key))
    if (!active.length)
      return { ...row, key, status: "not_run", reason: `未在本次执行范围内（scope: ${scope}）`, units: own.map(brief) }
    const status = order.find((candidate) => active.some((unit) => unit.status === candidate))!
    return { ...row, key, status, reason: active.find((unit) => unit.status === status && unit.reason)?.reason ?? null, units: own.map(brief) }
  })

  const counts = Object.fromEntries(statuses.map((status) => [status, 0])) as Record<Status, number>
  for (const unit of unitReports) counts[unit.status]++
  counts.not_applicable += rows.length - new Set(units.map(rowKeyOf)).size

  const plannedUnits = unitReports.filter((unit) => planned.has(unit.key))
  const withResult = unitReports.filter((unit) => unit.result).length
  const scoped = plannedUnits.filter((unit) => unit.result).length
  const executed = unitReports.filter((unit) => unit.result && unit.status !== "blocked").length
  const firstResults = [...byVariant.values()]
    .map((list) => list.find((result) => (result.attempt ?? 1) === 1))
    .filter((result): result is Result => Boolean(result))
  const firstExecuted = firstResults.filter((result) => result.status === "passed" || result.status === "failed").length
  const firstPassed = firstResults.filter((result) => result.status === "passed").length
  const bucket = () => Object.fromEntries(statuses.map((status) => [status, 0])) as Record<Status, number>
  const groupedUnits = (field: "gate" | "mode" | "priority") => {
    const out: Record<string, Record<Status, number>> = {}
    for (const unit of unitReports) {
      const label = unit[field] ?? "unknown"
      out[label] ??= bucket()
      out[label][unit.status]++
    }
    return out
  }

  return {
    schema: "octo-summary/1",
    generatedAt: new Date().toISOString(),
    run: input.run,
    counts,
    metrics: {
      manifestRows: rows.length,
      applicableUnits: unitReports.length,
      plannedUnits: plannedUnits.length,
      withResult,
      executed,
      coverage: { withResult, applicable: unitReports.length, ratio: ratio(withResult, unitReports.length) },
      scopedCoverage: { withResult: scoped, planned: plannedUnits.length, ratio: ratio(scoped, plannedUnits.length) },
      manifestCoverage: { withResult, rows: rows.length, ratio: ratio(withResult, rows.length) },
      passRate: { passed: counts.passed, executed, ratio: ratio(counts.passed, executed) },
      firstPassRate: { passed: firstPassed, executed: firstExecuted, ratio: ratio(firstPassed, firstExecuted) },
      finalPassRate: { passed: counts.passed, executed, ratio: ratio(counts.passed, executed) },
      blockedRate: { blocked: counts.blocked, applicable: unitReports.length, ratio: ratio(counts.blocked, unitReports.length) },
      attempts: validResults.length,
      byGate: groupedUnits("gate"),
      byMode: groupedUnits("mode"),
      byPriority: groupedUnits("priority"),
    },
    integrity: { ok: violations.length === 0, violations },
    results: validResults.map((result) => ({ ...result, key: resultKeyOf(result) })),
    rows: rowReports,
    suites: input.suites ?? [],
  }
}

export function buildSummary(dir: string): Summary {
  const info = JSON.parse(readFileSync(path.join(dir, "baseline.json"), "utf8")) as { run: RunInfo }
  const runs = new Map(info.run.runs.map((run) => [run.executor, run]))
  const results = [...new Bun.Glob("**/*.variants.json").scanSync({ cwd: dir })].flatMap((file) => {
    const record = JSON.parse(readFileSync(path.join(dir, file), "utf8")) as { results: Result[] }
    return record.results.map((result) => ({ ...result, exitCode: runs.get(result.executor)?.exitCode ?? result.exitCode }))
  })
  const suites = existsSync(path.join(dir, "suites.json"))
    ? (JSON.parse(readFileSync(path.join(dir, "suites.json"), "utf8")) as Suite[])
    : []
  return reconcile({
    run: info.run,
    results,
    suites,
    junit: (relative) => {
      const file = path.join(dir, relative)
      return existsSync(file) ? parseJunit(readFileSync(file, "utf8")) : null
    },
    stat: (relative) => {
      // Evidence may name a pattern (for example the runner's trace*.zip); it must match a real file.
      if (relative.includes("*")) {
        const matches = [...new Bun.Glob(relative).scanSync({ cwd: dir })].filter((file) => statSync(path.join(dir, file)).isFile())
        return matches.length ? { exists: true, size: statSync(path.join(dir, matches[0]!)).size } : { exists: false, size: 0 }
      }
      const stat = statSync(path.join(dir, relative), { throwIfNoEntry: false })
      return stat?.isFile() ? { exists: true, size: stat.size } : { exists: false, size: 0 }
    },
  })
}

export function renderMarkdown(summary: Summary): string {
  const { run, counts, metrics, integrity } = summary
  const pct = (value: number | null) => (value === null ? "—" : (value * 100).toFixed(1) + "%")
  const bucketText = (bucket: Record<string, number>) => Object.entries(bucket).map(([name, value]) => name + "=" + value).join(" ")
  const groupText = (groups: Record<string, Record<string, number>>) =>
    Object.entries(groups).map(([name, bucket]) => name + " " + bucketText(bucket)).join("；") || "无"
  const lines = [
    `# 测试摘要 ${run.id}`,
    "",
    `- 分支 / HEAD：\`${run.branch}\` @ \`${run.head}\``,
    `- 工作区：${run.dirty ? `有 ${run.dirtyFiles.length} 个未提交文件，本次结果不作为正式验收` : "干净"}`,
    `- 正式验收：${run.formal ? "是" : "否"}${run.baselineAncestor ? "" : "（基线候选不是当前 HEAD 的祖先）"}`,
    `- 环境：${Object.entries(run.environment)
      .map(([name, value]) => `${name}=${value}`)
      .join(" · ")}`,
    `- 时间：${run.startedAt} → ${run.endedAt}`,
    `- 执行范围：${run.scope.join(", ") || "无"}`,
    "",
    "## 指标",
    "",
    "| 指标 | 分子 / 分母 | 值 |",
    "|---|---|---|",
    `| 本次范围覆盖率（有结果 / 计划） | ${metrics.scopedCoverage.withResult} / ${metrics.scopedCoverage.planned} | ${pct(metrics.scopedCoverage.ratio)} |`,
    `| 场景覆盖率（有结果 / 适用） | ${metrics.coverage.withResult} / ${metrics.coverage.applicable} | ${pct(metrics.coverage.ratio)} |`,
    `| Manifest 覆盖率（有结果 / 全部行） | ${metrics.manifestCoverage.withResult} / ${metrics.manifestCoverage.rows} | ${pct(metrics.manifestCoverage.ratio)} |`,
    `| 最终通过率（通过 / 已执行） | ${metrics.finalPassRate.passed} / ${metrics.finalPassRate.executed} | ${pct(metrics.finalPassRate.ratio)} |`,
    `| 首次通过率（attempt=1 通过 / 已执行） | ${metrics.firstPassRate.passed} / ${metrics.firstPassRate.executed} | ${pct(metrics.firstPassRate.ratio)} |`,
    `| 阻塞率（阻塞 / 适用） | ${metrics.blockedRate.blocked} / ${metrics.blockedRate.applicable} | ${pct(metrics.blockedRate.ratio)} |`,
    `| 尝试次数（全部结果行） | — | ${metrics.attempts} |`,
    "",
    `计数：passed ${counts.passed} · failed ${counts.failed} · skipped ${counts.skipped} · blocked ${counts.blocked} · not_run ${counts.not_run} · not_applicable ${counts.not_applicable}`,
    "",
    `分组（G1/G2）：${groupText(metrics.byGate)}`,
    `证据类别（A/B/C）：${groupText(metrics.byMode)}`,
    `优先级（P0/P1）：${groupText(metrics.byPriority)}`,
    "",
    "## 完整性核对",
    "",
    integrity.ok ? "通过：计划变体逐项有唯一结果，无重复、未声明、无原因跳过或空证据。" : `发现 ${integrity.violations.length} 项问题：`,
    ...integrity.violations.map((violation) => `- \`${violation.code}\` ${violation.key ?? ""}：${violation.message}`),
    "",
    "## 测了什么",
    "",
    "| 变体 | 状态 | 退出码 | 耗时(ms) | 断言数 | 证据 | 备注 |",
    "|---|---|---|---|---|---|---|",
    ...summary.results.map(
      (result) =>
        `| ${result.key} | ${result.status}${result.reason ? "（" + result.reason + "）" : ""} | ${result.exitCode ?? "—"} | ${result.durationMs} | ${result.checks.length} | ${result.evidence.join("<br>")} | ${result.note ?? ""} |`,
    ),
    "",
    "## 哪些失败",
    "",
    ...(summary.results.filter((result) => result.status === "failed").map((result) => `- ${result.key}：${result.reason ?? "未填写原因"}`) ?? []),
    ...(summary.results.some((result) => result.status === "failed") ? [] : ["无"]),
    "",
    "## 没测什么、为什么",
    "",
    ...Object.entries(
      summary.rows
        .filter((row) => row.status !== "passed" && row.status !== "failed")
        .reduce<Record<string, string[]>>((acc, row) => {
          const label = `${row.status}：${row.reason ?? "未填写原因"}`
          acc[label] = [...(acc[label] ?? []), row.key]
          return acc
        }, {}),
    ).map(([label, keys]) => `- ${label}（${keys.length} 行）：${keys.length <= 8 ? keys.join("、") : keys.slice(0, 8).join("、") + " …"}`),
    "",
  ]
  if (summary.suites.length) {
    lines.push("## 关联测试套件（不折算为变体结果）", "")
    for (const suite of summary.suites)
      lines.push(
        `- ${suite.name}${suite.gate ? " [" + suite.gate + "/" + (suite.mode ?? "?") + "/" + (suite.priority ?? "?") + "]" : ""}：exit ${suite.exitCode ?? "未执行"}${suite.reason ? "（" + suite.reason + "）" : ""}，passed ${suite.counts.passed} / failed ${suite.counts.failed} / not_run ${suite.counts.skipped}（共 ${suite.counts.total} 步），JUnit ${suite.junit || "—"}${suite.evidence?.length ? "，证据 " + suite.evidence.join("、") : ""}`,
      )
    lines.push("")
  }
  return lines.join("\n")
}

export function selfCheck() {
  const executor = executors[0]!
  const stamp = "2026-01-01T00:00:00.000Z"
  const head = "0".repeat(40)
  const run = (over: Partial<RunInfo> = {}): RunInfo => ({
    id: "self-check",
    branch: "self-check",
    head,
    headEnd: head,
    dirty: false,
    dirtyFiles: [],
    formal: true,
    requireClean: false,
    baselineAncestor: true,
    startedAt: stamp,
    endedAt: stamp,
    scope: [executor.id],
    environment: {},
    runs: [{ executor: executor.id, command: executor.command, exitCode: 0, startedAt: stamp, endedAt: stamp, reason: null }],
    ...over,
  })
  const own = units.filter((unit) => unit.executor === executor.id)
  const result = (unit: (typeof units)[number], over: Partial<Result> = {}): Result => ({
    ...unit,
    status: "passed",
    reason: null,
    evidence: ["evidence.json"],
    junit: "junit.xml",
    testcase: "case",
    startedAt: stamp,
    endedAt: stamp,
    durationMs: 1,
    exitCode: 0,
    head,
    ...over,
  })
  const io = {
    junit: (relative: string) =>
      relative === "junit.xml" ? [{ name: "case", classname: "c", status: "passed" as const, message: null, time: 1 }] : null,
    stat: (relative: string) => (relative === "evidence.json" ? { exists: true, size: 1 } : { exists: false, size: 0 }),
  }
  const base = own.map((unit) => result(unit))
  const controls: { name: string; expected: string; ok: boolean; detail: string }[] = []
  const expectCode = (name: string, code: string, input: ReconcileInput) => {
    const summary = reconcile(input)
    controls.push({
      name,
      expected: code,
      ok: summary.integrity.violations.some((violation) => violation.code === code),
      detail: summary.integrity.violations.map((violation) => violation.code).join(",") || "无违规",
    })
  }
  const clean = reconcile({ run: run(), results: base, ...io })
  controls.push({
    name: "完整结果无违规",
    expected: "integrity.ok",
    ok: clean.integrity.ok && clean.counts.passed === own.length,
    detail: clean.integrity.violations.map((violation) => violation.code).join(",") || "无违规",
  })
  expectCode("缺失结果", "MISSING_RESULT", { run: run(), results: base.slice(1), ...io })
  expectCode("重复 attempt", "DUPLICATE_ATTEMPT", { run: run(), results: [...base, base[0]!], ...io })
  expectCode("接口代答", "API_FALLBACK", {
    run: run(),
    results: base.map((item, index) => (index === 0 ? { ...item, apiFallback: true } : item)),
    ...io,
  })
  expectCode("开发包证据", "DEV_PACKAGE", {
    run: run(),
    results: base.map((item, index) => (index === 0 ? { ...item, devPackage: true } : item)),
    ...io,
  })
  expectCode("未声明结果", "UNDECLARED_RESULT", {
    run: run(),
    results: [...base, result({ ...own[0]!, scenarioId: "H99", variant: "ghost" })],
    ...io,
  })
  expectCode("无原因跳过", "UNEXPLAINED_SKIP", {
    run: run(),
    results: base.map((item, index) => (index === 0 ? { ...item, status: "skipped", reason: null } : item)),
    ...io,
  })
  expectCode("证据缺失", "MISSING_EVIDENCE", {
    run: run(),
    results: base.map((item, index) => (index === 0 ? { ...item, evidence: ["missing.json"] } : item)),
    ...io,
  })
  expectCode("证据为空文件", "MISSING_EVIDENCE", {
    run: run(),
    results: base.map((item, index) => (index === 0 ? { ...item, evidence: ["empty.json"] } : item)),
    ...io,
    stat: (relative: string) => (relative === "empty.json" ? { exists: true, size: 0 } : io.stat(relative)),
  })
  expectCode("结果绑定旧 SHA", "STALE_SHA", {
    run: run(),
    results: base.map((item, index) => (index === 0 ? { ...item, head: "1".repeat(40) } : item)),
    ...io,
  })
  expectCode("通过但 JUnit 无用例", "PASS_WITHOUT_JUNIT", {
    run: run(),
    results: base.map((item, index) => (index === 0 ? { ...item, testcase: "other" } : item)),
    ...io,
  })
  expectCode("执行期间 HEAD 变化", "HEAD_CHANGED_DURING_RUN", { run: run({ headEnd: "1".repeat(40) }), results: base, ...io })
  expectCode("脏工作区被要求正式验收", "DIRTY_WORKTREE", {
    run: run({ requireClean: true, dirty: true, dirtyFiles: ["packages/app/src/x.ts"] }),
    results: base,
    ...io,
  })
  expectCode("基线候选不是祖先", "BASELINE_NOT_ANCESTOR", { run: run({ baselineAncestor: false }), results: base, ...io })
  expectCode("失败未归因到变体", "UNATTRIBUTED_FAILURE", {
    run: run({ runs: [{ executor: executor.id, command: executor.command, exitCode: 1, startedAt: stamp, endedAt: stamp, reason: null }] }),
    results: base,
    ...io,
  })
  const retried = reconcile({
    run: run(),
    results: [
      ...base.map((item, index) =>
        index === 0 ? { ...item, status: "failed" as const, reason: "首次失败", attempt: 1 } : item,
      ),
      { ...base[0]!, status: "passed" as const, reason: null, attempt: 2 },
    ],
    ...io,
  })
  controls.push({
    name: "重试保留首次失败且不判重复",
    expected: "无重复违规，首次通过率低于最终通过率",
    ok:
      retried.integrity.ok &&
      retried.metrics.attempts === own.length + 1 &&
      retried.metrics.firstPassRate.ratio !== null &&
      retried.metrics.finalPassRate.ratio !== null &&
      retried.metrics.firstPassRate.ratio < retried.metrics.finalPassRate.ratio,
    detail: `attempts=${retried.metrics.attempts} first=${retried.metrics.firstPassRate.ratio} final=${retried.metrics.finalPassRate.ratio} violations=${retried.integrity.violations.map((item) => item.code).join(",") || "无"}`,
  })
  const failed = reconcile({
    run: run({ runs: [{ executor: executor.id, command: executor.command, exitCode: 1, startedAt: stamp, endedAt: stamp, reason: null }] }),
    results: base.map((item, index) => (index === 0 ? { ...item, status: "failed", reason: "断言失败" } : item)),
    ...io,
  })
  controls.push({
    name: "失败结果被标记",
    expected: "counts.failed=1 且通过率下降",
    ok: failed.counts.failed === 1 && failed.counts.passed === own.length - 1 && (failed.metrics.passRate.ratio ?? 1) < 1,
    detail: `failed=${failed.counts.failed} passRate=${failed.metrics.passRate.ratio}`,
  })
  const manifestProblems = [
    ...rows
      .map(rowKeyOf)
      .filter((key, index, all) => all.indexOf(key) !== index)
      .map((key) => `Manifest 行重复：${key}`),
    ...units.filter((unit) => !rows.some((row) => rowKeyOf(row) === rowKeyOf(unit))).map((unit) => `执行器变体不在 Manifest：${keyOf(unit)}`),
    ...units
      .map(keyOf)
      .filter((key, index, all) => all.indexOf(key) !== index)
      .map((key) => `执行器变体重复：${key}`),
    ...executors.map((item) => item.id).filter((id, index, all) => all.indexOf(id) !== index).map((id) => `执行器重复：${id}`),
    ...Object.entries(selectors)
      .flatMap(([selector, ids]) => ids.filter((id) => !executors.some((executor) => executor.id === id)).map((id) => `${selector} 指向未知执行器 ${id}`)),
    ...units.filter((unit) => unit.platform !== baseline.platform).map((unit) => `平台与基线不符：${keyOf(unit)}`),
    ...executors.filter((item) => !item.units.length).map((item) => `执行器没有声明变体：${item.id}`),
  ]
  controls.push({
    name: "Manifest 与执行器声明一致",
    expected: "无重复、无悬空声明、平台一致",
    ok: manifestProblems.length === 0,
    detail: manifestProblems.join("; ") || `Manifest ${rows.length} 行，执行器变体 ${units.length} 个`,
  })
  return { ok: controls.every((control) => control.ok), baseline, controls }
}

export function planFor(args: string[]) {
  const scope = args.flatMap((arg) => selectors[arg] ?? [])
  return units.filter((unit) => scope.includes(unit.executor))
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const value = (name: string) => {
    const index = args.indexOf(name)
    return index === -1 ? undefined : args[index + 1]
  }
  const sha = value("--sha") ?? (await Bun.$`git rev-parse HEAD`.text()).trim()
  if (args.includes("--self-check")) {
    const report = selfCheck()
    for (const control of report.controls)
      console.log(`${control.ok ? "ok  " : "FAIL"} ${control.name}（期望 ${control.expected}）：${control.detail}`)
    console.log(
      `self-check: ${report.controls.filter((control) => control.ok).length}/${report.controls.length} 通过，Manifest ${rows.length} 行，执行器变体 ${units.length} 个`,
    )
    const out = value("--out")
    if (out) {
      // A CI job without a desktop cannot run the real scenarios: they stay not_run, never passed.
      const notApplicable = rows.length - new Set(units.map(rowKeyOf)).size
      await Bun.write(
        out,
        JSON.stringify(
          {
            schema: "octo-manifest-check/1",
            sha,
            generatedAt: new Date().toISOString(),
            ok: report.ok,
            counts: { passed: 0, failed: 0, skipped: 0, blocked: 0, not_run: units.length, not_applicable: notApplicable },
            notRunReason: "本次作业未执行真实桌面场景（需要 Chrome、DSH 运行时与安装包），未执行项不折算为通过",
            manifest: { rows: rows.length, executorUnits: units.length, executors: executors.map((executor) => executor.id) },
            controls: report.controls,
          },
          null,
          2,
        ),
      )
    }
    process.exit(report.ok ? 0 : 1)
  }
  if (args.includes("--suite")) {
    const junit = value("--junit")
    if (!junit || !existsSync(junit)) {
      console.error("用法：bun ./e2e/octo/summary.ts --suite --junit <junit.xml> [--name <名称>] [--command <命令>] [--exit <退出码>] [--out <summary.json>] [--markdown <文件>]")
      process.exit(2)
    }
    const cases = parseJunit(await Bun.file(junit).text())
    const count = (status: JunitCase["status"]) => cases.filter((item) => item.status === status).length
    const suite: Suite = {
      name: value("--name") ?? "suite",
      command: value("--command") ?? "",
      exitCode: value("--exit") ? Number(value("--exit")) : null,
      junit,
      counts: { total: cases.length, passed: count("passed"), failed: count("failed"), skipped: count("skipped") },
    }
    const out = value("--out")
    if (out)
      await Bun.write(out, JSON.stringify({ schema: "octo-suite-summary/1", sha, generatedAt: new Date().toISOString(), suite, tests: cases }, null, 2))
    const markdown = value("--markdown")
    const line = `| ${suite.name} | \`${sha}\` | ${suite.counts.passed} | ${suite.counts.failed} | ${suite.counts.skipped} | 0 |`
    if (markdown) await Bun.write(markdown, line + "\n")
    console.log(line)
    process.exit(0)
  }
  if (args.includes("--plan")) {
    const planned = planFor(args)
    if (!planned.length) {
      console.error("用法：bun ./e2e/octo/summary.ts --plan " + Object.keys(selectors).join(" "))
      process.exit(2)
    }
    for (const unit of planned) console.log(keyOf(unit), unit.executor, "断言 " + unit.checks.length)
    console.log(`计划 ${planned.length} 个变体`)
    process.exit(0)
  }
  const dir = args[args.indexOf("--dir") + 1]
  if (!dir || !existsSync(path.join(dir, "baseline.json"))) {
    console.error("用法：bun ./e2e/octo/summary.ts --dir <运行目录>（含 baseline.json）")
    process.exit(2)
  }
  const summary = buildSummary(dir)
  await Bun.write(path.join(dir, "summary.json"), JSON.stringify(summary, null, 2))
  await Bun.write(path.join(dir, "summary.md"), renderMarkdown(summary))
  console.log(renderMarkdown(summary))
  const failed = summary.counts.failed + summary.counts.blocked + summary.counts.skipped
  process.exit(summary.integrity.ok && !failed ? 0 : 1)
}
