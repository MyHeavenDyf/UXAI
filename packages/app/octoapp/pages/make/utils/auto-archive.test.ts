/**
 * 自动归档直连上传（uploadZipPackage）守卫测试。
 *
 * 独立归档功能（非资产库通道）：登录态直连 POST uploadPackage。
 *
 * 运行: bun test --preload ./happydom.ts ./octoapp/pages/make/utils/auto-archive.test.ts（在 packages/app 下）
 */
import { describe, expect, test } from "bun:test"
import {
  codeArchiveDedupKey,
  enqueueArchiveTask,
  extractDecompressPath,
  interpretDecompressStatus,
  loadArchivePolls,
  notificationContent,
  notificationTitle,
  pageArchiveDedupKey,
  saveArchivePolls,
  uploadZipPackage,
} from "./auto-archive"

describe("uploadZipPackage（自动归档直连上传守卫）", () => {
  const uploadOptions = { name: "a.zip", zipBlob: new Blob(["x"]), sessionTitle: "New session", pageName: "a.html" }

  test("非登录态 → 未登录（守卫先于网络请求）", async () => {
    localStorage.removeItem("uiplusToken")
    localStorage.removeItem("userInfo")
    expect(await uploadZipPackage(uploadOptions)).toEqual({
      success: false,
      message: "未登录",
    })
  })

  test("登录态但 userInfo 缺失 → 用户信息缺失", async () => {
    localStorage.setItem("uiplusToken", "t")
    localStorage.removeItem("userInfo")
    expect(await uploadZipPackage(uploadOptions)).toEqual({
      success: false,
      message: "用户信息缺失",
    })
    localStorage.removeItem("uiplusToken")
  })

  test("userInfo 非法 JSON → 用户信息缺失", async () => {
    localStorage.setItem("uiplusToken", "t")
    localStorage.setItem("userInfo", "{not json")
    expect(await uploadZipPackage(uploadOptions)).toEqual({
      success: false,
      message: "用户信息缺失",
    })
    localStorage.removeItem("uiplusToken")
    localStorage.removeItem("userInfo")
  })

  test("userId 数字形态可解析；BASE_URL 未配置时止步于端点守卫", async () => {
    localStorage.setItem("uiplusToken", "t")
    localStorage.setItem("userInfo", JSON.stringify({ userId: 123 }))
    const result = await uploadZipPackage(uploadOptions)
    // 测试环境无 VITE_OCTO_BASE_URL → 未配置归档服务地址（uuid 解析已通过）
    expect(result).toEqual({ success: false, message: "未配置归档服务地址" })
    localStorage.removeItem("uiplusToken")
    localStorage.removeItem("userInfo")
  })
})

describe("notificationTitle/notificationContent（通知推送消息模板，归档与 fastui 交付通知共用）", () => {
  test("title 模板插值（会话标题含中文/占位名）", () => {
    expect(notificationTitle("落地页设计")).toBe("您的Octo Agent应用【落地页设计】生成任务已完成，请点击详情查看")
    expect(notificationTitle("New session")).toBe("您的Octo Agent应用【New session】生成任务已完成，请点击详情查看")
  })

  test("content 模板：页面原名含 .html 扩展（不剥后缀）", () => {
    expect(notificationContent("落地页设计", "落地页.html")).toBe("【对话】落地页设计 【产物】落地页.html")
    expect(notificationContent("New session", "a.html")).toBe("【对话】New session 【产物】a.html")
  })
})

describe("codeArchiveDedupKey（code 工作区去重 key：路径规范化 + 内容哈希）", () => {
  test("反斜杠/大小写路径容错：同一路径不同写法 key 相同", () => {
    expect(codeArchiveDedupKey("D:\\Proj\\Output\\index.html", "abc")).toBe(
      codeArchiveDedupKey("d:/proj/output/index.html", "abc"),
    )
  })

  test("内容变化 → key 变化（迭代重传语义）；同内容 → key 稳定", () => {
    expect(codeArchiveDedupKey("D:/a/index.html", "v1")).not.toBe(codeArchiveDedupKey("D:/a/index.html", "v2"))
    expect(codeArchiveDedupKey("D:/a/index.html", "v1")).toBe(codeArchiveDedupKey("D:/a/index.html", "v1"))
  })

  test("不同路径 + 相同内容 → key 不同（路径参与 key）", () => {
    expect(codeArchiveDedupKey("D:/a/index.html", "v1")).not.toBe(codeArchiveDedupKey("D:/b/index.html", "v1"))
  })

  test("空内容兜底（checksum 为 undefined → 'empty'）", () => {
    expect(codeArchiveDedupKey("D:/a/index.html", "")).toBe(codeArchiveDedupKey("D:/a/index.html", ""))
    expect(codeArchiveDedupKey("D:/a/index.html", "")).toContain("empty")
  })
})

