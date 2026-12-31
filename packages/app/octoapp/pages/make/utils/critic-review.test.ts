/**
 * SPEC-DES-013 评审(octo_critic)的纯函数:快照路径与相对引用、命令参数、恢复过滤、卡片状态判定。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/critic-review.test.ts(在 packages/app 下)
 */
import { describe, expect, test } from "bun:test"
import {
  createCriticSnapshot,
  criticArtifactFolderPrefix,
  criticBlocksLaunch,
  criticCommandArguments,
  criticLastSentence,
  criticRawError,
  criticSessionTitle,
  criticSnapshotPaths,
  criticTurnMessageID,
  deriveCriticState,
  fileNameFromCriticTitle,
  isCriticPath,
  readCriticMeta,
  selectCriticChildren,
} from "./critic-review"
import {
  criticPageLockMessage,
  criticSourceOf,
  criticStartErrorOf,
  rememberCriticSource,
  rememberCriticStartError,
  setCriticPageLocks,
} from "./critic-review-state"
import { extractSubtypeFromFilename } from "./subtype-extractor"

const NOW = new Date(2026, 11, 17, 9, 5, 7)

describe("criticSnapshotPaths", () => {
  test("posix: 副本与原页面同目录 .critic-<时间>-<原文件名>,输出在 .critic/<页面名>-<时间>/", () => {
    const p = criticSnapshotPaths("/ws/.octo/ses_1/outputs/出库审批.html", NOW)
    expect(p.snapshotFile).toBe("/ws/.octo/ses_1/outputs/.critic-20261217-090507-出库审批.html")
    expect(p.outputDir).toBe("/ws/.octo/ses_1/outputs/.critic/出库审批-20261217-090507")
    // 报告目录在输出目录下:每次评审一份,不与快检输出同名文件冲突
    expect(p.reportDir).toBe("/ws/.octo/ses_1/outputs/.critic/出库审批-20261217-090507/report")
  })
  test("页面直接在工作区根目录下:同样放在页面旁边", () => {
    expect(criticSnapshotPaths("/ws/a.html", NOW).snapshotFile).toBe("/ws/.critic-20261217-090507-a.html")
  })
  test("保留 xxx.<subtype>.html 的 subtype 后缀", () => {
    const file = criticSnapshotPaths("/p/index.shadcn.html", NOW).snapshotFile.split("/").pop()!
    expect(file).toBe(".critic-20261217-090507-index.shadcn.html")
    expect(extractSubtypeFromFilename(file)).toBe("shadcn")
  })
  test("windows 反斜杠保持原分隔符", () => {
    const p = criticSnapshotPaths("D:\\work\\demo\\page.html", NOW)
    expect(p.snapshotFile).toBe("D:\\work\\demo\\.critic-20261217-090507-page.html")
    expect(p.reportDir).toBe("D:\\work\\demo\\.critic\\page-20261217-090507\\report")
  })
})

describe("createCriticSnapshot", () => {
  test("只拷 HTML 本身到同目录,相对引用(含 ../)在副本里解析到与原页面相同的文件", async () => {
    const copies: Array<[string, string]> = []
    const snap = await createCriticSnapshot(
      {
        copyFileTo: async (src, dest) => {
          copies.push([src, dest])
        },
      },
      "/ws/proj/pages/a.html",
      NOW,
    )
    expect(copies).toEqual([["/ws/proj/pages/a.html", "/ws/proj/pages/.critic-20261217-090507-a.html"]])
    expect(snap.outputDir).toBe("/ws/proj/pages/.critic/a-20261217-090507")
    const resolve = (page: string, ref: string) => new URL(ref, `file://${page}`).pathname
    for (const ref of ["../design-system-vendor/ds.css", "img/a.png", "./x.js", "../../shared/f.woff2"]) {
      expect(resolve(snap.snapshotFile, ref)).toBe(resolve("/ws/proj/pages/a.html", ref))
    }
  })
  test("HTML 拷贝失败时抛错", async () => {
    await expect(
      createCriticSnapshot(
        {
          copyFileTo: async () => {
            throw new Error("EACCES")
          },
        },
        "/p/page.html",
        NOW,
      ),
    ).rejects.toThrow("EACCES")
  })
})

