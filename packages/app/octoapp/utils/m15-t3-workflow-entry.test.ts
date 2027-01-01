import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T3 workflow entry wiring", () => {
  test("the make composer offers /workflow and the plus menu only while the tool is mounted", async () => {
    const source = await read("../pages/make/index.tsx")
    expect(source).toContain('id: "builtin.workflow"')
    expect(source).toContain("createWorkflowAvailability")
    expect(source).toContain("workflowEntryAvailable")
    expect(source).toContain("toggleWorkflowIntent")
    // C02: the hidden intent part is only built from an available entry.
    expect(source).toContain("workflowIntentPart(activeWorkflowIntent())")
    expect(source).not.toContain("workflowIntentPart(workflowIntent())")
    expect(source).toContain("WorkflowIntentChip")
    // The plus menu item and its slot are gated, never unconditional.
    expect(source).toContain('...(workflowEntryAvailable() ? ["workflow"] : [])')
    expect(source).toContain("...(workflowEntryAvailable() ? [workflowAddonSlot] : [])")
    expect(source).not.toContain('"patternPage", "workflow", "plugins"')
    expect(source).toContain("pluginsAddonSlot")
    expect(source).toContain('DialogSettings initialTab="plugins"')
    expect(source).toContain("<NativeWorkflowPanel")
    expect(source).toContain("toolAvailable={workflowEntryAvailable()}")
  })

  test("the insight composer offers /workflow and the plus menu only while the tool is mounted", async () => {
    const source = await read("../pages/insight/index.tsx")
    expect(source).toContain('trigger: "workflow"')
    expect(source).toContain("createWorkflowAvailability")
    expect(source).toContain("workflowEntryAvailable")
    expect(source).toContain("toggleWorkflowIntent")
    expect(source).toContain("workflowIntentPart(commandDraft.workflow)")
    expect(source).toContain("workflowIntentText(activeWorkflowIntent())")
    expect(source).toContain("WorkflowIntentChip")
    expect(source).toContain("onOpenPlugins")
    expect(source).toContain("workflowAvailable={workflowEntryAvailable()}")
    expect(source).toContain("<NativeWorkflowPanel")
    expect(source).toContain("toolAvailable={workflowEntryAvailable()}")
  })

  test("the insight addon menu exposes the workflow slot only while the tool is mounted", async () => {
    const source = await read("../pages/insight/components/insight-addon-menu.tsx")
    expect(source).toContain('key: "workflow"')
    expect(source).toContain('key: "plugins"')
    expect(source).toContain("props.workflowAvailable")
    expect(source).toContain('...(props.workflowAvailable ? ["workflow"] : [])')
    expect(source).not.toContain('"assetLibrary", "workflow", "plugins"')
    expect(source).toContain("onOpenPlugins={props.onOpenPlugins}")
    expect(source).toContain("onWorkflowIntent")
  })

  test("the workflow panel reads durable history and live events, and never invents runs", async () => {
    const panel = await read("../components/native-workflow-panel.tsx")
    const projection = await read("./workflow-runs.ts")
    expect(panel).toContain("composition.workflowTrace")
    expect(panel).toContain(".events(")
    expect(panel).toContain("tool-workflow/")
    expect(panel).toContain("data-workflow-unavailable")
    expect(panel).toContain("native.workflow.unavailable")
    expect(panel).not.toContain("workflowEngine")
    expect(panel).not.toContain("Math.random")
    expect(projection).toContain("tool-workflow/run-start")
    expect(projection).toContain("tool-workflow/agent-start")
    expect(projection).toContain("tool-workflow/agent-end")
    expect(projection).toContain("tool-workflow/run-end")
    expect(projection).toContain("as job")
    expect(projection).not.toContain("Math.random")
  })
})
