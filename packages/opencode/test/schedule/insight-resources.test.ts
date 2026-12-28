import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { tmpdir } from "node:os"
import { captureScheduledResources, deliverResources, scheduledResources } from "@/schedule/insight-resources"

test("only completed MCP resource cards for the scheduled session are handed to the desktop", async () => {
  const session = "ses_insight"
  const files = new Map<string, string>()
  scheduledResources.set(session, { files, tasks: new Set() })
  try {
    const link = {
      type: "resource_link",
      uri: "https://example.test/report",
      name: "report",
      mimeType: "text/markdown",
    }
    const result = { structuredContent: { task_id: "t", status: "completed" }, content: [link] }
    captureScheduledResources("other", "get_task_result", result)
    captureScheduledResources(session, "uxr-tool_stop_task", result)
    captureScheduledResources(session, "get_task_result", { ...result, isError: true })
    captureScheduledResources(session, "get_task_result", {
      ...result,
      structuredContent: { task_id: "t", status: "processing" },
    })
    captureScheduledResources(session, "tool", {
      content: [
        { ...link, uri: "file:///unsafe" },
        { ...link, name: "../escape.md" },
        { type: "text", text: link.uri },
      ],
    })
    expect(files.size).toBe(0)
    captureScheduledResources(session, "get_task_result", { content: [{ type: "text", text: JSON.stringify(result) }] })
    expect(files.get(link.uri)).toBe("report.md")
    captureScheduledResources(session, "get_task_result", {
      ...result,
      content: [{ ...link, uri: link.uri + "?new-signature" }],
    })
    captureScheduledResources(session, "tool", {
      content: [{ ...link, uri: "https://example.test/two", name: "two.pdf" }],
    })
    expect(files.size).toBe(2)

    const port = Object.assign(new EventEmitter(), {
      postMessage(message: unknown) {
        expect(message).toMatchObject({ type: "schedule-resources", sessionID: session, files: Array.from(files) })
        const type = "schedule-resources-result"
        port.emit("message", { data: { type, id: "unrelated", ok: false } })
        port.emit("message", { data: { type, id: (message as { id: string }).id, ok: true } })
      },
    })
    await deliverResources(tmpdir(), session, files, port)
    expect(port.listenerCount("message")).toBe(0)
  } finally {
    scheduledResources.delete(session)
  }
})
