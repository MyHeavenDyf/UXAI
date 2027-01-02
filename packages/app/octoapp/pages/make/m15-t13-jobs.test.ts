import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T13 background jobs", () => {
  test("both make and insight mount the workflow and collaboration entries", async () => {
    const make = await read("./index.tsx")
    const insight = await read("../insight/index.tsx")
    expect(make).toContain("<NativeWorkflowPanel")
    expect(make).toContain("<NativeCollabPanel")
    expect(insight).toContain("<NativeWorkflowPanel")
    expect(insight).toContain("<NativeCollabPanel")
  })

  test("the collaboration job list deduplicates by native job id and shows owner and detail", async () => {
    const panel = (await Promise.all([
      read("../../components/collab-panel/index.tsx"),
      read("../../components/collab-panel/job-section.tsx"),
    ])).join("\n")
    expect(panel).toContain("dedupeJobs(merged)")
    expect(panel).toContain("native.jobs.owner")
    expect(panel).toContain("native.jobs.detail")
    expect(panel).toContain("jobRead(")
    expect(panel).toContain("outputOmitted")
    expect(panel).toContain("stopConfirmed")
    expect(panel).toContain("stopUnknown")
  })
})