describe("pageArchiveDedupKey（page 产物去重 key：session 隔离 + ZIP 内容哈希）", () => {
  test("同 session 同内容 → key 稳定；内容变化 → key 变化（迭代重传语义）", () => {
    expect(pageArchiveDedupKey("s1", "v1")).toBe(pageArchiveDedupKey("s1", "v1"))
    expect(pageArchiveDedupKey("s1", "v1")).not.toBe(pageArchiveDedupKey("s1", "v2"))
  })

  test("不同 session 相同内容 → key 不同（session 参与 key，同模板产物互不挤占）", () => {
    expect(pageArchiveDedupKey("s1", "v1")).not.toBe(pageArchiveDedupKey("s2", "v1"))
  })

  test("空内容兜底（checksum 为 undefined → 'empty'）", () => {
    expect(pageArchiveDedupKey("s1", "")).toBe(pageArchiveDedupKey("s1", ""))
    expect(pageArchiveDedupKey("s1", "")).toContain("empty")
  })
})

describe("interpretDecompressStatus（解压状态响应判定）", () => {
  test("content 0/1/2 → processing/success/failed", () => {
    expect(interpretDecompressStatus({ content: 0, errorCode: 200 })).toBe("processing")
    expect(interpretDecompressStatus({ content: 1, errorCode: 200 })).toBe("success")
    expect(interpretDecompressStatus({ content: 2, errorCode: 200 })).toBe("failed")
  })

  test("errorCode 400 → missing（id 不存在，优先于 content）", () => {
    expect(interpretDecompressStatus({ content: 0, errorCode: 400 })).toBe("missing")
    expect(interpretDecompressStatus({ errorCode: 400 })).toBe("missing")
  })

  test("非法 body / null → unknown（按一次异常计数）", () => {
    expect(interpretDecompressStatus(null)).toBe("unknown")
    expect(interpretDecompressStatus(undefined)).toBe("unknown")
    expect(interpretDecompressStatus({})).toBe("unknown")
  })

  test("content 非数字 / 未定义取值 → unknown", () => {
    expect(interpretDecompressStatus({ content: "1", errorCode: 200 })).toBe("unknown")
    expect(interpretDecompressStatus({ content: 3, errorCode: 200 })).toBe("unknown")
  })

  test("新格式：content 为对象 {status, path} → 判定与旧数字同口径（双格式兼容）", () => {
    expect(interpretDecompressStatus({ content: { status: 0, path: "" }, errorCode: 200 })).toBe("processing")
    expect(interpretDecompressStatus({ content: { status: 1, path: "https://cloud/x" }, errorCode: 200 })).toBe("success")
    expect(interpretDecompressStatus({ content: { status: 2 }, errorCode: 200 })).toBe("failed")
  })

  test("新格式畸形：status 非数字 → unknown；errorCode 400 仍优先", () => {
    expect(interpretDecompressStatus({ content: { status: "1" }, errorCode: 200 })).toBe("unknown")
    expect(interpretDecompressStatus({ content: { status: 1 }, errorCode: 400 })).toBe("missing")
  })
})

describe("extractDecompressPath（新格式云推送地址提取）", () => {
  test("content.path 为非空字符串 → 透出", () => {
    expect(extractDecompressPath({ content: { status: 1, path: "https://cloud/x" } })).toBe("https://cloud/x")
  })

  test("path 空/缺失/非字符串 → undefined", () => {
    expect(extractDecompressPath({ content: { status: 1, path: "" } })).toBeUndefined()
    expect(extractDecompressPath({ content: { status: 1 } })).toBeUndefined()
    expect(extractDecompressPath({ content: { status: 1, path: 123 } })).toBeUndefined()
  })

  test("旧数字格式 / null / 无 content → undefined", () => {
    expect(extractDecompressPath({ content: 1, errorCode: 200 })).toBeUndefined()
    expect(extractDecompressPath(null)).toBeUndefined()
    expect(extractDecompressPath({ errorCode: 200 })).toBeUndefined()
  })
})

