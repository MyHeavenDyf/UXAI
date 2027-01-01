import { describe, expect, test } from "bun:test"

const { neutralizeOrphanDialogOverlays, removeOrphanDialogOverlays } = await import("@opencode-ai/ui/context/dialog")

describe("C23 orphan dialog overlay", () => {
  test("a leftover overlay stops intercepting clicks and is marked as an orphan", () => {
    const overlay = document.createElement("div")
    overlay.setAttribute("data-component", "dialog-overlay")
    // Kobalte sets this inline, which is why a lost presence exit blocks the page.
    overlay.style.pointerEvents = "auto"
    document.body.append(overlay)

    expect(neutralizeOrphanDialogOverlays()).toBe(1)
    expect(overlay.getAttribute("data-orphan")).toBe("true")
    expect(overlay.style.pointerEvents).toBe("none")
    expect(overlay.style.display).toBe("none")

    overlay.remove()
  })

  test("nothing is touched when no overlay is left", () => {
    expect(neutralizeOrphanDialogOverlays()).toBe(0)
  })

  test("an orphan overlay is removed once the presence exit window has passed", () => {
    const overlay = document.createElement("div")
    overlay.setAttribute("data-component", "dialog-overlay")
    document.body.append(overlay)

    expect(removeOrphanDialogOverlays()).toBe(1)
    expect(document.querySelector('[data-component="dialog-overlay"]')).toBeNull()

    expect(removeOrphanDialogOverlays()).toBe(0)
  })
})
