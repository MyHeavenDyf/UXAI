import { describe, expect, test } from "bun:test"
import { workspaceChangeFiles } from "./workspace-change-files"

const summary = (cwd: string, files: Array<{ path: string; present?: boolean }>) => ({ cwd, files })

describe("workspaceChangeFiles", () => {
  test("keeps only the summaries that belong to the turn", () => {
    const changes = [
      { messageID: "msg_1", summary: summary("/ws", [{ path: "output/a.md" }]) },
      { messageID: "msg_2", summary: summary("/ws", [{ path: "output/b.md" }]) },
    ]
    expect(workspaceChangeFiles(changes, "msg_2")).toEqual([{ path: "/ws/output/b.md", present: true }])
  })

  test("resolves relative paths against the summary's working directory", () => {
    const changes = [{ messageID: "msg_1", summary: summary("/ws/project", [{ path: "./output/a.md" }]) }]
    expect(workspaceChangeFiles(changes, "msg_1")).toEqual([{ path: "/ws/project/output/a.md", present: true }])
  })

  test("keeps an absolute path as it is", () => {
    const changes = [{ messageID: "msg_1", summary: summary("/ws", [{ path: "/elsewhere/a.md" }]) }]
    expect(workspaceChangeFiles(changes, "msg_1")).toEqual([{ path: "/elsewhere/a.md", present: true }])
  })

  test("marks a file the turn deleted after writing it", () => {
    const changes = [{ messageID: "msg_1", summary: summary("/ws", [{ path: "a.md", present: false }]) }]
    expect(workspaceChangeFiles(changes, "msg_1")).toEqual([{ path: "/ws/a.md", present: false }])
  })

  test("skips a summary DSH never filled in and a turn without a summary", () => {
    const changes = [
      { messageID: "msg_1", summary: null },
      { messageID: "msg_1", summary: summary("/ws", []) },
    ]
    expect(workspaceChangeFiles(changes, "msg_1")).toEqual([])
  })

  test("answers empty when no summary names the turn", () => {
    const changes = [{ messageID: "msg_2", summary: summary("/ws", [{ path: "a.md" }]) }]
    expect(workspaceChangeFiles(changes, "msg_1")).toEqual([])
  })
})