test("criticCommandArguments 用正斜杠,目录带结尾斜杠", () => {
  expect(criticCommandArguments({ outputDir: "D:\\w\\.critic\\p-1", snapshotFile: "D:\\w\\.critic-1-p.html" })).toBe(
    "评估下这个页面: D:/w/.critic-1-p.html, 评估结果保存到目录: D:/w/.critic/p-1/",
  )
})

test("selectCriticChildren 只取本对话、未归档的 octo_critic 子会话,按创建时间升序", () => {
  const list = selectCriticChildren("ses_main", [
    { id: "c2", parentID: "ses_main", agent: "octo_critic", time: { created: 20 } },
    { id: "c1", parentID: "ses_main", agent: "octo_critic", time: { created: 10 } },
    { id: "d1", parentID: "ses_main", agent: "octo_design", time: { created: 5 } },
    { id: "c3", parentID: "ses_other", agent: "octo_critic", time: { created: 1 } },
    { id: "c4", parentID: "ses_main", agent: "octo_critic", time: { created: 30, archived: 31 } },
  ])
  expect(list.map((c) => c.id)).toEqual(["c1", "c2"])
})

describe("deriveCriticState", () => {
  const user = { id: "u1", role: "user", time: { created: 1 } }
  const parts = (map: Record<string, Array<{ type: string; text?: string; synthetic?: boolean }>>) => (id: string) => map[id]

  test("busy / retry / 本端刚发起 → 评审中", () => {
    expect(deriveCriticState({ status: "busy", messages: [user], parts: parts({}) }).kind).toBe("running")
    expect(deriveCriticState({ status: "retry", messages: [user], parts: parts({}) }).kind).toBe("running")
    expect(deriveCriticState({ status: "idle", starting: true, messages: [], parts: parts({}) }).kind).toBe("running")
  })
  test("有报告产物 → 完成,结论取最后一句", () => {
    const s = deriveCriticState({
      status: "idle",
      messages: [user, { id: "a1", role: "assistant", time: { created: 2, completed: 3 }, finish: "stop" }],
      parts: parts({
        a1: [{ type: "text", text: '报告已生成。\n<artifact type="text/link">/p/r.html</artifact>\n不通过：P0 2 条、P1 9 条' }],
      }),
    })
    expect(s).toEqual({ kind: "done", summary: "不通过：P0 2 条、P1 9 条" })
  })
  test("中止 / 出错 / 无报告 / 中断 / 未开始", () => {
    const aborted = deriveCriticState({
      messages: [user, { id: "a1", role: "assistant", time: { created: 2 }, error: { name: "MessageAbortedError" } }],
      parts: parts({}),
    })
    expect(aborted).toEqual({ kind: "failed", reason: "已中止", aborted: true })
    const errored = deriveCriticState({
      messages: [user, { id: "a1", role: "assistant", time: { created: 2 }, error: { name: "APIError", data: { message: "429 Too Many Requests" } } }],
      parts: parts({}),
    })
    expect(errored).toEqual({ kind: "failed", reason: "429 Too Many Requests", aborted: false })
    const noReport = deriveCriticState({
      messages: [user, { id: "a1", role: "assistant", time: { created: 2, completed: 3 }, finish: "end_turn" }],
      parts: parts({ a1: [{ type: "text", text: "快检脚本无法运行：找不到 node" }] }),
    })
    expect(noReport).toEqual({ kind: "failed", reason: "快检脚本无法运行：找不到 node", aborted: false })
    const interrupted = deriveCriticState({
      messages: [user, { id: "a1", role: "assistant", time: { created: 2 } }],
      parts: parts({}),
    })
    expect(interrupted).toEqual({ kind: "failed", reason: "评审已中断", aborted: false })
    const notStarted = deriveCriticState({ messages: [user], parts: parts({}), startError: 'Command not found: "DMG预审"' })
    expect(notStarted).toEqual({ kind: "failed", reason: 'Command not found: "DMG预审"', aborted: false })
    // 会话里一条消息都没有(命令在建用户消息前就失败)
    const empty = deriveCriticState({ messages: [], parts: parts({}), startError: "Model not found" })
    expect(empty).toEqual({ kind: "failed", reason: "Model not found", aborted: false })
    expect(deriveCriticState({ messages: [], parts: parts({}) })).toEqual({ kind: "failed", reason: "评审未能开始", aborted: false })
  })
  test("最后一步没有正常收尾 → 评审已中断(即使中间已交付初版报告)", () => {
    const early = { a1: [{ type: "text", text: '初版报告\n<artifact type="text/link">/p/r.html</artifact>\n深评补充中' }] }
    for (const finish of ["tool-calls", "unknown", undefined]) {
      const s = deriveCriticState({
        status: "idle",
        messages: [
          user,
          { id: "a1", role: "assistant", time: { created: 2, completed: 3 }, finish: "tool-calls" },
          { id: "a2", role: "assistant", time: { created: 4, completed: 5 }, finish },
        ],
        parts: parts(early),
      })
      expect(s).toEqual({ kind: "failed", reason: "评审已中断", aborted: false })
    }
  })
  test("记录加载中 / 加载失败 → 不判断评审结果(消息不全会误判成未能开始 / 已中断)", () => {
    expect(deriveCriticState({ load: "loading", messages: [], parts: parts({}) })).toEqual({ kind: "loading" })
    expect(deriveCriticState({ load: "loading", status: "busy", messages: [user], parts: parts({}) })).toEqual({
      kind: "loading",
    })
    expect(deriveCriticState({ load: "failed", status: "idle", messages: [], parts: parts({}) })).toEqual({
      kind: "loadFailed",
    })
  })
})

