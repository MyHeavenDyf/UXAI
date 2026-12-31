/**
 * SPEC-DES-014 路径、消息校验、权限与卡片状态判定。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/critic-fix.test.ts(在 packages/app 下)
 */
import { describe, expect, test } from "bun:test"
import { criticSnapshotPaths, isCriticPath } from "./critic-review"
import {
  answerFixItems,
  deriveFixState,
  findReportSource,
  fixDraftPath,
  fixIntro,
  fixLockOfReport,
  fixPermission,
  groupFixItems,
  isFixDraftPath,
  isFixablePage,
  outputDirOfSnapshot,
  parseFixRequest,
  placeOfReport,
  readFixRecord,
  readFixRecords,
  saveFixRecord,
  type CriticFixItem,
  type CriticFixMeta,
  type CriticFixPick,
  type CriticFixState,
} from "./critic-fix"

const NOW = new Date(2026, 11, 24, 10, 30, 5)

describe("由报告路径推出原页面", () => {
  for (const page of [
    "/w/.octo/ses_1/outputs/出库-审批(2).html",
    "/w/index.prototype.html",
    "D:\\w\\outputs\\page.htm",
    "/w/.critic/历史/page.html",
  ]) {
    test(`是 criticSnapshotPaths 的反向: ${page}`, () => {
      const paths = criticSnapshotPaths(page, NOW)
      const ext = page.slice(page.lastIndexOf("."))
      const place = placeOfReport(`${paths.reportDir}/dmg-report-x.html`)!
      expect(place.sourceBase + ext).toBe(page.replace(/\\/g, "/"))
      expect(place.snapshotBase + ext).toBe(paths.snapshotFile.replace(/\\/g, "/"))
      expect(place.outputDir).toBe(paths.outputDir.replace(/\\/g, "/"))
      expect(outputDirOfSnapshot(paths.snapshotFile)).toBe(place.outputDir)
    })
  }
  test("不在评审目录下的报告推不出原页面", () => {
    expect(placeOfReport("/w/outputs/dmg-report-x.html")).toBeUndefined()
    expect(placeOfReport("/w/outputs/.critic/随便/report.html")).toBeUndefined()
    expect(outputDirOfSnapshot("/w/outputs/page.html")).toBeUndefined()
  })
})

test("修改稿与原页面同目录,能被识别为评审相关文件;删除保险只认修改稿", () => {
  const draft = fixDraftPath("D:\\w\\outputs\\page.demo.html", NOW)
  expect(draft).toBe("D:/w/outputs/.critic-fix-20261224-103005-page.demo.html")
  expect(isCriticPath(draft)).toBe(true)
  expect(isFixDraftPath(draft)).toBe(true)
  for (const other of [
    "/w/page.html",
    "/w/.critic-20261224-103005-page.html",
    "/w/.critic-fix-x.html",
    "/w/.critic-fix-20261224-103005-/page.html",
  ]) {
    expect(isFixDraftPath(other)).toBe(false)
  }
})

test("只支持内容都在 HTML 里、且有历史版本的页面", () => {
  expect(isFixablePage(undefined, ["."])).toBe(true)
  expect(isFixablePage("demo", ["."])).toBe(true)
  // 组件页没有 data.js 时关联文件也只有 HTML,但 HTML 是编译产物
  expect(isFixablePage("components", ["."])).toBe(false)
  expect(isFixablePage("page", ["."])).toBe(false)
  expect(isFixablePage("prototype", ["./data.js"])).toBe(false)
  expect(isFixablePage("shadcn", null)).toBe(false)
  expect(isFixablePage(undefined, [])).toBe(false)
})

test("parseFixRequest 只接受字段完整的请求", () => {
  const ok = {
    type: "od:critic-fix",
    requestId: "r1",
    instructions: "# 清单",
    items: [{ id: "i1", no: 3, severity: "P1", group: "direct", title: "标题", extra: 1 }],
  }
  expect(parseFixRequest(ok)).toEqual({
    requestId: "r1",
    instructions: "# 清单",
    items: [{ id: "i1", no: 3, severity: "P1", group: "direct", title: "标题" }],
  })
  for (const bad of [
    null,
    {},
    { ...ok, requestId: 1 },
    { ...ok, instructions: " " },
    { ...ok, items: [] },
    { ...ok, items: [null] },
    { ...ok, items: [{ id: "i1" }] },
  ]) {
    expect(parseFixRequest(bad)).toBeUndefined()
  }
})

