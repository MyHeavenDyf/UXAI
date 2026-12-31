import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { createStore } from "solid-js/store"
import { createRecommendationMode, createRecommendationSwitch, rememberStudioCapability, resetStudioConversationCapability, studioCapabilityAfterSend, studioCapabilityKey } from "./studio-recommendation-mode"

test("recommendation switches remember sessions only within one Studio page", () => {
  const page = createRecommendationSwitch()
  expect(page.enabled("A")).toBe(false)
  page.save("A", true)
  expect(page.enabled("B")).toBe(false)
  page.save("B", true)
  page.save("B", false)
  expect(page.enabled("A")).toBe(true)
  expect(page.enabled("B")).toBe(false)
  const returning = createRecommendationSwitch()
  expect(returning.enabled("A")).toBe(false)
  expect(returning.enabled("B")).toBe(false)
})
import type { StudioCapability } from "./types"

function setup(initial: { enabled?: boolean } = {}) {
  return createRoot((dispose) => {
    const [state, setState] = createStore({
      key: "A", enabled: initial.enabled ?? true, busy: false, ready: true,
      global: "image.generate" as StudioCapability,
      entries: {} as Record<string, StudioCapability>,
    })
    const mode = createRecommendationMode({
      key: () => state.key,
      enabled: () => state.key === "A" && state.enabled,
      busy: () => state.busy,
      ready: () => state.ready,
      entries: () => state.entries,
      save: (key, value) => setState("entries", key, value),
      global: () => state.global,
      setGlobal: (value) => setState("global", value),
    })
    return { state, setState, mode, dispose }
  })
}

test("new conversation capability reset keeps layer separation and resets editor modes", () => {
  expect(resetStudioConversationCapability("image.layer-separation")).toBe("image.layer-separation")
  for (const capability of ["image.generate", "video.generate", "image.upscale", "image.cutout", "image.inpaint", "image.outpaint"] as const) {
    expect(resetStudioConversationCapability(capability)).toBe("image.generate")
  }
})

test("sending layer separation keeps capability for the new session", () => {
  const entries: Record<string, StudioCapability> = {}
  const globals: StudioCapability[] = []
  const remember = (sessionID?: string, capability: StudioCapability = "image.layer-separation") =>
    rememberStudioCapability({
      scope: "scope",
      sessionID,
      capability: studioCapabilityAfterSend(capability),
      save: (key, value) => { entries[key] = value },
      setGlobal: (value) => { globals.push(value) },
    })

  expect(studioCapabilityAfterSend("image.layer-separation")).toBe("image.layer-separation")
  expect(studioCapabilityAfterSend("image.generate")).toBe("image.generate")
  expect(studioCapabilityAfterSend("video.generate")).toBe("video.generate")

  remember(undefined)
  expect(entries[studioCapabilityKey("scope", "blank")]).toBeUndefined()
  expect(globals).toEqual(["image.layer-separation"])

  remember("ses_new")
  expect(entries[studioCapabilityKey("scope", "ses_new")]).toBe("image.layer-separation")
  expect(entries[studioCapabilityKey("scope", "blank")]).toBeUndefined()
  expect(globals).toEqual(["image.layer-separation", "image.layer-separation"])
})

test("blank page capability always follows the global selection instead of stale blank entries", () => {
  createRoot((dispose) => {
    try {
      const [state, setState] = createStore({
        key: studioCapabilityKey("scope", "blank"),
        global: "image.layer-separation" as StudioCapability,
        entries: { [studioCapabilityKey("scope", "blank")]: "image.generate" as StudioCapability },
      })
      const mode = createRecommendationMode({
        key: () => state.key,
        session: () => false,
        busy: () => false,
        ready: () => true,
        entries: () => state.entries,
        save: (key, value) => setState("entries", key, value),
        global: () => state.global,
        setGlobal: (value) => setState("global", value),
      })
      expect(mode.capability()).toBe("image.layer-separation")
      mode.select("image.generate")
      expect(mode.capability()).toBe("image.generate")
      expect(state.entries[state.key]).toBe("image.generate")
      mode.select("image.layer-separation")
      expect(mode.capability()).toBe("image.layer-separation")
      expect(state.entries[state.key]).toBe("image.generate")
    } finally {
      dispose()
    }
  })
})

