import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { showToast } from "@opencode-ai/ui/toast"
import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js"
import { useParams } from "@solidjs/router"
import {
  modelsApiAuthRevision,
  modelsApiToken,
  modelsApiUrl,
  publishedModelsApi,
  refreshModelsApi,
  type ApiModels,
} from "@/network/models-api"
import {
  clearReauthPolicyCache,
  readReauthPolicyCache,
  reauthDeadline,
  reauthPolicy,
  writeReauthPolicyCache,
  type ReauthPolicyResult,
} from "@/network/reauth-policy"
import { useGlobalSDK } from "@/context/global-sdk"
import { decode64 } from "@/utils/base64"
import { notifyStudioLoginSuccess } from "@/pages/studio/studio-permission-store"
import { clearAuth, getUser, setAuth, syncAuthFromLoginSuccess, type UserInfo } from "@/context/auth"

type LoginApi = {
  startLogin: () => Promise<{ loginCode: string; loginUrl: string }>
  cancelLogin: () => Promise<boolean>
  onLoginOpened: (cb: (data: { loginCode: string; loginUrl: string }) => void) => () => void
  onLoginSuccess: (cb: (data: {
    loginCode: string
    loginTimestamp: number
    uiplusToken: string
    cookie: string
    userInfo: UserInfo
  }) => void) => () => void
  onLoginTimeout: (cb: (data: { message: string }) => void) => () => void
  onLoginPollError: (cb: (data: { message: string }) => void) => () => void
  onTokenRefreshed: (cb: (data: { uiplusToken: string; previousToken: string }) => void) => () => void
  onTokenExpired: (cb: (data: { message: string; previousToken: string }) => void) => () => void
  onLoginExpiring: (cb: (data: { message: string }) => void) => () => void
  checkAuthReady: () => Promise<{ loginRequired: boolean; message?: string }>
}

const loginRequired = import.meta.env.VITE_OCTO_LOGIN_REQUIRED === "true"

function loginApi() {
  return (window as unknown as { api?: Partial<LoginApi> }).api
}