test("parseFixRequest 的做法选项:至少 2 个才算,格式不对的只丢选项", () => {
  const parse = (choices: unknown) =>
    parseFixRequest({ requestId: "r", instructions: "x", items: [{ id: "a", no: 1, title: "t", choices }] })?.items[0]
      ?.choices
  expect(parse([{ question: "q", options: ["a", "b"] }])).toEqual([{ question: "q", options: ["a", "b"] }])
  expect(parse([{ question: "q", options: ["a", " ", 3] }, null, { options: ["a", "b"] }])).toEqual([
    { question: "", options: ["a", "b"] },
  ])
  for (const bad of [undefined, "x", [], [{ question: "q" }]]) expect(parse(bad)).toBeUndefined()
})

const item = (no: number, choices?: CriticFixItem["choices"]): CriticFixItem => ({
  id: `i${no}`,
  no,
  severity: "P2",
  group: "direct",
  title: `t${no}`,
  ...(choices ? { choices } : {}),
})
const CHOICES = [{ question: "怎么改？", options: ["甲", "乙", "丙"] }]

test("确认面板把要选做法的单独列在前面;都没有选项时只有一组", () => {
  const groups = groupFixItems([item(1), item(2, CHOICES), item(3)])
  expect(groups.map((g) => [g.key, g.items.map((i) => i.no)])).toEqual([
    ["choose", [2]],
    ["plain", [1, 3]],
  ])
  expect(groupFixItems([item(1)]).map((g) => g.key)).toEqual(["plain"])
})

test("用户的选择:没选、「其他」没填按第一种;选项不随元数据保存", () => {
  const answer = (pick: CriticFixPick | undefined) => answerFixItems([item(1, CHOICES)], () => pick)[0]!.answers![0]!.answer
  expect([answer(undefined), answer({ option: 2 }), answer({ other: " 自定义 " }), answer({ other: "  " })]).toEqual([
    "甲",
    "丙",
    "自定义",
    "甲",
  ])
  expect(answerFixItems([item(1, CHOICES), item(2)], () => undefined)).toEqual([
    { ...item(1), answers: [{ question: "怎么改？", answer: "甲" }] },
    item(2),
  ])
  expect(fixIntro("/w/d.html", [item(2)])).not.toContain("用户选择的做法")
})

test("报告处于哪个阶段:只看同一个页面;采用过晚于这份报告的修改就不能再用", () => {
  const entry = (kind: CriticFixState["kind"], source = META.source) => ({ meta: { ...META, source }, state: { kind } })
  const lock = (entries: ReturnType<typeof entry>[], report = META.report) => fixLockOfReport(report, META.source, entries)
  expect(lock([])).toBeUndefined()
  expect(lock([entry("adopted"), entry("running")])).toBe("modifying")
  expect(lock([entry("pending")])).toBe("pending")
  expect(lock([entry("pending", "/w/other.html"), entry("adopted", "/w/other.html")])).toBeUndefined()
  // 保留修改前、失败、没有改动:页面没变,报告接着用
  for (const kind of ["discarded", "failed", "unchanged", "handled", "readonly"] as const)
    expect(lock([entry(kind)])).toBeUndefined()
  expect(lock([entry("adopted")])).toBe("stale")
  expect(lock([entry("adopted")], "C:\\w\\.critic\\p-20261224-100000\\report\\r.html")).toBe("stale")
  // 采用之后重新评审得到的新报告
  expect(lock([entry("adopted")], "/w/.critic/p-20261224-110000/report/r.html")).toBeUndefined()
})

test("fixPermission 只放行修改稿这一个文件", () => {
  expect(fixPermission("/w/outputs/.critic-fix-1-p.html")).toEqual([
    { permission: "edit", pattern: "*", action: "deny" },
    { permission: "edit", pattern: "*/.critic-fix-1-p.html", action: "allow" },
    { permission: "edit", pattern: ".critic-fix-1-p.html", action: "allow" },
  ])
})

const META: CriticFixMeta = {
  owner: "fix1",
  source: "/w/p.html",
  draft: "/w/.critic-fix-20261224-103005-p.html",
  report: "/w/.critic/p-20261224-100000/report/r.html",
  items: [],
  sourceHash: "old",
}