describe("轮询任务 store（localStorage 持久化助手）", () => {
  const task = (id: number, name: string) => ({ id, name, mode: "normal" as const, startedAt: 1000 })

  test("保存/加载 round-trip", () => {
    localStorage.removeItem("octo:make:auto-archive-polls")
    saveArchivePolls([task(1, "a"), task(2, "b")])
    const loaded = loadArchivePolls()
    expect(loaded).toEqual([task(1, "a"), task(2, "b")])
    localStorage.removeItem("octo:make:auto-archive-polls")
  })

  test("FIFO 截断：超 20 条保留最新", () => {
    localStorage.removeItem("octo:make:auto-archive-polls")
    saveArchivePolls(Array.from({ length: 25 }, (_, i) => task(i, `t${i}`)))
    const loaded = loadArchivePolls()
    expect(loaded.length).toBe(20)
    expect(loaded[0]?.id).toBe(5)
    expect(loaded[19]?.id).toBe(24)
    localStorage.removeItem("octo:make:auto-archive-polls")
  })

  test("store 非法内容 → 加载返回空数组（不抛错）", () => {
    localStorage.setItem("octo:make:auto-archive-polls", "{not json")
    expect(loadArchivePolls()).toEqual([])
    localStorage.setItem("octo:make:auto-archive-polls", '"str"')
    expect(loadArchivePolls()).toEqual([])
    localStorage.removeItem("octo:make:auto-archive-polls")
  })

  test("加载过滤 id 非数字条目（半损坏 store 容错）", () => {
    localStorage.setItem(
      "octo:make:auto-archive-polls",
      JSON.stringify([{ id: "x", name: "bad", mode: "normal", startedAt: 1 }, task(9, "ok")]),
    )
    expect(loadArchivePolls()).toEqual([task(9, "ok")])
    localStorage.removeItem("octo:make:auto-archive-polls")
  })

  test("page 模式任务 round-trip（E 链轮询与 normal/code 同一 store）", () => {
    localStorage.removeItem("octo:make:auto-archive-polls")
    const pageTask = { id: 42, name: "index.page", mode: "page" as const, startedAt: 1000 }
    saveArchivePolls([pageTask])
    expect(loadArchivePolls()).toEqual([pageTask])
    localStorage.removeItem("octo:make:auto-archive-polls")
  })
})

describe("enqueueArchiveTask（归档重活全局受限队列：burst 摊平）", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0))

  test("队列空闲时任务同步启动（pump 在 enqueue 内联执行）", async () => {
    const ran: string[] = []
    enqueueArchiveTask(async () => { ran.push("a") })
    expect(ran).toEqual(["a"])
    await flush()
  })

  test("并发上限 2：第三个任务等第一个完成才启动（FIFO 释放）", async () => {
    const started: number[] = []
    const finish: Array<() => void> = []
    const gate = () => new Promise<void>((resolve) => { finish.push(resolve) })
    enqueueArchiveTask(async () => { started.push(1); await gate() })
    enqueueArchiveTask(async () => { started.push(2); await gate() })
    enqueueArchiveTask(async () => { started.push(3); await gate() })
    expect(started).toEqual([1, 2])
    finish[0]!()
    await flush()
    expect(started).toEqual([1, 2, 3])
    finish[1]!()
    finish[2]!()
    await flush()
  })

  test("单任务抛错不堵泵：槽位释放、后续任务照常执行", async () => {
    const ran: number[] = []
    const finish: Array<() => void> = []
    const gate = () => new Promise<void>((resolve) => { finish.push(resolve) })
    enqueueArchiveTask(async () => { throw new Error("boom") })
    enqueueArchiveTask(async () => { await gate() })
    enqueueArchiveTask(async () => { ran.push(3) })
    await flush()
    expect(ran).toEqual([3])
    finish[0]!()
    await flush()
  })
})
