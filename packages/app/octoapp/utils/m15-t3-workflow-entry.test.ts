import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T3 workflow entry wiring", () => {
  test("the make composer offers /workflow and the plus menu, and mounts the read-only panel", async () => {
    const source = await read("../pages/make/index.tsx")
    expect(source).toContain('id: "builtin.workflow"')
    expect(source).toContain("toggleWorkflowIntent")
    expect(source).toContain("workflowIntentPart(workflowIntent())")
    expect(source).toContain("WorkflowIntentChip")
    expect(source).toContain('items={["skills", "assetLibrary", "designStrategy", "patternPage", "workflow", "plugins", "addAttachment"]}')
    expect(source).toContain("workflowAddonSlot")
    expect(source).toContain("pluginsAddonSlot")
    expect(source).toContain('DialogSettings initialTab="plugins"')
    expect(source).toContain("<NativeWorkflowPanel")
  })

  test("the insight composer offers /workflow and the plus menu, and mounts the read-only panel", async () => {
    const source = await read("../pages/insight/index.tsx")
    expect(source).toContain('trigger: "workflow"')
    expect(source).toContain("toggleWorkflowIntent")
    expect(source).toContain("workflowIntentPart(commandDraft.workflow)")
    expect(source).toContain("workflowIntentText(workflowIntent())")
    expect(source).toContain("WorkflowIntentChip")
    expect(source).toContain("onOpenPlugins")
    expect(source).toContain("<NativeWorkflowPanel")
  })

  test("the insight addon menu exposes the workflow and plugin slots", async () => {
    const source = await read("../pages/insight/components/insight-addon-menu.tsx")
    expect(source).toContain('key: "workflow"')
    expect(source).toContain('key: "plugins"')
    expect(source).toContain('items={["skills", "assetLibrary", "workflow", "plugins", "addAttachment", "insightMcp"]}')
    expect(source).toContain('onOpenPlugins={props.onOpenPlugins}')
    expect(source).toContain("onWorkflowIntent")
  })

  test("the workflow panel reads durable history and live events, and never invents runs", async () => {
    const panel = await read("../components/native-workflow-panel.tsx")
    const projection = await read("./workflow-runs.ts")
    expect(panel).toContain("composition.workflowTrace")
    expect(panel).toContain(".events(")
    expect(panel).toContain("tool-workflow/")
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