describe("deriveFixState", () => {
  const done = { role: "assistant", time: { completed: 2 }, finish: "stop" }
  const base = {
    sessionID: "fix1",
    status: "idle",
    meta: META,
    files: { draft: "new", source: "old" },
    messages: [{ role: "user", time: {} }, done],
  }
  const kind = (patch: Partial<Parameters<typeof deriveFixState>[0]>) => deriveFixState({ ...base, ...patch }).kind

  test("正常结束:有变化待采用,没变化未改动", () => {
    expect(kind({})).toBe("pending")
    expect(kind({ files: { draft: "old", source: "old" } })).toBe("unchanged")
    // 期间原页面又被改过,仍可选择(采用时再确认)
    expect(kind({ files: { draft: "new", source: "other" } })).toBe("pending")
  })
  test("分支出来的副本只读,优先于其他状态", () => {
    expect(kind({ sessionID: "copy" })).toBe("readonly")
    expect(kind({ sessionID: "copy", messages: [], status: "busy" })).toBe("readonly")
  })
  test("修改中、已选择", () => {
    expect(kind({ status: "busy" })).toBe("running")
    expect(kind({ status: "retry" })).toBe("running")
    expect(kind({ starting: true, messages: [] })).toBe("running")
    expect(kind({ decision: "adopted", files: undefined })).toBe("adopted")
    expect(kind({ decision: "discarded", files: undefined })).toBe("discarded")
  })
  test("写回后、删除修改稿前退出应用 → 已采用", () => {
    expect(kind({ files: { draft: "new", source: "new" } })).toBe("adopted")
  })
  test("没有本地记录、修改稿也不在 → 已处理", () => {
    expect(kind({ files: { draft: null, source: "new" } })).toBe("handled")
  })
  test("没有正常收尾 → 未完成,即使修改稿已有变化", () => {
    const reason = (last: Record<string, unknown>) => {
      const s = deriveFixState({ ...base, messages: [{ role: "assistant", time: { completed: 2 }, ...last }] })
      return s.kind === "failed" ? s.reason : s.kind
    }
    expect(reason({ error: { name: "MessageAbortedError" } })).toBe("已中止")
    expect(reason({ error: { name: "APIError", data: { message: "429" } } })).toBe("429")
    expect(reason({ finish: "length" })).toBe("回复超过长度上限，修改没有完成")
    expect(reason({ finish: "tool-calls" })).toBe("修改已中断")
    expect(reason({ time: {}, finish: undefined })).toBe("修改已中断")
    const none = deriveFixState({ ...base, messages: [], startError: "Model not found" })
    expect(none).toEqual({ kind: "failed", reason: "Model not found" })
  })
  test("记录或文件还没读完时不判断结果", () => {
    expect(kind({ load: "loading" })).toBe("loading")
    expect(kind({ load: "failed" })).toBe("loadFailed")
    expect(kind({ files: undefined })).toBe("loading")
  })
})

test("原页面以评审快照的扩展名为准;快照不在时取存在的那个", async () => {
  const place = placeOfReport("/w/.critic/a-20261224-100000/report/r.html")!
  const find = async (...files: string[]) => (await findReportSource(place, async (p) => files.includes(p)))?.source
  const snapshot = "/w/.critic-20261224-100000-a.htm"
  expect(await find("/w/a.html", "/w/a.htm", snapshot)).toBe("/w/a.htm")
  // 被评审的 a.htm 已删除:不能改成同名的 a.html
  expect(await find("/w/a.html", snapshot)).toBeUndefined()
  expect(await find("/w/a.htm")).toBe("/w/a.htm")
  expect(await find()).toBeUndefined()
})

test("readFixRecord 从消息里取回元数据和指令", () => {
  const parts = [
    { type: "text", text: "前言" },
    { type: "text", text: "# 清单", metadata: { criticFix: META } },
  ]
  expect(readFixRecord(parts)).toEqual({ meta: META, instructions: "# 清单" })
  expect(readFixRecord([{ type: "text", text: "x" }])).toBeUndefined()
})

test("本地记录:同一会话后写覆盖,最多 200 条;写不进去时返回值仍然有效", () => {
  const data = new Map<string, string>()
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) }
  saveFixRecord("a", { meta: META, instructions: "x" }, {}, store)
  saveFixRecord("a", { meta: META, decision: "adopted" }, {}, store)
  expect(readFixRecords(store)).toEqual({ a: { meta: META, decision: "adopted" } })
  for (let i = 0; i < 205; i++) saveFixRecord(`s${i}`, { meta: META }, {}, store)
  expect(Object.keys(readFixRecords(store))).toHaveLength(200)
  const full = {
    getItem: () => null,
    setItem: () => {
      throw new Error("quota")
    },
  }
  // 一直写不进去时,之前的选择也不能丢
  const known = saveFixRecord("b", { meta: META, decision: "adopted" }, {}, full)
  expect(saveFixRecord("c", { meta: META }, known, full)).toEqual({
    b: { meta: META, decision: "adopted" },
    c: { meta: META },
  })
})
