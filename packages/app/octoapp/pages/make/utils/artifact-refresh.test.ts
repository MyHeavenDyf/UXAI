import { describe, expect, test } from "bun:test"
import { artifactRefreshKey, shouldResetSessionView } from "./artifact-refresh"

describe("artifactRefreshKey", () => {
  const base = { directory: "/project/a", projectScope: false, sessionId: "ses_a", path: "", category: null }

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

  test("项目目录、路径、分类变化仍会改变身份", () => {
    const project = { ...base, projectScope: true }
    const key = artifactRefreshKey(project)
    expect(artifactRefreshKey({ ...project, directory: "/project/b" })).not.toBe(key)
    expect(artifactRefreshKey({ ...project, path: "outputs" })).not.toBe(key)
    expect(artifactRefreshKey({ ...project, category: "generated" })).not.toBe(key)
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
