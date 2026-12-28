import type { ApiModels } from "@/network/models-api"
import {
  clearReauthPolicyCache,
  readReauthPolicyCache,
  reauthDeadline,
  reauthPolicy,
  writeReauthPolicyCache,
  type ReauthPolicyResult,
  type ReauthPolicyStatus,
} from "@/network/reauth-policy"

export type LoginSessionTimers = {
  now: () => number
  setTimeout: (handler: () => void, timeout: number) => ReturnType<typeof setTimeout>
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void
  setInterval: (handler: () => void, timeout: number) => ReturnType<typeof setInterval>
  clearInterval: (handle: ReturnType<typeof setInterval>) => void
}

export type LoginSessionDeps = {
  checkAuthReady: () => Promise<{ loginRequired: boolean; message?: string }>
  modelToken: () => string
  modelsApiUrl: () => string | undefined
  authRevision: () => number
  identity: () => string
  directory: () => string | undefined
  loginTimestamp: () => string | null
  storage: Storage
  clearAuth: (reason?: string) => void
  setToken: (token: string) => void
  refreshModels: () => Promise<ApiModels>
  refreshModelsAfterRenewal: (token: string) => Promise<void>
  fetchSnapshot: (scope: string | undefined) => Promise<{ enabled: boolean; models: readonly ReauthPolicyStatus[] }>
  probeHealth: (providerIDs: string[], scope: string | undefined) => Promise<void>
  onOpenLogin: () => void
  onWarning: (message: string, providerName?: string) => void
  onLoginDeadline: (deadline: number | undefined, providerName?: string) => void
  warn: (message: string, error?: unknown) => void
  pollMs: number
  pollJitter?: () => number
  directoryDebounceMs: number
  probeCooldownMs: number
  deadlineCheckMs: number
  warningMs: number
  timers?: Partial<LoginSessionTimers>
}

