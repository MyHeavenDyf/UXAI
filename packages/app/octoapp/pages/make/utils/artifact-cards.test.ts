import { describe, expect, test } from "bun:test"
import {
  getArtifactParseCacheStatsForTest,
  parseAllArtifactsFromText,
  resetArtifactParseCacheForTest,
} from "./artifact-cards"

describe("parseAllArtifactsFromText version cache", () => {
  test("相同内容重复解析命中缓存并返回一致结果", () => {
    resetArtifactParseCacheForTest()
    const text = '<artifact type="html" title="登录页"><html><body>ok</body></html></artifact>'
    const first = parseAllArtifactsFromText(text)
    const second = parseAllArtifactsFromText(text)
    expect(second).toBe(first)
    expect(second.map((item) => item.title)).toEqual(["登录页"])
    expect(getArtifactParseCacheStatsForTest()).toMatchObject({ hits: 1, misses: 1, size: 1 })
  })

  test("内容版本变化后重新解析", () => {
    resetArtifactParseCacheForTest()
    const first = parseAllArtifactsFromText('<artifact type="html" title="A"><html>A</html></artifact>')
    const second = parseAllArtifactsFromText('<artifact type="html" title="B"><html>B</html></artifact>')
    expect(first[0]?.title).toBe("A")
    expect(second[0]?.title).toBe("B")
    expect(getArtifactParseCacheStatsForTest()).toMatchObject({ hits: 0, misses: 2, size: 2 })
  })
})