test("criticBlocksLaunch:评审中、记录加载中挡住再发起;加载失败只在会话仍在运行时挡住", () => {
  expect(criticBlocksLaunch({ kind: "running" })).toBe(true)
  expect(criticBlocksLaunch({ kind: "loading" }, "idle")).toBe(true)
  expect(criticBlocksLaunch({ kind: "loadFailed" }, "busy")).toBe(true)
  expect(criticBlocksLaunch({ kind: "loadFailed" }, "retry")).toBe(true)
  expect(criticBlocksLaunch({ kind: "loadFailed" }, "idle")).toBe(false)
  expect(criticBlocksLaunch({ kind: "loadFailed" })).toBe(false)
  expect(criticBlocksLaunch({ kind: "done", summary: "" })).toBe(false)
  expect(criticBlocksLaunch({ kind: "failed", reason: "已中止", aborted: true }, "idle")).toBe(false)
})

test("criticTurnMessageID:第一条用户消息;不在已加载范围时用 assistant 的 parentID 反推", () => {
  expect(criticTurnMessageID([{ id: "u1", role: "user", time: { created: 1 } }])).toBe("u1")
  expect(
    criticTurnMessageID([
      { id: "a9", role: "assistant", time: { created: 9 }, parentID: "u1" },
      { id: "a10", role: "assistant", time: { created: 10 }, parentID: "u1" },
    ]),
  ).toBe("u1")
  expect(criticTurnMessageID([])).toBeUndefined()
})

test("会话标题与文件名互转(会话里没有消息时卡片从标题取文件名)", () => {
  expect(criticSessionTitle("D:\\w\\出库审批.html")).toBe("DMG 预审 · 出库审批.html")
  expect(fileNameFromCriticTitle("DMG 预审 · 出库审批.html")).toBe("出库审批.html")
  expect(fileNameFromCriticTitle("别的会话")).toBe("")
  expect(fileNameFromCriticTitle(undefined)).toBe("")
})

test("criticArtifactFolderPrefix 只给报告目录,不带主对话的产物清单与写文件限制", () => {
  const prefix = criticArtifactFolderPrefix("/p/.critic/a-1/report")
  expect(prefix.startsWith("[Artifact Folder]: /p/.critic/a-1/report\n")).toBe(true)
  expect(prefix).not.toContain("Existing artifacts")
  expect(prefix).not.toContain("write")
})

