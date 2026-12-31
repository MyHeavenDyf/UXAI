import { describe, expect, test } from "bun:test"
import {
  capabilityState,
  capabilityStateFromError,
  capabilitiesReadState,
  type RuntimeCapabilitiesPayload,
} from "./runtime-capability-state"

const mounted = (overrides: Partial<RuntimeCapabilitiesPayload> = {}): RuntimeCapabilitiesPayload => ({
  subagents: true,
  agentTeams: true,
  jobs: true,
  agentPresets: true,
  mcpManager: true,
  compaction: true,
  toolResultPruner: true,
  tokenMeter: true,
  exposed: {
    subagents: true,
    agentTeams: true,
    jobs: true,
    agentPresets: true,
    mcpManager: true,
    compaction: true,
    tokenMeter: true,
  },
  exposedDeclared: true,
  ...overrides,
})

describe("C01 runtime capability state", () => {
  test("a mounted service the product opens is available", () => {
    expect(capabilityState(mounted(), "agentTeams")).toBe("available")
    expect(capabilityState(mounted(), "jobs")).toBe("available")
  })

  test("a probe alone never makes a capability available", () => {
    // Mounted, but the product does not open it.
    expect(capabilityState(mounted({ exposed: { jobs: true } }), "agentTeams")).toBe("unsupported")
    // Opened, but the service is not mounted.
    expect(capabilityState(mounted({ jobs: false }), "jobs")).toBe("not-installed")
  })

  test("a host that declared nothing is fail-closed", () => {
    expect(capabilityState(mounted({ exposedDeclared: false }), "jobs")).toBe("unsupported")
    expect(capabilityState(mounted({ exposed: undefined }), "jobs")).toBe("unsupported")
    // An un-upgraded plugin answers without the appended fields.
    expect(capabilityState({ ...mounted(), exposed: undefined, exposedDeclared: undefined }, "jobs")).toBe("unsupported")
  })

  test("no answer yet is loading, never available", () => {
    expect(capabilityState(undefined, "jobs")).toBe("loading")
    expect(capabilitiesReadState({})).toBe("loading")
    expect(capabilitiesReadState({ payload: mounted() })).toBe("available")
  })

  test("a failed read is classified without inventing availability", () => {
    expect(capabilityStateFromError({ status: 401 })).toBe("unauthorized")
    expect(capabilityStateFromError({ status: 403 })).toBe("unauthorized")
    expect(capabilityStateFromError({ status: 404 })).toBe("unsupported")
    expect(capabilityStateFromError({ status: 503 })).toBe("not-installed")
    expect(capabilityStateFromError(new Error("no server available"))).toBe("offline")
    expect(capabilityStateFromError(new Error("request timed out after 20000ms"))).toBe("offline")
    expect(capabilityStateFromError(new Error("boom"))).toBe("unknown")
    expect(capabilitiesReadState({ error: new Error("boom") })).toBe("unknown")
  })
})
