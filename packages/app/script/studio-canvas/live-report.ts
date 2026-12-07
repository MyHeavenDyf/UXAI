import path from "node:path"
import { readJUnit } from "./report"

type Observation = { ids: string[]; title: string; status: string; detail: string; evidence: string; time: string }
type Visual = { observations: Observation[]; errors: string[]; prohibitedModelRequests: number }
type Case = { id: string; priority: string; module: string; steps: string; expected: string; dependencies: string;
  status: string; manual: string; checks: { suite: string; pattern: string; status: string; matches: { name: string; status: string }[] }[] }
const source = path.resolve(".artifacts/studio-canvas")
const output = path.resolve("../../docs/testing/studio-canvas-results-2026-12-05")
const automated = await Bun.file(path.join(source, "latest-report.json")).json() as {
  runID: string; cases: Case[]; executions: { suite: string; junit: string; log: string; exitCode: number }[] }
const visual = await Bun.file(path.join(source, "live-visual/observations.json")).json() as Visual
const retest = Bun.file(path.join(source, "live-visual/retest-observations.json"))
const observations = [...visual.observations, ...(await retest.exists() ? (await retest.json() as Visual).observations : [])]
const performance = Bun.file(path.join(source, "live-performance/metrics.json"))
const metrics = await performance.exists() ? await performance.json() as { count: number; medianMs: number; p95Ms: number; maxMs: number; longTasks: number[]; screenshot: string; note: string }[] : []
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
const copy = async (file: string, folder: string) => {
  const relative = `${folder}/${path.basename(file)}`
  await Bun.write(path.join(output, relative), Bun.file(file))
  return relative
}
const evidence = new Map(await Promise.all(observations.map(async (item) => [item.evidence, await copy(item.evidence, "evidence")] as const)))
const executions = await Promise.all(automated.executions.map(async (item) => ({ ...item,
  junit: await copy(item.junit, "local"), log: await copy(item.log, "local"),
  tests: readJUnit(await Bun.file(item.junit).text()) })))
const samples = await Promise.all(metrics.map(async (item) => ({ ...item, screenshot: await copy(item.screenshot, "evidence") })))
const rows = automated.cases.map((item) => {
  const ui = observations.filter((observation) => observation.ids.includes(item.id))
  const latest = ui.at(-1)
  return { ...item, uiStatus: latest ? latest.status === "failed" ? "待复核" : "已执行部分步骤" : item.id === "118" && samples.length ? "已采样，待验收" : "未执行",
    ui: ui.map((observation) => ({ ...observation, evidence: evidence.get(observation.evidence)! })) }
})
if (rows.length !== 120 || new Set(rows.map((item) => item.id)).size !== 120) throw new Error("Expected 120 unique cases")
const summary = { localPassed: executions.flatMap((item) => item.tests).filter((item) => item.status === "pass").length,
  localFailed: executions.flatMap((item) => item.tests).filter((item) => item.status === "fail").length,
  mappedComplete: rows.filter((item) => item.status === "passed").length,
  mappedResidual: rows.filter((item) => item.status === "manual_required").length,
  uiCases: rows.filter((item) => item.ui.length).length, uiReview: rows.filter((item) => item.uiStatus === "待复核").length,
  prohibitedModelRequests: visual.prohibitedModelRequests }
await Bun.write(path.join(output, "results.json"), JSON.stringify({ generatedAt: new Date().toISOString(), localRun: automated.runID,
  scope: "用户选择当前 Agent 窗口，仅界面与本地测试。真实生成、付费模型、物理触控板及 IME 未验收。",
  summary, samples, cases: rows }, null, 2))
