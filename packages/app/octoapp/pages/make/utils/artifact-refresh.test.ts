import { describe, expect, test } from "bun:test"
import { artifactRefreshKey, createArtifactRequestVersion, shouldResetSessionView } from "./artifact-refresh"

describe("artifactRefreshKey", () => {
  const base = { serverUrl: "http://server", directory: "/project/a", projectScope: false, sessionId: "ses_a", path: "", category: null }

  test("Session scope 下切换会话会改变身份,需要重新加载", () => {
    const a = artifactRefreshKey(base)
    const b = artifactRefreshKey({ ...base, sessionId: "ses_b" })
    expect(a).not.toBe(b)
  })

  test("Project scope 下切换会话不改变身份,不重复扫描项目文件树", () => {
    const project = { ...base, projectScope: true }
    const a = artifactRefreshKey(project)
    const b = artifactRefreshKey({ ...project, sessionId: "ses_b" })
    expect(a).toBe(b)
  })

  test("项目目录、路径、分类、Server 变化仍会改变身份", () => {
    const project = { ...base, projectScope: true }
    const key = artifactRefreshKey(project)
    expect(artifactRefreshKey({ ...project, directory: "/project/b" })).not.toBe(key)
    expect(artifactRefreshKey({ ...project, path: "outputs" })).not.toBe(key)
    expect(artifactRefreshKey({ ...project, category: "generated" })).not.toBe(key)
    expect(artifactRefreshKey({ ...project, serverUrl: "http://other" })).not.toBe(key)
  })

  test("Project scope 连续创建/切换 5 个 Session 身份保持不变", () => {
    const project = { ...base, projectScope: true }
    const keys = ["ses_1", "ses_2", "ses_3", "ses_4", "ses_5"].map((sessionId) =>
      artifactRefreshKey({ ...project, sessionId }),
    )
    expect(new Set(keys).size).toBe(1)
  })

  test("面板隐藏与重新可见会改变身份,重新可见时触发刷新", () => {
    const project = { ...base, projectScope: true }
    expect(artifactRefreshKey({ ...project, visible: false })).not.toBe(
      artifactRefreshKey({ ...project, visible: true }),
    )
    expect(artifactRefreshKey({ ...project, visible: true })).toBe(artifactRefreshKey(project))
  })

  test("Session scope 快速切换 5 个 Session 每个都是新身份", () => {
    const keys = ["ses_1", "ses_2", "ses_3", "ses_4", "ses_5"].map((sessionId) =>
      artifactRefreshKey({ ...base, sessionId }),
    )
    expect(new Set(keys).size).toBe(5)
  })
})

describe("createArtifactRequestVersion", () => {
  test("旧请求晚于新请求返回时不能被判定为当前请求", async () => {
    const version = createArtifactRequestVersion()
    const results: string[] = []

    const request = (name: string, delayMs: number) => {
      const token = version.next()
      return new Promise<void>((resolve) => {
        setTimeout(() => {
          if (version.isCurrent(token)) results.push(name)
          resolve()
        }, delayMs)
      })
    }

    // A 先发起但更晚返回;B 后发起且先返回,应只有 B 的结果生效。
    await Promise.all([request("A", 30), request("B", 5)])
    expect(results).toEqual(["B"])
  })

  test("新请求发起后旧请求不能关闭 Loading", () => {
    const version = createArtifactRequestVersion()
    const oldToken = version.next()
    const newToken = version.next()
    expect(version.isCurrent(oldToken)).toBe(false)
    expect(version.isCurrent(newToken)).toBe(true)
  })
})

describe("shouldResetSessionView", () => {
  test("Project scope 下会话切换不重置项目文件树", () => {
    expect(shouldResetSessionView("ses_a", "ses_b", true)).toBe(false)
  })

  test("Session scope 下会话切换需要清理旧会话数据", () => {
    expect(shouldResetSessionView("ses_a", "ses_b", false)).toBe(true)
  })

  test("同一会话不重置", () => {
    expect(shouldResetSessionView("ses_a", "ses_a", false)).toBe(false)
  })
})