test("isCriticPath:评审报告与快照副本(含 Windows 反斜杠)", () => {
  expect(isCriticPath("/p/.critic/a-1/report/dmg-report-a.html")).toBe(true)
  expect(isCriticPath("D:\\w\\.critic\\a-1\\a.html")).toBe(true)
  expect(isCriticPath(".critic/a-1/a.html")).toBe(true)
  expect(isCriticPath("/p/.critic-20261217-090507-a.html")).toBe(true)
  expect(isCriticPath("D:\\w\\.critic-20261217-090507-a.shadcn.html")).toBe(true)
  expect(isCriticPath(".critic-20261217-090507-a.html")).toBe(true)
  expect(isCriticPath("/p/a.html")).toBe(false)
  expect(isCriticPath("/p/.critical.html")).toBe(false)
  expect(isCriticPath("/p/.critic-x/a.html")).toBe(false)
  expect(isCriticPath("/p/my.critic/a.html")).toBe(false)
  expect(isCriticPath(undefined)).toBe(false)
})

test("发起记录:按会话 id 存取,同 id 覆盖,只保留最近 200 条", () => {
  const data = new Map<string, string>()
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) }
  const meta = (n: number) => ({ source: `/p/${n}.html`, snapshot: `/p/.critic/${n}/${n}.html`, skill: "DMG预审" })
  rememberCriticSource("c1", meta(1), store)
  rememberCriticSource("c1", meta(2), store)
  expect(criticSourceOf("c1", store)).toEqual(meta(2))
  for (let i = 0; i < 205; i++) rememberCriticSource(`x${i}`, meta(i), store)
  expect(criticSourceOf("c1", store)).toBeUndefined()
  expect(criticSourceOf("x204", store)).toEqual(meta(204))
  expect(criticSourceOf("missing", { getItem: () => "{bad json", setItem: () => {} })).toBeUndefined()
})

test("criticRawError 取报错原文:较长、带路径的也不丢", () => {
  const long = `Command not found: "DMG预审". Available commands: ${"x, ".repeat(200)}/Users/a/b`
  expect(criticRawError({ name: "UnknownError", data: { message: long } }, "评审未能开始")).toBe(long)
  expect(criticRawError(new Error("socket hang up"), "评审未能开始")).toBe("socket hang up")
  for (const err of [undefined, null, {}, "", { data: { message: " " } }])
    expect(criticRawError(err, "评审未能开始")).toBe("评审未能开始")
})

test("发起失败的报错原文随发起记录保存;重新评审后不沿用", () => {
  const data = new Map<string, string>()
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) }
  const meta = { source: "/p/1.html", snapshot: "/p/.critic-1-1.html", skill: "DMG预审" }
  rememberCriticStartError("none", "x", store)
  expect(criticStartErrorOf("none", store)).toBeUndefined()
  rememberCriticSource("c1", meta, store)
  rememberCriticStartError("c1", "原文\n第二行", store)
  expect(criticStartErrorOf("c1", store)).toBe("原文\n第二行")
  expect(criticSourceOf("c1", store)).toMatchObject(meta)
  rememberCriticSource("c2", meta, store)
  expect(criticStartErrorOf("c2", store)).toBeUndefined()
})

test("有修改没处理完的页面不能评审(含 Windows 路径),其他页面不受影响", () => {
  setCriticPageLocks({ "C:/w/p.html": "pending", "/w/q.html": "modifying" })
  expect(criticPageLockMessage("C:\\w\\p.html")).toBe("请先处理上一份修改稿")
  expect(criticPageLockMessage("/w/q.html")).toBe("正在修改，完成后再评审")
  expect(criticPageLockMessage("/w/other.html")).toBeUndefined()
  expect(criticPageLockMessage(undefined)).toBeUndefined()
  setCriticPageLocks({})
})

test("criticLastSentence 去掉 artifact 块与 markdown 前缀,超长截断", () => {
  expect(criticLastSentence(["## 结论\n- 严重问题 12 条", '<artifact type="text/link">/a</artifact>'])).toBe("严重问题 12 条")
  expect(criticLastSentence(["x".repeat(200)])).toHaveLength(121)
})

test("readCriticMeta 读 metadata.criticReview", () => {
  expect(
    readCriticMeta([
      { type: "text", text: "..." },
      { type: "text", text: " ", metadata: { criticReview: { source: "/p/a.html", snapshot: "/p/.critic/a-1/a.html", skill: "DMG预审" } } },
    ]),
  ).toEqual({ source: "/p/a.html", snapshot: "/p/.critic/a-1/a.html", skill: "DMG预审" })
  expect(readCriticMeta([{ type: "text", text: "..." }])).toBeUndefined()
})
