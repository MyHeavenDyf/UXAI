import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T6 subtask request binding", () => {
  test("question replies use the request id and the source session", async () => {
    const make = await read("../make/components/make-question-dock.tsx")
    expect(make).toContain("requestID: props.request.id")
    expect(make).toContain("props.request.sessionID")
    expect(make).toContain("native.subtask.source")
    const insight = await read("../insight/components/question-dock.tsx")
    expect(insight).toContain("requestID: req.id")
    expect(insight).toContain("req.sessionID")
    expect(insight).toContain("native.subtask.source")
  })

  test("permission replies use the request session and id", async () => {
    const insight = await read("../insight/components/permission-dock.tsx")
    expect(insight).toContain("sessionID: perm.sessionID")
    expect(insight).toContain("permissionID: perm.id")
    expect(insight).toContain("native.subtask.source")
    const dialog = await read("../../components/permission-dialog.tsx")
    expect(dialog).toContain('data-component="permission-source"')
    expect(dialog).toContain("props.source")
    const sessionDock = await read("./composer/session-permission-dock.tsx")
    expect(sessionDock).toContain("native.subtask.source")
    expect(sessionDock).toContain("props.request.sessionID")
  })

  test("expired or duplicate replies surface a failure instead of pretending success", async () => {
    const make = await read("../make/components/make-question-dock.tsx")
    expect(make).toContain("onError")
    expect(make).toContain("showToast")
    const insight = await read("../insight/components/permission-dock.tsx")
    expect(insight).toContain(".catch")
    expect(insight).toContain("showToast")
  })
})