const localLabel = (item: Case) => !item.checks.length ? "无包级检查" : item.checks.every((check) => check.status === "pass") ? "映射断言通过" : "有失败或阻塞"
await Bun.write(path.join(output, "index.html"), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Studio 无限画布 · 120 条测试结果</title><style>
*{box-sizing:border-box}body{margin:0;background:#f4f6fa;color:#17243a;font:14px/1.6 system-ui}main{max-width:1500px;margin:auto;padding:32px}h1{font-size:28px;margin:0}h2{margin-top:28px;font-size:20px}p{max-width:1100px}a{color:#245dc2}header{border-bottom:1px solid #dce2ed;padding-bottom:20px}.stats{display:flex;gap:12px;flex-wrap:wrap;margin:22px 0}.stat{background:white;border:1px solid #dce2ed;border-radius:12px;padding:14px 20px;min-width:160px}.stat b{display:block;font-size:28px}.note{background:#fff7e7;border-left:4px solid #e0a329;padding:12px 16px}.controls{display:flex;gap:10px;flex-wrap:wrap;margin:18px 0}input,select{font:inherit;padding:8px;border:1px solid #bac6d9;border-radius:6px}input{min-width:320px}.table{overflow:auto;background:white;border:1px solid #dce2ed;border-radius:10px}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:12px;border-bottom:1px solid #e6ebf3}th{background:#eaf0fa;white-space:nowrap}td:first-child{white-space:nowrap}details{max-width:800px}summary{cursor:pointer}code,pre{font-size:12px}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f6fa;padding:10px}.pass{color:#126940}.review{color:#a15a00}.muted{color:#6c788b}.gallery{display:flex;gap:16px;flex-wrap:wrap}figure{margin:0;width:340px}figure img{width:100%;border:1px solid #dce2ed;border-radius:8px}small{color:#61718c}.scope{font-size:13px}button{font:inherit;padding:8px 12px;cursor:pointer}
</style><main><header><h1>Studio 无限画布 · 120 条测试结果</h1><p>2026-12-05（北京时间） · 当前 Electron Agent 窗口 · 本地开发环境 · 独立 QA 画布</p><p class="scope">运行包级测试，并在真实应用窗口操作与截图。表中区分映射断言、已执行界面步骤及剩余验收；没有将一次截图或部分步骤算成整条用例通过。</p></header>
<div class="stats"><div class="stat"><b>${summary.localPassed}</b>包级测试通过</div><div class="stat"><b>${summary.localFailed}</b>包级测试失败</div><div class="stat"><b>${summary.uiCases}</b>涉及真实界面操作的用例</div><div class="stat"><b>${summary.uiReview}</b>界面步骤待复核</div><div class="stat"><b>${summary.prohibitedModelRequests}</b>本轮生成 POST 请求</div></div>
<p class="note">范围：仅界面和本地测试。图片/视频真实生成、抠图等模型服务未执行。包级映射有 ${summary.mappedComplete} 条无已声明残留项，${summary.mappedResidual} 条仍有人工或联调步骤；这些数字不能等同于 120 条端到端验收结果。D1～D9、性能阈值及视觉基线仍需按评审口径确认。</p>
<h2>120 条逐项结果</h2><div class="controls"><input id="query" aria-label="搜索用例" placeholder="搜索编号、模块或步骤"><select id="status" aria-label="筛选界面状态"><option value="">全部界面状态</option><option>已执行部分步骤</option><option>待复核</option><option>已采样，待验收</option><option>未执行</option></select><span id="count"></span></div><div class="table"><table><thead><tr><th>编号</th><th>模块 / 步骤</th><th>包级自动化</th><th>真实界面</th><th>证据与剩余验收</th></tr></thead><tbody>${rows.map((item) => `<tr data-search="${escape(`${item.id} ${item.module} ${item.steps} ${item.expected}`)}" data-status="${item.uiStatus}"><td>NC-${item.id}<br><small>${item.priority}</small></td><td><small>${escape(item.module)}</small><br>${escape(item.steps)}<details><summary>预期</summary>${escape(item.expected)}<p>依赖：${escape(item.dependencies || "无")}</p></details></td><td class="${item.checks.every((check) => check.status === "pass") && item.checks.length ? "pass" : "muted"}">${localLabel(item)}<br><small>${item.checks.flatMap((check) => check.matches).length} 个映射断言</small></td><td class="${item.uiStatus === "待复核" ? "review" : "muted"}">${item.uiStatus}</td><td><details><summary>查看操作、截图与范围</summary>${item.ui.map((ui) => `<p><a href="${ui.evidence}" target="_blank">${escape(ui.title)} · 截图</a><br><small>${escape(ui.time)} · ${ui.status === "failed" ? "断言未通过，待定位/复核；尚非已确认产品缺陷" : "本组已执行的断言通过"}</small></p>${ui.status === "failed" ? `<pre>${escape(ui.detail.replace(/\u001b\[[0-9;]*m/g, ""))}</pre>` : ""}`).join("") || "无本轮界面截图。"}<p>原有剩余验收：${escape(item.manual || "未声明额外人工项；请按上列预期及依赖评审结果验收。")}</p><p>包级映射：${escape(item.checks.map((check) => `${check.suite}: ${check.pattern}`).join("；") || "无" )}</p></details></td></tr>`).join("")}</tbody></table></div>
<h2>本地性能采样</h2><p>使用本地测试图片、空白节点、编组和连线；没有真实视频负载。每档采集 90 个帧间隔，未完成长时间稳定性、内存泄漏及交互延迟验收。帧间隔采样只能说明本次环境的观测值，阈值未确认，不能判性能验收通过。500 节点出现长任务，需重点评审。</p><div class="gallery">${samples.map((item) => `<figure><a href="${item.screenshot}"><img src="${item.screenshot}" loading="lazy" alt="${item.count} 节点画布"></a><figcaption>${item.count} 节点 · P50 ${item.medianMs.toFixed(1)}ms / P95 ${item.p95Ms.toFixed(1)}ms / 最大 ${item.maxMs.toFixed(1)}ms<br>长任务：${item.longTasks.length} 次</figcaption></figure>`).join("") || "尚未采样"}</div>
<h2>原始数据</h2><p><a href="results.json">120 条结构化结果 JSON</a></p><details><summary>包级 JUnit 与日志</summary>${executions.map((item) => `<p>${escape(item.suite)}：<a href="${item.junit}">JUnit</a> · <a href="${item.log}">日志</a> · 退出码 ${item.exitCode}</p>`).join("")}</details></main><script>
const query=document.getElementById('query'),status=document.getElementById('status'),rows=[...document.querySelectorAll('tbody tr')];function filter(){const term=query.value.toLowerCase();rows.forEach(row=>{row.hidden=!(row.dataset.search.toLowerCase().includes(term)&&(!status.value||row.dataset.status===status.value))});document.getElementById('count').textContent=rows.filter(row=>!row.hidden).length+' / 120 条'}query.addEventListener('input',filter);status.addEventListener('change',filter);filter();</script></html>`)
console.log(JSON.stringify({ output, summary, samples: samples.map((item) => ({ count: item.count, medianMs: item.medianMs, p95Ms: item.p95Ms })) }, null, 2))