export function createLoginSessionController(deps: LoginSessionDeps) {
  const timers: LoginSessionTimers = {
    now: deps.timers?.now ?? (() => Date.now()),
    setTimeout: deps.timers?.setTimeout ?? ((handler, timeout) => setTimeout(handler, timeout)),
    clearTimeout: deps.timers?.clearTimeout ?? ((handle) => clearTimeout(handle)),
    setInterval: deps.timers?.setInterval ?? ((handler, timeout) => setInterval(handler, timeout)),
    clearInterval: deps.timers?.clearInterval ?? ((handle) => clearInterval(handle)),
  }
  let disposed = false
  let expired = false
  let authCheckVersion = 0
  let authChecking = false
  let authRetryTimer: ReturnType<typeof setTimeout> | undefined
  let policyRevision = 0
  let deadlineCheckTimer: ReturnType<typeof setInterval> | undefined
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined
  let deadline: number | undefined
  let deadlineProvider: string | undefined
  let activeLoginTimestamp: number | undefined
  let warningSent = false
  let loginDeadlinePending = false
  let failures = 0
  let nextPoll: ReturnType<typeof setTimeout> | undefined
  let directoryTimer: ReturnType<typeof setTimeout> | undefined
  let catalog: ApiModels | undefined
  let catalogRevision = -1
  let catalogUrl: string | undefined
  let lastPolicyKind: ReauthPolicyResult["kind"] | undefined
  const lastProbe = new Map<string, number>()
  const probes = new Map<string, Promise<void>>()

  const stopAuth = () => {
    authCheckVersion++
    authChecking = false
    if (authRetryTimer) timers.clearTimeout(authRetryTimer)
    authRetryTimer = undefined
  }
  const stopPolicyPoll = () => {
    policyRevision++
    failures = 0
    if (nextPoll) timers.clearTimeout(nextPoll)
    nextPoll = undefined
    if (directoryTimer) timers.clearTimeout(directoryTimer)
    directoryTimer = undefined
  }
  const stopPolicy = () => {
    stopPolicyPoll()
    if (deadlineTimer !== undefined) timers.clearTimeout(deadlineTimer)
    deadlineTimer = undefined
    deadline = undefined
    deadlineProvider = undefined
    activeLoginTimestamp = undefined
    warningSent = false
    loginDeadlinePending = false
    lastPolicyKind = undefined
    lastProbe.clear()
  }
  const checkDeadline = () => {
    if (disposed || deadline === undefined || !deps.modelToken()) return
    const remaining = deadline - timers.now()
    if (remaining <= 0) return expire()
    if (remaining <= deps.warningMs && !warningSent) {
      warningSent = true
      deps.onWarning("登录即将到期，请尽快重新登录", deadlineProvider)
    }
  }
  const expire = (reason = "expired") => {
    if (disposed || expired) return
    expired = true
    stopAuth()
    stopPolicy()
    if (deps.modelToken()) deps.clearAuth(reason)
    deps.onOpenLogin()
  }
  const openLogin = () => expire("expired")
  const scheduleDeadline = () => {
    if (deadlineTimer !== undefined) timers.clearTimeout(deadlineTimer)
    deadlineTimer = undefined
    if (deadline === undefined || deadline <= timers.now()) return
    // JS timers have a signed 32-bit delay limit.
    deadlineTimer = timers.setTimeout(() => {
      deadlineTimer = undefined
      checkDeadline()
      scheduleDeadline()
    }, Math.min(deadline - timers.now(), 2_147_483_647))
  }
  const restoreDeadline = (loginTimestamp: number) => {
    const identity = deps.identity()
    if (!identity) return
    const cached = readReauthPolicyCache(deps.storage, identity, loginTimestamp)
    if (!cached) return
    const restored = reauthDeadline(loginTimestamp, cached.durationMs)
    if (restored === undefined) return
    deadline = restored
    deadlineProvider = cached.providerName
    warningSent = false
    scheduleDeadline()
  }
  const notifyLoginDeadline = () => {
    if (!loginDeadlinePending) return
    loginDeadlinePending = false
    deps.onLoginDeadline(deadline, deadlineProvider)
  }
  const applyPolicy = (result: ReauthPolicyResult, loginTimestamp: number) => {
    lastPolicyKind = result.kind
    if (result.kind === "confirmed") {
      const computed = reauthDeadline(loginTimestamp, result.durationMs)
      if (computed === undefined) return
      deadlineProvider = result.providerName
      if (computed !== deadline) {
        deadline = computed
        warningSent = false
        scheduleDeadline()
      }
      const identity = deps.identity()
      if (identity) {
        writeReauthPolicyCache(deps.storage, {
          identity,
          loginTimestamp,
          durationMs: result.durationMs,
          providerName: result.providerName,
          confirmedAt: timers.now(),
        })
      }
    } else if (result.kind === "disabled") {
      if (deadline !== undefined) warningSent = false
      deadline = undefined
      deadlineProvider = undefined
      scheduleDeadline()
      clearReauthPolicyCache(deps.storage)
    }
    // unknown: keep the last confirmed deadline/cache, wait for fresher evidence.
    checkDeadline()
    if (result.kind !== "unknown") notifyLoginDeadline()
  }
  const loadCatalog = async (refresh: boolean) => {
    const url = deps.modelsApiUrl()
    if (!url) return undefined
    if (
      !refresh &&
      catalog &&
      catalogRevision === deps.authRevision() &&
      catalogUrl === url
    ) {
      return catalog
    }
    const models = await deps.refreshModels()
    catalog = models
    catalogRevision = deps.authRevision()
    catalogUrl = url
    return models
  }
  const shouldProbe = (scope: string | undefined) => {
    const at = lastProbe.get(scope ?? "")
    return at === undefined || timers.now() - at >= deps.probeCooldownMs
  }
  const probeHealth = (providerIDs: string[], scope: string | undefined) => {
    const key = `${deps.identity()}|${activeLoginTimestamp ?? ""}|${scope ?? ""}|${providerIDs.slice().sort().join(",")}`
    const existing = probes.get(key)
    if (existing) return existing
    const task = deps.probeHealth(providerIDs, scope).finally(() => {
      if (probes.get(key) === task) probes.delete(key)
      lastProbe.set(scope ?? "", timers.now())
    })
    probes.set(key, task)
    return task
  }
  const updatePolicy = async (
    probe: boolean,
    expected: number,
    loginTimestamp: number,
    refreshCatalog: boolean,
  ): Promise<"stale" | "done" | "unknown"> => {
    const authRevision = deps.authRevision()
    const scope = deps.directory()
    const isCurrent = () =>
      !disposed &&
      expected === policyRevision &&
      authRevision === deps.authRevision() &&
      !!deps.modelToken()
    const models = await loadCatalog(refreshCatalog)
    if (!isCurrent()) return "stale"
    if (!models) {
      applyPolicy({ kind: "unknown" }, loginTimestamp)
      if (!deps.modelsApiUrl() && deadline === undefined) notifyLoginDeadline()
      return "unknown"
    }
    const ids = Object.entries(models).flatMap(([id, provider]) => provider?.reauth_after_ms ? [id] : [])
    let result: ReauthPolicyResult = reauthPolicy(models, [])
    if (ids.length) {
      const snapshot = await deps.fetchSnapshot(scope)
      if (!isCurrent()) return "stale"
      if (scope !== deps.directory()) return "stale"
      result = reauthPolicy(models, snapshot.models, { enabled: snapshot.enabled })
      if (snapshot.enabled && result.kind === "unknown" && probe && shouldProbe(scope)) {
        await probeHealth(ids, scope)
        if (!isCurrent()) return "stale"
        if (scope !== deps.directory()) return "stale"
        const after = await deps.fetchSnapshot(scope)
        if (!isCurrent()) return "stale"
        if (scope !== deps.directory()) return "stale"
        result = reauthPolicy(models, after.models, { enabled: after.enabled })
      }
    }
    if (!isCurrent()) return "stale"
    applyPolicy(result, loginTimestamp)
    return result.kind === "unknown" ? "unknown" : "done"
  }
  const schedulePoll = (expected: number, loginTimestamp: number) => {
    if (disposed || expected !== policyRevision) return
    const scheduledAuth = deps.authRevision()
    const delay = Math.min(deps.pollMs * 2 ** failures, 300_000) * (deps.pollJitter?.() ?? (0.9 + Math.random() * 0.2))
    nextPoll = timers.setTimeout(() => {
      nextPoll = undefined
      if (deps.authRevision() !== scheduledAuth) return
      void pollPolicy(expected, loginTimestamp, lastPolicyKind === "unknown" || lastPolicyKind === undefined)
    }, delay)
  }
  const pollPolicy = async (
    expected: number,
    loginTimestamp: number,
    options: boolean | { probe?: boolean; refreshCatalog?: boolean } = false,
  ) => {
    if (disposed || expected !== policyRevision || !deps.modelToken()) return
    const probe = typeof options === "boolean" ? options : options.probe === true
    const refreshCatalog = typeof options === "boolean" ? true : options.refreshCatalog !== false
    try {
      const outcome = await updatePolicy(probe, expected, loginTimestamp, refreshCatalog)
      if (outcome === "stale") return
      failures = 0
    } catch (error) {
      if (disposed || expected !== policyRevision) return
      failures = Math.min(failures + 1, 4)
      deps.warn("[AuthLogin] remote login policy refresh failed", error)
    }
    schedulePoll(expected, loginTimestamp)
  }
  const checkStartup = async (
    validateToken: boolean,
    authVersion: number,
    authRevision: number,
    attempt: number,
  ) => {
    let needsTokenValidation = validateToken
    let catalogReady: Promise<boolean> | undefined
    const isAuthCurrent = () =>
      !disposed &&
      authVersion === authCheckVersion &&
      authRevision === deps.authRevision()
    try {
      const loginTimestamp = Number(deps.loginTimestamp())
      const hasLogin = !!deps.modelToken() && Number.isSafeInteger(loginTimestamp) && loginTimestamp > 0
      if (hasLogin) {
        activeLoginTimestamp = loginTimestamp
        restoreDeadline(loginTimestamp)
        checkDeadline()
        if (!isAuthCurrent()) return
      }
      const cachedCatalog = !!catalog && catalogRevision === authRevision && catalogUrl === deps.modelsApiUrl()
      if (needsTokenValidation && hasLogin && deps.modelsApiUrl() && !cachedCatalog) {
        catalogReady = loadCatalog(true).then(() => true).catch((error) => {
          deps.warn("[AuthLogin] early model catalog load failed", error)
          return false
        })
      }
      if (needsTokenValidation) {
        const state = await deps.checkAuthReady()
        if (!isAuthCurrent()) return
        if (state?.loginRequired) return expire("unavailable")
        needsTokenValidation = false
      }
      if (!isAuthCurrent()) return
      if (!hasLogin) return expire("unavailable")
      const refreshed = catalogReady ? await catalogReady : cachedCatalog
      if (!isAuthCurrent()) return
      authChecking = false
      const expected = policyRevision
      const outcome = await updatePolicy(true, expected, loginTimestamp, !refreshed)
      if (outcome === "stale" || !isAuthCurrent()) return
      schedulePoll(expected, loginTimestamp)
    } catch (reason) {
      if (!isAuthCurrent()) return
      deps.warn("[AuthLogin] startup check failed", reason)
      const delay = Math.min(2_000 * 2 ** attempt, 60_000)
      if (needsTokenValidation) {
        // Auth service failures retry independently from directory/policy changes.
        authRetryTimer = timers.setTimeout(() => {
          authRetryTimer = undefined
          if (!isAuthCurrent()) return
          void checkStartup(needsTokenValidation, authVersion, authRevision, attempt + 1)
        }, delay)
        return
      }
      // Auth already passed; policy failures belong to the directory/policy lifecycle.
      const loginTimestamp = Number(deps.loginTimestamp())
      if (nextPoll) timers.clearTimeout(nextPoll)
      nextPoll = timers.setTimeout(() => {
        nextPoll = undefined
        if (disposed) return
        void pollPolicy(policyRevision, loginTimestamp, true)
      }, delay)
    }
  }
  const startCheck = (validateToken: boolean, announceDeadline = false) => {
    if (disposed) return
    expired = false
    stopAuth()
    stopPolicy()
    loginDeadlinePending = announceDeadline
    authChecking = validateToken
    const authVersion = authCheckVersion
    const authRevision = deps.authRevision()
    void checkStartup(validateToken, authVersion, authRevision, 0)
  }
  const handleDirectoryChanged = () => {
    if (activeLoginTimestamp === undefined || !deps.modelToken()) return
    // Invalidate policy tasks, but never the auth check/retry lifecycle.
    stopPolicyPoll()
    if (authChecking) return
    const scheduledAuth = deps.authRevision()
    directoryTimer = timers.setTimeout(() => {
      directoryTimer = undefined
      const loginTimestamp = activeLoginTimestamp
      if (loginTimestamp === undefined || !deps.modelToken() || deps.authRevision() !== scheduledAuth) return
      // Reuse the already-published catalog when it matches the current identity/url.
      void pollPolicy(policyRevision, loginTimestamp, { probe: true, refreshCatalog: false })
    }, deps.directoryDebounceMs)
  }
  const handleTokenRefreshed = (uiplusToken: string, previousToken: string) => {
    if (!uiplusToken || !previousToken || deps.modelToken() !== previousToken) return
    deps.setToken(uiplusToken)
    void deps.refreshModelsAfterRenewal(uiplusToken).catch((error) =>
      deps.warn("[AuthLogin] model refresh after token renewal failed", error),
    )
  }
  const handleTokenExpired = (previousToken: string) => {
    if (previousToken && deps.modelToken() === previousToken) expire()
  }
  const handleAuthChanged = () => {
    if (deps.modelToken()) return
    stopAuth()
    stopPolicy()
  }
  const start = (validateToken: boolean) => {
    if (disposed) return
    deadlineCheckTimer = timers.setInterval(checkDeadline, deps.deadlineCheckMs)
    startCheck(validateToken)
  }
  const dispose = () => {
    if (disposed) return
    disposed = true
    stopAuth()
    stopPolicy()
    if (deadlineCheckTimer) timers.clearInterval(deadlineCheckTimer)
    deadlineCheckTimer = undefined
    probes.clear()
    catalog = undefined
    catalogRevision = -1
    catalogUrl = undefined
  }

  return {
    start,
    dispose,
    startCheck,
    checkDeadline,
    handleDirectoryChanged,
    handleTokenRefreshed,
    handleTokenExpired,
    handleAuthChanged,
    openLogin,
  }
}

export type LoginSessionController = ReturnType<typeof createLoginSessionController>
