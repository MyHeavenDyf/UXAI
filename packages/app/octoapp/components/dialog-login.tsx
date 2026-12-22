import { Button } from "@opencode-ai/ui/button"
import { Dialog } from "@opencode-ai/ui/dialog"
import { useDialog } from "@opencode-ai/ui/context/dialog"
import { showToast } from "@opencode-ai/ui/toast"
import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js"
import { useParams } from "@solidjs/router"
import { fetchModelsApi, modelsApiToken, modelsApiUrl, publishModelsApi } from "@/network/models-api"
import { reauthDeadline, reauthHours } from "@/network/reauth-policy"
import { useGlobalSDK } from "@/context/global-sdk"
import { decode64 } from "@/utils/base64"
import { notifyStudioLoginSuccess } from "@/pages/studio/studio-permission-store"
import { clearAuth, setAuth, syncAuthFromLoginSuccess, type UserInfo } from "@/context/auth"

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
    setStatus("logging-in")
    void api.startLogin().then((result) => {
      loginCode = result.loginCode
    }).catch((error) => {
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
    const lifecycle = new AbortController()
    let revision = 0
    let deadline: number | undefined
    let activeLoginTimestamp: number | undefined
    let warningSent = false
    let failures = 0
    let nextPoll: ReturnType<typeof setTimeout> | undefined
    let removeDismissBlocker: (() => void) | undefined
    let loginDialogID: string | undefined
    const stopPolicyPoll = () => {
      revision++
      failures = 0
      if (nextPoll) clearTimeout(nextPoll)
      nextPoll = undefined
    }
    const stopPolicy = () => {
      stopPolicyPoll()
      deadline = undefined
      activeLoginTimestamp = undefined
      warningSent = false
    }
    const showLocked = () => {
      if (loginDialogID && dialog.active?.id === loginDialogID) return
      if (dialog.active?.dismissible === false) return
      removeDismissBlocker?.()
      const blockEscape = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      const blockOutsideClick = (event: Event) => {
        const target = event.target
        if (!(target instanceof Element) || !target.closest('[data-component="dialog-overlay"]')) return
        event.preventDefault()
        event.stopImmediatePropagation()
      }
      const cleanup = () => {
        window.removeEventListener("keydown", blockEscape, true)
        window.removeEventListener("pointerdown", blockOutsideClick, true)
        window.removeEventListener("click", blockOutsideClick, true)
        if (removeDismissBlocker === cleanup) removeDismissBlocker = undefined
      }
      window.addEventListener("keydown", blockEscape, true)
      window.addEventListener("pointerdown", blockOutsideClick, true)
      window.addEventListener("click", blockOutsideClick, true)
      removeDismissBlocker = cleanup
      dialog.show(() => <DialogLogin onLogin={() => {
        if (loginDialogID && dialog.active?.id === loginDialogID) dialog.close()
        startCheck(false)
      }} />, () => {
        cleanup()
        loginDialogID = undefined
        void api.cancelLogin?.()
      })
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

    const readHealth = async (initial: boolean, providerIDs: string[], scope: string | undefined) => {
      if (!providerIDs.length) return []
      const clientFor = (timeout: number) => sdk.createClient({
        directory: scope,
        signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(timeout)]),
        throwOnError: true,
      })
      if (initial) {
        // 等待本轮探测完成。没有在限时内拿到结论的提供商按未知处理。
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
          const result = await clientFor(5_000).modelStatus.refresh({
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
      const snapshot = await clientFor(6_000).modelStatus.list(scope ? { directory: scope } : undefined)
      if (!snapshot.data) throw new Error("未获取到模型健康状态")
      return snapshot.data.enabled === false ? [] : snapshot.data.models
    }

    const updatePolicy = async (initial: boolean, expected: number, loginTimestamp: number) => {
      const catalog = modelsApiUrl() ? await fetchModelsApi() : {}
      if (expected !== revision || lifecycle.signal.aborted || !modelsApiToken()) return false
      await publishModelsApi(catalog)
      if (expected !== revision || lifecycle.signal.aborted || !modelsApiToken()) return false
      const ids = Object.entries(catalog).flatMap(([id, provider]) => provider?.reauth_after_hours ? [id] : [])
      const scope = directory()
      const health = await readHealth(initial, ids, scope)
      if (expected !== revision || lifecycle.signal.aborted || !modelsApiToken()) return false
      if (scope !== directory()) throw new Error("模型健康检查期间工作目录已切换")
      const computed = reauthDeadline(loginTimestamp, reauthHours(catalog, health), hourMs)
      if (computed !== deadline) warningSent = false
      deadline = computed
      checkDeadline()
      if (expected !== revision) return false
      return true
    }
    const schedulePoll = (expected: number, loginTimestamp: number) => {
      if (expected !== revision || lifecycle.signal.aborted) return
      const delay = Math.min(pollMs * 2 ** failures, 5 * 60_000) * (fast ? 1 : 0.9 + Math.random() * 0.2)
      nextPoll = setTimeout(() => {
        nextPoll = undefined
        void pollPolicy(expected, loginTimestamp)
      }, delay)
    }
    async function pollPolicy(expected: number, loginTimestamp: number, probe = false) {
      if (expected !== revision || lifecycle.signal.aborted || !modelsApiToken()) return
      try {
        if (!await updatePolicy(probe, expected, loginTimestamp)) return
        failures = 0
      } catch (error) {
        if (expected !== revision || lifecycle.signal.aborted) return
        failures = Math.min(failures + 1, 4)
        console.warn("[AuthLogin] remote login policy refresh failed", error)
      }
      schedulePoll(expected, loginTimestamp)
    }
    createEffect(on(directory, () => {
      const loginTimestamp = activeLoginTimestamp
      if (loginTimestamp === undefined || !modelsApiToken()) return
      // Keep enforcing the last confirmed deadline until the new directory can replace it.
      stopPolicyPoll()
      void pollPolicy(revision, loginTimestamp, true)
    }, { defer: true }))
    function startCheck(validateToken: boolean) {
      stopPolicy()
      const expected = revision
      void checkStartup(validateToken, expected, 0)
    }
    async function checkStartup(validateToken: boolean, expected: number, attempt: number) {
      let needsTokenValidation = validateToken
      try {
        if (needsTokenValidation) {
          const state = await api?.checkAuthReady?.()
          if (expected !== revision || lifecycle.signal.aborted) return
          if (state?.loginRequired) return expire()
          needsTokenValidation = false
        }
        const loginTimestamp = Number(localStorage.getItem("loginTimestamp"))
        if (!modelsApiToken() || !Number.isSafeInteger(loginTimestamp) || loginTimestamp <= 0) return expire()
        if (!await updatePolicy(true, expected, loginTimestamp)) return
        activeLoginTimestamp = loginTimestamp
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
    const launcher = () => open()
    window.openLogin = launcher

    const cleanups = [
      api?.onTokenRefreshed?.(({ uiplusToken, previousToken }) => {
        if (uiplusToken && previousToken && modelsApiToken() === previousToken) setAuth({ token: uiplusToken })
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
      clearInterval(timer)
      window.removeEventListener("octo:auth-changed", onAuthChanged)
      window.removeEventListener("focus", checkDeadline)
      removeDismissBlocker?.()
      cleanups.forEach((cleanup) => cleanup())
      if (window.openLogin === launcher) window.openLogin = previous
    })
  })

  return null
}
