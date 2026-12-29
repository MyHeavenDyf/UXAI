import { describe, expect, test } from "bun:test"
import type { Session } from "@opencode-ai/sdk/v2/client"
import { mergeLoadedSessions } from "./session-load"
import { trimSessions } from "./session-trim"

const OLD = 1_000
const session = (id: string, input: { parentID?: string; title?: string } = {}) =>
  ({ id, ...input, time: { created: OLD, updated: OLD } }) as Session

describe("mergeLoadedSessions", () => {
  const viewing = session("z-viewing", { title: "local" })
  const child = session("m-child", { parentID: viewing.id })
  const current = [session("y-other"), child, viewing]
  const active = new Set([viewing.id])
  const loaded = [session("a"), session("b")]
  const ids = (list: Session[]) => list.map((s) => s.id)

  test("列表被截断:并入正在看的主对话,裁剪后它和子会话都在;没在看的不并", () => {
    const merged = mergeLoadedSessions({ loaded, current, active, count: 2, limit: 2, limited: true })
    expect(ids(merged)).toEqual(["a", "b", viewing.id, child.id])
    expect(ids(trimSessions(merged, { limit: 1, permission: {}, active }))).toEqual(["a", child.id, viewing.id])
  })

  test("归档的也占名额:去掉归档后不足上限,仍算被截断", () => {
    const merged = mergeLoadedSessions({ loaded: [session("a")], current, active, count: 2, limit: 2, limited: true })
    expect(ids(merged)).toContain(viewing.id)
  })

  test("列表完整(不足上限,或没有按上限请求)却没有它:已被删除或归档,不并", () => {
    for (const range of [
      { count: 2, limit: 3, limited: true },
      { count: 2, limit: 2, limited: false },
    ]) {
      expect(ids(mergeLoadedSessions({ loaded, current, active, ...range }))).toEqual(["a", "b", child.id])
    }
  })

  test("已在列表里:不重复,以服务端返回的为准", () => {
    const fresh = session(viewing.id, { title: "server" })
    const merged = mergeLoadedSessions({
      loaded: [session("a"), fresh],
      current,
      active,
      count: 2,
      limit: 2,
      limited: true,
    })
    expect(merged.filter((s) => s.id === viewing.id)).toEqual([fresh])
  })
})
