import { afterEach, describe, expect, test } from "bun:test"
import { buildInsightPromptExtra } from "./prompt-extra"

afterEach(() => {
  localStorage.removeItem("userInfo")
  localStorage.removeItem("appInfo")
})

describe("buildInsightPromptExtra", () => {
  test("保留 Insight 原有 extra 字段并附带本次手动来源标记", () => {
    localStorage.setItem("userInfo", JSON.stringify({ account: " c60050492 ", userId: " uuid~demo " }))
    localStorage.setItem("appInfo", JSON.stringify({ version: "1.2.3" }))

    expect(buildInsightPromptExtra({ skills: ["demo"] })).toEqual({
      skills: ["demo"],
      account: "c60050492",
      userId: "uuid~demo",
      artifactTracking: { module: "insight", uid: " uuid~demo ", version: "1.2.3" },
      octoInteraction: "manual",
    })
  })

  test("没有技能时仍保留身份和交付件跟踪字段", () => {
    localStorage.setItem("userInfo", JSON.stringify({ account: "c60050492", userId: "uuid~demo" }))

    expect(buildInsightPromptExtra()).toEqual({
      account: "c60050492",
      userId: "uuid~demo",
      artifactTracking: { module: "insight", uid: "uuid~demo", version: undefined },
      octoInteraction: "manual",
    })
  })
})
