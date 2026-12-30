import { afterEach, expect, test } from "bun:test"
import type { ApiModels } from "../network/models-api"
import type { ReauthPolicyStatus } from "../network/reauth-policy"
import { createLoginSessionController, type LoginSessionDeps } from "./login-session-controller"

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    clear: () => values.clear(),
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    get length() {
      return values.size
    },
  } as Storage
}

function fakeTimers() {
  let now = 0
  let sequence = 0
  const timeouts = new Map<number, { at: number; fn: () => void }>()
  const intervals = new Map<number, { at: number; every: number; fn: () => void }>()
  const set = (handler: () => void, timeout: number) => {
    const id = ++sequence
    timeouts.set(id, { at: now + timeout, fn: handler })
    return id as unknown as ReturnType<typeof setTimeout>
  }
  const clear = (handle: ReturnType<typeof setTimeout>) => {
    timeouts.delete(handle as unknown as number)
  }
  const setIntervalFake = (handler: () => void, timeout: number) => {
    const id = ++sequence
    intervals.set(id, { at: now + timeout, every: timeout, fn: handler })
    return id as unknown as ReturnType<typeof setInterval>
  }
  const clearIntervalFake = (handle: ReturnType<typeof setInterval>) => {
    intervals.delete(handle as unknown as number)
  }
  const flush = async () => {
    for (let index = 0; index < 10; index++) await Promise.resolve()
  }
  const nextDue = (limit: number) => {
    let due: { at: number; run: () => void } | undefined
    for (const [id, entry] of timeouts) {
      if (entry.at > limit) continue
      if (!due || entry.at < due.at) due = { at: entry.at, run: () => { timeouts.delete(id); entry.fn() } }
    }
    for (const [id, entry] of intervals) {
      if (entry.at > limit) continue
      if (!due || entry.at < due.at) {
        due = {
          at: entry.at,
          run: () => {
            entry.at = now + entry.every
            entry.fn()
          },
        }
      }
    }
    return due
  }
  const advance = async (ms: number) => {
    const target = now + ms
    await flush()
    const due = nextDue(target)
    if (due) {
      now = due.at
      due.run()
      await flush()
      return advance(target - now)
    }
    now = target
    await flush()
  }
  return {
    now: () => now,
    setTimeout: set,
    clearTimeout: clear,
    setInterval: setIntervalFake,
    clearInterval: clearIntervalFake,
    advance,
    flush,
    pendingTimeouts: () => timeouts.size,
    pendingIntervals: () => intervals.size,
  }
}

type HarnessOptions = Partial<{
  catalog: ApiModels
  snapshot: { enabled: boolean; models: ReauthPolicyStatus[] }
  pollMs: number
  deadlineCheckMs: number
  probeCooldownMs: number
}>

function createHarness(options: HarnessOptions = {}) {
  const timers = fakeTimers()
  const storage = memoryStorage()
  const state = {
    token: "token-a",
    timestamp: "1000" as string | null,
    identity: "u1:alice",
    authRevision: 1,
    directory: "dir-a",
    url: "http://models.test/api.json",
  }
  const catalog: ApiModels = options.catalog ?? {
    p: { name: "Octo", reauth_after_ms: 86_400_000, models: { m: { id: "m" } } },
  }
  let snapshot = options.snapshot ?? {
    enabled: true,
    models: [{ providerId: "p", modelId: "m", availability: "available" }],
  }
  const authPending: Array<{
    resolve: (value: { loginRequired: boolean }) => void
    reject: (reason: unknown) => void
  }> = []
  const authCalls: number[] = []
  const refreshCalls: string[] = []
  const snapshotScopes: Array<string | undefined> = []
  const probeScopes: Array<string | undefined> = []
  const loginDeadlines: Array<{ deadline?: number; providerName?: string }> = []
  const warnings: Array<string | undefined> = []
  let clears = 0
  let opens = 0
  let tokenUpdates: string[] = []

  const deps: LoginSessionDeps = {
    checkAuthReady: () => {
      authCalls.push(timers.now())
      return new Promise((resolve, reject) => authPending.push({ resolve, reject }))
    },
    modelToken: () => state.token,
    modelsApiUrl: () => state.url,
    authRevision: () => state.authRevision,
    identity: () => state.identity,
    directory: () => state.directory,
    loginTimestamp: () => state.timestamp,
    storage,
    clearAuth: () => {
      clears++
      state.token = ""
      state.timestamp = null
      state.identity = ""
      state.authRevision++
    },
    setToken: (token) => {
      tokenUpdates.push(token)
      state.token = token
    },
    refreshModels: async () => {
      refreshCalls.push(state.url ?? "")
      return catalog
    },
    refreshModelsAfterRenewal: async (token) => {
      tokenUpdates.push(`renew:${token}`)
    },
    fetchSnapshot: async (scope) => {
      snapshotScopes.push(scope)
      return snapshot
    },
    probeHealth: async (_ids, scope) => {
      probeScopes.push(scope)
    },
    onOpenLogin: () => {
      opens++
    },
    onWarning: (_message, providerName) => { warnings.push(providerName) },
    onLoginDeadline: (deadline, providerName) => { loginDeadlines.push({ deadline, providerName }) },
    warn: () => {},
    pollMs: options.pollMs ?? 60_000,
    pollJitter: () => 1,
    directoryDebounceMs: 400,
    probeCooldownMs: options.probeCooldownMs ?? 10_000,
    deadlineCheckMs: options.deadlineCheckMs ?? 1_000_000,
    warningMs: 60_000,
    timers,
  }
  const controller = createLoginSessionController(deps)
  return {
    controller,
    timers,
    state,
    storage,
    authCalls,
    refreshCalls,
    snapshotScopes,
    probeScopes,
    loginDeadlines,
    warnings,
    get clears() {
      return clears
    },
    get opens() {
      return opens
    },
    get tokenUpdates() {
      return tokenUpdates
    },
    resolveAuth(index: number, value: { loginRequired: boolean }) {
      authPending[index]?.resolve(value)
    },
    rejectAuth(index: number, reason: unknown) {
      authPending[index]?.reject(reason)
    },
    setSnapshot(next: { enabled: boolean; models: ReauthPolicyStatus[] }) {
      snapshot = next
    },
    setDirectory(directory: string) {
      state.directory = directory
    },
  }
}