export function DialogLogin(props: { onLogin: () => void }) {
  const [status, setStatus] = createSignal<"idle" | "logging-in" | "error">("idle")
  let loginCode: string | undefined
  let loginAttempt = 0

  onMount(() => {
    if (!loginRequired) return
    const api = loginApi()
    const cleanups = [
      api?.onLoginSuccess?.((data) => {
        if (!loginCode || loginCode !== data.loginCode) return
        loginCode = undefined
        localStorage.setItem("loginTimestamp", String(data.loginTimestamp))
        syncAuthFromLoginSuccess(data.uiplusToken, data.cookie, data.userInfo)
        setStatus("idle")
        notifyStudioLoginSuccess()
        props.onLogin()
      }),
      api?.onLoginTimeout?.((data) => {
        console.warn("[AuthLogin] login timed out", data.message)
        loginCode = undefined
        loginAttempt++
        setStatus("error")
      }),
      api?.onLoginPollError?.((data) => console.warn("[AuthLogin] login poll failed", data.message)),
    ].filter((cleanup): cleanup is () => void => !!cleanup)

    onCleanup(() => cleanups.forEach((cleanup) => cleanup()))
  })

  const handleLogin = () => {
    const api = loginApi()
    if (!api?.startLogin) {
      console.error("[AuthLogin] login service is unavailable")
      setStatus("error")
      return
    }
    loginCode = undefined
    const attempt = ++loginAttempt
    setStatus("logging-in")
    void api.startLogin().then((result) => {
      if (attempt !== loginAttempt) return
      loginCode = result.loginCode
    }).catch((error) => {
      if (attempt !== loginAttempt) return
      console.error("[AuthLogin] failed to start login", error)
      setStatus("error")
    })
  }

  return (
    <Dialog class="login-dialog" transition>
      <div class="login-dialog-content">
        <div class="login-dialog-brand">
          <img class="login-dialog-logo" src="/OctoLogo.svg" alt="Octo Agent" />
          <h2 class="login-dialog-title">Octo Agent</h2>
          <p class="login-dialog-subtitle">您的全能设计与调研专家</p>
        </div>

        <div class="login-dialog-actions">
          <Button
            class="login-dialog-primary"
            variant="primary"
            onClick={handleLogin}
            disabled={status() === "logging-in"}
          >
            {status() === "logging-in" ? "登录中…" : "登录"}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export function LoginController() {
  const dialog = useDialog()
  const sdk = useGlobalSDK()
  const params = useParams()
  const directory = () => decode64(params.dir) || undefined
  const [loginPending, setLoginPending] = createSignal(false)

  onMount(() => {
    const api = loginApi()
    if (!loginRequired || !api?.checkAuthReady) return
    const previous = window.openLogin
    const testSeconds = import.meta.env.DEV ? Number(localStorage.getItem("octo.reauth.testSecondsPerHour")) : 0
    const fast = Number.isFinite(testSeconds) && testSeconds >= 1 && testSeconds <= 60
    const hourMs = fast ? testSeconds * 1_000 : 3_600_000
    const pollMs = fast ? 5_000 : 60_000
    const directoryDebounceMs = 400
    const probeCooldownMs = 10_000
    const lifecycle = new AbortController()
    let revision = 0
    let deadline: number | undefined
    let activeLoginTimestamp: number | undefined
    let warningSent = false
    let failures = 0
    let nextPoll: ReturnType<typeof setTimeout> | undefined
    let directoryTimer: ReturnType<typeof setTimeout> | undefined
    let loginDialogID: string | undefined
    let catalog: ApiModels | undefined
    let catalogRevision = -1
    let lastPolicyKind: ReauthPolicyResult["kind"] | undefined
    const lastProbe = new Map<string, number>()
    const probes = new Map<string, Promise<void>>()
    const loginIdentity = () => {
      const user = getUser()
      if (!user || user.uid === undefined || user.uid === null) return ""
      return `${user.uid}:${user.account ?? ""}`
    }
    const sessionKey = () => `${loginIdentity()}|${activeLoginTimestamp ?? ""}`
    const stopPolicyPoll = () => {
      revision++
      failures = 0
      if (nextPoll) clearTimeout(nextPoll)
      nextPoll = undefined
      if (directoryTimer) clearTimeout(directoryTimer)
      directoryTimer = undefined
    }
    const stopPolicy = () => {
      stopPolicyPoll()
      deadline = undefined
      activeLoginTimestamp = undefined
      warningSent = false
      lastPolicyKind = undefined
      lastProbe.clear()
    }
    const showLocked = () => {
      if (loginDialogID && dialog.active?.id === loginDialogID) return
      if (dialog.active?.dismissible === false) return
      // dismissible:false prevents Escape / overlay / other business dialogs from replacing
      // the login dialog. The owner can still close it with dialog.close(true) after success.
      dialog.show(() => <DialogLogin onLogin={() => {
        if (loginDialogID && dialog.active?.id === loginDialogID) dialog.close(true)
        startCheck(false)
      }} />, () => {
        loginDialogID = undefined
        void api.cancelLogin?.()
      }, { dismissible: false })
      loginDialogID = dialog.active?.id
    }
    const open = () => {
      stopPolicy()
      setLoginPending(true)
    }
    createEffect(() => {
      if (!loginPending() || dialog.active?.dismissible === false) return
      showLocked()
      setLoginPending(false)
    })
    const expire = () => {
      clearAuth()
      open()
    }
    const checkDeadline = () => {
      if (deadline === undefined || !modelsApiToken()) return
      const remaining = deadline - Date.now()
      if (remaining <= 0) return expire()
      if (remaining <= (fast ? 3_000 : 3_600_000) && !warningSent) {
        warningSent = true
        showToast({ title: "登录即将到期，请尽快重新登录" })
      }
    }
    const fetchSnapshot = async (scope: string | undefined) => {
      const client = sdk.createClient({
        directory: scope,
        signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(6_000)]),
        throwOnError: true,
      })
      const snapshot = await client.modelStatus.list(scope ? { directory: scope } : undefined)
      if (!snapshot.data) throw new Error("未获取到模型健康状态")
      return { enabled: snapshot.data.enabled !== false, models: snapshot.data.models ?? [] }
    }
    const runProbe = async (providerIDs: string[], scope: string | undefined) => {
      const client = sdk.createClient({
        directory: scope,
        signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(5_000)]),
        throwOnError: true,
      })
      const finished = new Set<string>()
      let onCompleted = () => {}
      const off = sdk.event.listen(({ name, details }) => {
        if (scope && name !== scope && name !== "global") return
        if (details.type !== "model.status.check.completed") return
        finished.add(details.properties.taskId)
        onCompleted()
      })
      const probeSignal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(5_000)])
      try {
        const result = await client.modelStatus.refresh({
          directory: scope,
          modelStatusRefresh: { providerInstanceIds: providerIDs },
        })
        const tasks = result.data?.tasks ?? []
        await new Promise<void>((resolve) => {
          const done = () => {
            probeSignal.removeEventListener("abort", done)
            resolve()
          }
          onCompleted = () => {
            if (tasks.every((task) => finished.has(task.taskId))) done()
          }
          if (probeSignal.aborted) return done()
          probeSignal.addEventListener("abort", done, { once: true })
          onCompleted()
        })
      } catch {
        // 没有探测证据时，仍尝试读取现有快照。
      } finally {
        off()
      }
    }
    const probeHealth = (providerIDs: string[], scope: string | undefined) => {
      const key = `${sessionKey()}|${scope ?? ""}|${providerIDs.slice().sort().join(",")}`
      const existing = probes.get(key)
      if (existing) return existing
      const task = runProbe(providerIDs, scope).finally(() => {
        if (probes.get(key) === task) probes.delete(key)
        lastProbe.set(scope ?? "", Date.now())
      })
      probes.set(key, task)
      return task
    }
    const shouldProbe = (scope: string | undefined) => {
      const at = lastProbe.get(scope ?? "")
      return at === undefined || Date.now() - at >= probeCooldownMs
    }
    const loadCatalog = async (refresh: boolean) => {
      if (!modelsApiUrl()) return undefined
      if (!refresh && catalog && catalogRevision === modelsApiAuthRevision()) return catalog
      const models = await refreshModelsApi()
      catalog = models
      catalogRevision = modelsApiAuthRevision()
      return models
    }
    const restoreDeadline = (loginTimestamp: number) => {
      const identity = loginIdentity()
      if (!identity) return
      const cached = readReauthPolicyCache(localStorage, identity, loginTimestamp)
      if (!cached) return
      const restored = reauthDeadline(loginTimestamp, cached.hours, hourMs)
      if (restored === undefined) return
      deadline = restored
      warningSent = false
    }
    const applyPolicy = (result: ReauthPolicyResult, loginTimestamp: number) => {
      lastPolicyKind = result.kind
      if (result.kind === "confirmed") {
        const computed = reauthDeadline(loginTimestamp, result.hours, hourMs)
        if (computed === undefined) return
        if (computed !== deadline) warningSent = false
        deadline = computed
        const identity = loginIdentity()
        if (identity) {
          writeReauthPolicyCache(localStorage, {
            identity,
            loginTimestamp,
            hours: result.hours,
            confirmedAt: Date.now(),
          })
        }
      } else if (result.kind === "disabled") {
        if (deadline !== undefined) warningSent = false
        deadline = undefined
        clearReauthPolicyCache(localStorage)
      }
      // unknown: keep the last confirmed deadline/cache, wait for fresher evidence.
      checkDeadline()
    }
    const updatePolicy = async (
      probe: boolean,
      expected: number,
      loginTimestamp: number,
      refreshCatalog: boolean,
    ): Promise<"stale" | "done" | "unknown"> => {
      const authRevision = modelsApiAuthRevision()
      const scope = directory()
      const isCurrent = () =>
        expected === revision &&
        authRevision === modelsApiAuthRevision() &&
        !lifecycle.signal.aborted &&
        !!modelsApiToken()
      const models = await loadCatalog(refreshCatalog)
      if (!isCurrent()) return "stale"
      if (!models) {
        applyPolicy({ kind: "unknown" }, loginTimestamp)
        return "unknown"
      }
      const ids = Object.entries(models).flatMap(([id, provider]) => provider?.reauth_after_hours ? [id] : [])
      let result: ReauthPolicyResult = reauthPolicy(models, [])
      if (ids.length) {
        const snapshot = await fetchSnapshot(scope)
        if (!isCurrent()) return "stale"
        if (scope !== directory()) return "stale"
        result = reauthPolicy(models, snapshot.models, { enabled: snapshot.enabled })
        if (result.kind === "unknown" && probe && shouldProbe(scope)) {
          await probeHealth(ids, scope)
          if (!isCurrent()) return "stale"
          if (scope !== directory()) return "stale"
          const after = await fetchSnapshot(scope)
          if (!isCurrent()) return "stale"
          if (scope !== directory()) return "stale"
          result = reauthPolicy(models, after.models, { enabled: after.enabled })
        }
      }
      if (!isCurrent()) return "stale"
      applyPolicy(result, loginTimestamp)
      return result.kind === "unknown" ? "unknown" : "done"
    }
    const schedulePoll = (expected: number, loginTimestamp: number) => {
      if (expected !== revision || lifecycle.signal.aborted) return
      const delay = Math.min(pollMs * 2 ** failures, 5 * 60_000) * (fast ? 1 : 0.9 + Math.random() * 0.2)
      nextPoll = setTimeout(() => {
        nextPoll = undefined
        void pollPolicy(expected, loginTimestamp, lastPolicyKind === "unknown" || lastPolicyKind === undefined)
      }, delay)
    }
    async function pollPolicy(expected: number, loginTimestamp: number, probe = false) {
      if (expected !== revision || lifecycle.signal.aborted || !modelsApiToken()) return
      try {
        const outcome = await updatePolicy(probe, expected, loginTimestamp, true)
        if (outcome === "stale") return
        failures = 0
      } catch (error) {
        if (expected !== revision || lifecycle.signal.aborted) return
        failures = Math.min(failures + 1, 4)
        console.warn("[AuthLogin] remote login policy refresh failed", error)
      }
      schedulePoll(expected, loginTimestamp)
    }
    createEffect(on(directory, () => {
      if (activeLoginTimestamp === undefined || !modelsApiToken()) return
      // Debounce rapid directory switches and invalidate results from the old directory.
      stopPolicyPoll()
      directoryTimer = setTimeout(() => {
        directoryTimer = undefined
        const loginTimestamp = activeLoginTimestamp
        if (loginTimestamp === undefined || !modelsApiToken()) return
        // Reuse the already-published catalog; only health evidence needs refreshing.
        void pollPolicy(revision, loginTimestamp, true)
      }, directoryDebounceMs)
    }, { defer: true }))
    function startCheck(validateToken: boolean) {
      stopPolicy()
      const expected = revision
      void checkStartup(validateToken, expected, 0)
    }
    async function checkStartup(validateToken: boolean, expected: number, attempt: number) {
      let needsTokenValidation = validateToken
      let catalogReady: Promise<boolean> | undefined
      try {
        const loginTimestamp = Number(localStorage.getItem("loginTimestamp"))
        const hasLogin = !!modelsApiToken() && Number.isSafeInteger(loginTimestamp) && loginTimestamp > 0
        // Restore and enforce the confirmed deadline immediately, even while token validation
        // is still running or temporarily failing. Network errors must never extend it.
        if (hasLogin) {
          activeLoginTimestamp = loginTimestamp
          restoreDeadline(loginTimestamp)
          checkDeadline()
          if (expected !== revision || lifecycle.signal.aborted) return
        }
        // Start loading the catalog immediately while the auth endpoint is still validating.
        // This keeps Auto usable even when token validation is briefly slow/failing.
        if (needsTokenValidation && hasLogin && modelsApiUrl()) {
          catalogReady = loadCatalog(true).then(() => true).catch((error) => {
            console.warn("[AuthLogin] early model catalog load failed", error)
            return false
          })
        }
        if (needsTokenValidation) {
          const state = await api?.checkAuthReady?.()
          if (expected !== revision || lifecycle.signal.aborted) return
          if (state?.loginRequired) return expire()
          needsTokenValidation = false
        }
        if (!hasLogin) return expire()
        const refreshed = catalogReady ? await catalogReady : false
        if (expected !== revision || lifecycle.signal.aborted) return
        const outcome = await updatePolicy(true, expected, loginTimestamp, !refreshed)
        if (outcome === "stale") return
        if (expected !== revision || lifecycle.signal.aborted) return
        schedulePoll(expected, loginTimestamp)
      } catch (reason) {
        if (expected !== revision || lifecycle.signal.aborted) return
        console.warn("[AuthLogin] startup check failed", reason)
        const delay = Math.min(2_000 * 2 ** attempt, 60_000)
        nextPoll = setTimeout(() => {
          nextPoll = undefined
          if (expected !== revision || lifecycle.signal.aborted) return
          void checkStartup(needsTokenValidation, expected, attempt + 1)
        }, delay)
      }
    }
    const launcher = () => expire()
    window.openLogin = launcher

    const cleanups = [
      api?.onTokenRefreshed?.(({ uiplusToken, previousToken }) => {
        if (!uiplusToken || !previousToken || modelsApiToken() !== previousToken) return
        setAuth({ token: uiplusToken })
        // Refresh model headers with the renewed token without touching user preferences.
        void refreshModelsApi().catch((error) => console.warn("[AuthLogin] model refresh after token renewal failed", error))
      }),
      api?.onTokenExpired?.(({ previousToken }) => {
        if (previousToken && modelsApiToken() === previousToken) expire()
      }),
      api?.onLoginExpiring?.(({ message }) => showToast({ title: message })),
    ].filter((cleanup): cleanup is () => void => !!cleanup)

    const timer = setInterval(checkDeadline, fast ? 250 : 10_000)
    const onAuthChanged = () => { if (!modelsApiToken()) stopPolicy() }
    window.addEventListener("octo:auth-changed", onAuthChanged)
    window.addEventListener("focus", checkDeadline)
    startCheck(true)
    onCleanup(() => {
      lifecycle.abort()
      stopPolicy()
      probes.clear()
      catalog = undefined
      catalogRevision = -1
      clearInterval(timer)
      window.removeEventListener("octo:auth-changed", onAuthChanged)
      window.removeEventListener("focus", checkDeadline)
      cleanups.forEach((cleanup) => cleanup())
      if (window.openLogin === launcher) window.openLogin = previous
    })
  })

  return null
}
