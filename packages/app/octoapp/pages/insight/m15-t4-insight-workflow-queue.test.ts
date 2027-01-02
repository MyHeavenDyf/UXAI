import { describe, expect, test } from "bun:test"

const source = await Bun.file(new URL("./index.tsx", import.meta.url)).text()

describe("M15 T4 insight workflow queue snapshot", () => {
  test("a busy enqueue carries the workflow selection and clears it only after the item is queued", () => {
    const start = source.indexOf("if (isWorking()) {")
    const end = source.indexOf("const teamOnFirstTurn", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const body = source.slice(start, end)
    expect(body).toContain("workflow: activeWorkflowIntent(),")
    expect(body).toContain("setWorkflowIntent(null)")
    expect(body.indexOf("workflow: activeWorkflowIntent()")).toBeLessThan(body.indexOf("setWorkflowIntent(null)"))
  })

  test("editing a queued item restores workflow and plugin intent into an empty composer", () => {
    const start = source.indexOf("function removeQueued(")
    const end = source.indexOf("async function steerQueued(", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const body = source.slice(start, end)
    expect(body).toContain("setPluginToolSelection(item.pluginTool)")
    expect(body).toContain("setWorkflowIntent(item.workflow)")
  })
})