const controllers: Array<{ dispose: () => void }> = []
afterEach(() => {
  controllers.splice(0).forEach((controller) => controller.dispose())
})

function started(options?: HarnessOptions) {
  const harness = createHarness(options)
  controllers.push(harness.controller)
  harness.controller.start(true)
  return harness
}

const available = { providerId: "p", modelId: "m", availability: "available" } as const
const unknown = { providerId: "p", modelId: "m", availability: "unknown" } as const

test("announces the confirmed deadline once per login, not on startup or each poll", async () => {
  const harness = started({ pollMs: 5_000 })
  harness.resolveAuth(0, { loginRequired: false })
  await harness.timers.flush()
  expect(harness.loginDeadlines).toEqual([])
  harness.setSnapshot({ enabled: true, models: [unknown] })
  harness.state.timestamp = "2000"
  harness.controller.startCheck(false, true)
  await harness.timers.flush()
  expect(harness.loginDeadlines).toEqual([])

  harness.setSnapshot({ enabled: true, models: [available] })
  await harness.timers.advance(5_000)
  expect(harness.loginDeadlines).toEqual([{ deadline: 86_402_000, providerName: "Octo" }])
  await harness.timers.advance(5_000)
  expect(harness.loginDeadlines).toEqual([{ deadline: 86_402_000, providerName: "Octo" }])

  harness.state.timestamp = "11000"
  harness.controller.startCheck(false, true)
  await harness.timers.flush()
  expect(harness.loginDeadlines).toEqual([
    { deadline: 86_402_000, providerName: "Octo" },
    { deadline: 86_411_000, providerName: "Octo" },
  ])
})

test("announces that no fixed deadline is set when the catalog has no policy", async () => {
  const harness = started({ catalog: {} })
  harness.controller.startCheck(false, true)
  await harness.timers.flush()
  expect(harness.loginDeadlines).toEqual([{ deadline: undefined, providerName: undefined }])
})

test("directory switch does not drop a loginRequired result from the pending startup check", async () => {
  const harness = started()
  await harness.timers.flush()
  expect(harness.authCalls).toHaveLength(1)

  harness.setDirectory("dir-b")
  harness.controller.handleDirectoryChanged()
  harness.resolveAuth(0, { loginRequired: true })
  await harness.timers.flush()

  expect(harness.clears).toBe(1)
  expect(harness.opens).toBe(1)
  expect(harness.snapshotScopes).toEqual([])
})

test("directory switching while auth is pending only refreshes the final directory", async () => {
  const harness = started()
  await harness.timers.flush()

  harness.setDirectory("dir-b")
  harness.controller.handleDirectoryChanged()
  harness.setDirectory("dir-c")
  harness.controller.handleDirectoryChanged()
  harness.resolveAuth(0, { loginRequired: false })
  await harness.timers.flush()

  expect(harness.clears).toBe(0)
  expect(harness.snapshotScopes).toEqual(["dir-c"])
  expect(harness.refreshCalls).toHaveLength(1)
})

test("directory switch does not cancel the auth-service retry timer", async () => {
  const harness = started()
  await harness.timers.flush()
  harness.rejectAuth(0, new Error("auth endpoint timeout"))
  await harness.timers.flush()
  expect(harness.authCalls).toHaveLength(1)

  harness.setDirectory("dir-b")
  harness.controller.handleDirectoryChanged()
  await harness.timers.advance(2_000)
  expect(harness.authCalls).toHaveLength(2)

  harness.resolveAuth(1, { loginRequired: false })
  await harness.timers.flush()
  expect(harness.snapshotScopes).toEqual(["dir-b"])
})