test("sending layer separation keeps a new session in layer separation instead of restoring the submitted capability", () => {
  const value = setup()
  try {
    value.setState("enabled", false)
    value.setState("global", "image.generate")
    value.setState("key", "blank")
    const mode = createRecommendationMode({
      key: () => value.state.key,
      session: () => value.state.key !== "blank",
      enabled: () => value.state.enabled,
      busy: () => value.state.busy,
      ready: () => value.state.ready,
      entries: () => value.state.entries,
      save: (key, capability) => value.setState("entries", key, capability),
      global: () => value.state.global,
      setGlobal: (capability) => value.setState("global", capability),
    })
    expect(mode.capability()).toBe("image.generate")
    mode.select("image.layer-separation")
    expect(value.state.entries["blank"]).toBeUndefined()
    expect(value.state.global).toBe("image.layer-separation")

    mode.select(studioCapabilityAfterSend("image.layer-separation"))
    expect(value.state.global).toBe("image.layer-separation")

    const scope = "scope-for-new-session"
    rememberStudioCapability({
      scope,
      sessionID: "ses_new",
      capability: studioCapabilityAfterSend("image.layer-separation"),
      save: (key, capability) => value.setState("entries", key, capability),
      setGlobal: (capability) => value.setState("global", capability),
    })
    value.setState("key", studioCapabilityKey(scope, "ses_new"))
    expect(mode.capability()).toBe("image.layer-separation")
    expect(value.state.entries[studioCapabilityKey(scope, "ses_new")]).toBe("image.layer-separation")
    expect(value.state.global).toBe("image.layer-separation")
  } finally {
    value.dispose()
  }
})

test("sending layer separation in an existing session keeps its stored capability", () => {
  const value = setup({ enabled: false })
  try {
    value.setState("key", "A")
    value.mode.select("image.layer-separation")
    expect(value.mode.capability()).toBe("image.layer-separation")
    expect(value.state.entries.A).toBe("image.layer-separation")

    value.mode.select(studioCapabilityAfterSend(value.mode.capability()))
    expect(value.mode.capability()).toBe("image.layer-separation")
    expect(value.state.entries.A).toBe("image.layer-separation")
    expect(value.state.global).toBe("image.layer-separation")
  } finally {
    value.dispose()
  }
})

test("existing sessions remember the selected capability even without a stored entry or recommendation mode", () => {
  const value = setup({ enabled: false })
  try {
    expect(value.state.entries["A"]).toBeUndefined()
    value.mode.select("image.layer-separation")
    expect(value.state.entries["A"]).toBe("image.layer-separation")
    expect(value.state.global).toBe("image.layer-separation")
    value.mode.select("image.generate")
    expect(value.state.entries["A"]).toBe("image.generate")
  } finally {
    value.dispose()
  }
})

test("image recommendation is suspended in video and editor capabilities and restored on return", () => {
  const value = setup()
  try {
    expect(value.mode.active()).toBe(true)
    expect(value.mode.taskBlocked()).toBe(false)
    expect(value.mode.hideTemplate("A")).toBe(true)
    for (const capability of ["video.generate", "image.upscale", "image.cutout", "image.inpaint", "image.outpaint"] as const) {
      value.mode.select(capability)
      expect(value.mode.capability()).toBe(capability)
      expect(value.mode.active()).toBe(false)
      expect(value.mode.hideTemplate("A")).toBe(false)
      expect(value.state.enabled).toBe(true)
    }
    value.mode.select("image.generate")
    expect(value.mode.active()).toBe(true)
    value.setState("enabled", false)
    expect(value.mode.active()).toBe(false)
    expect(value.mode.hideTemplate("A")).toBe(false)
  } finally { value.dispose() }
})

test("recommendation sessions remember their selected capability across other sessions", () => {
  const value = setup()
  try {
    value.mode.select("image.upscale")
    value.setState("key", "B")
    value.mode.select("video.generate")
    value.setState("key", "A")
    expect(value.mode.capability()).toBe("image.upscale")
    expect(value.mode.active()).toBe(false)
    expect(value.mode.hideTemplate("B")).toBe(true)
    expect(value.state.global).toBe("video.generate")
  } finally { value.dispose() }
})

test("only real task occupancy blocks capability selection", () => {
  const value = setup()
  try {
    value.setState("busy", true)
    value.mode.select("video.generate")
    expect(value.mode.capability()).toBe("image.generate")
    expect(value.mode.taskBlocked()).toBe(true)
    value.setState("busy", false)
    value.mode.select("video.generate")
    expect(value.mode.capability()).toBe("video.generate")
    value.setState("ready", false)
    expect(value.mode.taskBlocked()).toBe(true)
  } finally { value.dispose() }
})

test("async session captures work while recommended and reject A to B to A visits", () => {
  const value = setup()
  try {
    const captured = value.mode.capture()
    expect(captured()).toBe(true)
    value.setState("enabled", false)
    expect(captured()).toBe(true)
    value.setState("key", "B")
    value.setState("key", "A")
    expect(captured()).toBe(false)
  } finally { value.dispose() }
})
