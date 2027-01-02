import { describe, expect, test } from "bun:test"

const read = (relative: string) => Bun.file(new URL(relative, import.meta.url)).text()

describe("M15 T10 teams first turn and member references", () => {
  test("make enables Teams on the root session before the first prompt", async () => {
    const source = await read("./index.tsx")
    expect(source).toContain("pendingTeamEnabled")
    expect(source).toContain("NewSessionTeamToggle")
    expect(source).toContain("composition.teamTaskEnabled(session.id, true)")
    expect(source).toContain("native.team.enableFailed")
    expect(source.indexOf("composition.teamTaskEnabled(session.id, true)")).toBeLessThan(
      source.indexOf("await sendMessage(sid, text"),
    )
  })

  test("insight enables Teams before the first prompt and restores the draft on failure", async () => {
    const source = await read("../insight/index.tsx")
    expect(source).toContain("teamOnFirstTurn")
    expect(source).toContain("NewSessionTeamToggle")
    expect(source).toContain("composition.teamTaskEnabled(sid, true)")
    expect(source).toContain("native.team.enableFailed")
    expect(source).toContain("setComposerContent(")
    expect(source.indexOf("composition.teamTaskEnabled(sid, true)")).toBeLessThan(
      source.indexOf("await sendMessage(sid, text"),
    )
  })

  test("the parent composer receives a stable member reference from the panel", async () => {
    const make = await read("./index.tsx")
    const insight = await read("../insight/index.tsx")
    const panel = (await Promise.all([
      read("../../components/collab-panel/index.tsx"),
      read("../../components/collab-panel/member-section.tsx"),
    ])).join("\n")
    expect(make).toContain("onReferenceMember={referenceMember}")
    expect(make).toContain("member: ${member.sessionID}")
    expect(insight).toContain("onReferenceMember={referenceMember}")
    expect(insight).toContain("member: ${member.sessionID}")
    expect(panel).toContain("data-native-team-reference")
    expect(panel).toContain("memberPath")
    expect(panel).toContain("native.team.interruptConfirm")
  })
})