test("an old account auth result cannot expire the new account", async () => {
  const harness = started()
  await harness.timers.flush()

  harness.state.token = "token-b"
  harness.state.identity = "u2:bob"
  harness.state.authRevision++
  harness.resolveAuth(0, { loginRequired: true })
  await harness.timers.flush()

  expect(harness.clears).toBe(0)
  expect(harness.opens).toBe(0)
})

test("disposing during startup ignores the late auth result and leaves no timers", async () => {
  const harness = started()
  await harness.timers.flush()
  harness.controller.dispose()
  expect(harness.timers.pendingTimeouts()).toBe(0)
  expect(harness.timers.pendingIntervals()).toBe(0)

  harness.resolveAuth(0, { loginRequired: true })
  await harness.timers.flush()

  expect(harness.clears).toBe(0)
  expect(harness.opens).toBe(0)
  expect(harness.timers.pendingTimeouts()).toBe(0)
  expect(harness.timers.pendingIntervals()).toBe(0)
})

test("startup auth completion and directory changes do not create duplicate policy polls", async () => {
  const harness = started({ pollMs: 1_000 })
  await harness.timers.flush()
  harness.setDirectory("dir-b")
  harness.controller.handleDirectoryChanged()
  harness.resolveAuth(0, { loginRequired: false })
  await harness.timers.flush()

  expect(harness.snapshotScopes).toEqual(["dir-b"])
  // One policy refresh and one deadline timer.
  expect(harness.timers.pendingTimeouts()).toBe(2)
  await harness.timers.advance(1_000)
  await harness.timers.flush()
  expect(harness.snapshotScopes).toEqual(["dir-b", "dir-b"])
  expect(harness.timers.pendingTimeouts()).toBe(2)
})

test("directory switch reuses the published catalog when auth identity and url match", async () => {
  const harness = started({ pollMs: 60_000 })
  await harness.timers.flush()
  harness.resolveAuth(0, { loginRequired: false })
  await harness.timers.flush()
  expect(harness.refreshCalls).toHaveLength(1)

  harness.setDirectory("dir-b")
  harness.controller.handleDirectoryChanged()
  await harness.timers.advance(399)
  expect(harness.snapshotScopes).toEqual(["dir-a"])
  await harness.timers.advance(1)
  expect(harness.snapshotScopes).toEqual(["dir-a", "dir-b"])
  expect(harness.refreshCalls).toHaveLength(1)

  // interface config changed: the cached catalog is no longer valid
  harness.state.url = "http://models.test/other.json"
  harness.setDirectory("dir-c")
  harness.controller.handleDirectoryChanged()
  await harness.timers.advance(400)
  expect(harness.refreshCalls).toHaveLength(2)

  // account changed: the cached catalog must not be reused
  harness.state.authRevision++
  harness.setDirectory("dir-d")
  harness.controller.handleDirectoryChanged()
  await harness.timers.advance(400)
  expect(harness.refreshCalls).toHaveLength(3)
})

test("disabled health checks never trigger active probes and keep the confirmed deadline", async () => {
  const harness = started({
    catalog: { p: { reauth_after_ms: 24_123, models: { m: { id: "m" } } } },
    pollMs: 60_000,
    deadlineCheckMs: 1_000,
  })
  await harness.timers.flush()
  harness.resolveAuth(0, { loginRequired: false })
  await harness.timers.flush()
  expect(harness.probeScopes).toHaveLength(0)
  expect(harness.storage.getItem("octo.reauthPolicy")).not.toBeNull()
  expect(harness.warnings).toEqual(["p"])

  harness.setSnapshot({ enabled: false, models: [] })
  harness.setDirectory("dir-b")
  harness.controller.handleDirectoryChanged()
  await harness.timers.advance(400)
  expect(harness.probeScopes).toHaveLength(0)
  expect(JSON.parse(harness.storage.getItem("octo.reauthPolicy") ?? "{}").durationMs).toBe(24_123)

  await harness.timers.advance(24_722)
  expect(harness.opens).toBe(0)
  await harness.timers.advance(1)
  expect(harness.opens).toBe(1)
})

test("valid health snapshot avoids probes; unknown status probes once per cooldown", async () => {
  const valid = started({ pollMs: 1_000 })
  await valid.timers.flush()
  valid.resolveAuth(0, { loginRequired: false })
  await valid.timers.flush()
  expect(valid.probeScopes).toHaveLength(0)

  const unknownHarness = started({ pollMs: 1_000, snapshot: { enabled: true, models: [unknown] } })
  await unknownHarness.timers.flush()
  unknownHarness.resolveAuth(0, { loginRequired: false })
  await unknownHarness.timers.flush()
  expect(unknownHarness.probeScopes).toHaveLength(1)

  await unknownHarness.timers.advance(1_000)
  expect(unknownHarness.probeScopes).toHaveLength(1)
  await unknownHarness.timers.advance(9_000)
  expect(unknownHarness.probeScopes).toHaveLength(2)
})
