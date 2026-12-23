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
  refreshModelsApi,
  updateModelsApiAuth,
} from "@/network/models-api"
import { createLoginSessionController } from "./login-session-controller"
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
    const lifecycle = new AbortController()
    let loginDialogID: string | undefined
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
    const probeHealth = async (providerIDs: string[], scope: string | undefined) => {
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
    const controller = createLoginSessionController({
      checkAuthReady: () => api?.checkAuthReady?.() ?? Promise.resolve({ loginRequired: false }),
      modelToken: modelsApiToken,
      modelsApiUrl,
      authRevision: modelsApiAuthRevision,
      identity: () => {
        const user = getUser()
        if (!user || user.uid === undefined || user.uid === null) return ""
        return `${user.uid}:${user.account ?? ""}`
      },
      directory,
      loginTimestamp: () => localStorage.getItem("loginTimestamp"),
      storage: localStorage,
      clearAuth,
      setToken: (token) => setAuth({ token }),
      refreshModels: refreshModelsApi,
      refreshModelsAfterRenewal: async (token) => {
        await updateModelsApiAuth(token)
        await refreshModelsApi()
      },
      fetchSnapshot,
      probeHealth,
      onOpenLogin: () => setLoginPending(true),
      onWarning: (message) => showToast({ title: message }),
      onLoginDeadline: (deadline) => showToast({
        variant: "success",
        title: "登录成功",
        description: deadline === undefined
          ? "未设置固定的重新登录期限"
          : `登录过期时间：${new Date(deadline).toLocaleString("zh-CN", {
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit",
              hour12: false,
            })}`,
      }),
      warn: (message, error) => console.warn(message, error),
      hourMs,
      pollMs,
      fast,
      directoryDebounceMs: 400,
      probeCooldownMs: 10_000,
      deadlineCheckMs: fast ? 250 : 10_000,
      fastWarningMs: fast ? 3_000 : 3_600_000,
    })
    const showLocked = () => {
      if (loginDialogID && dialog.active?.id === loginDialogID) return
      if (dialog.active?.dismissible === false) return
      // dismissible:false prevents Escape / overlay / other business dialogs from replacing
      // the login dialog. The owner can still close it with dialog.close(true) after success.
      dialog.show(() => <DialogLogin onLogin={() => {
        if (loginDialogID && dialog.active?.id === loginDialogID) dialog.close(true)
        controller.startCheck(false, true)
      }} />, () => {
        loginDialogID = undefined
        void api.cancelLogin?.()
      }, { dismissible: false })
      loginDialogID = dialog.active?.id
    }
    createEffect(() => {
      if (!loginPending() || dialog.active?.dismissible === false) return
      showLocked()
      setLoginPending(false)
    })
    const launcher = () => controller.openLogin()
    window.openLogin = launcher

    const cleanups = [
      api?.onTokenRefreshed?.(({ uiplusToken, previousToken }) => {
        controller.handleTokenRefreshed(uiplusToken, previousToken)
      }),
      api?.onTokenExpired?.(({ previousToken }) => controller.handleTokenExpired(previousToken)),
      api?.onLoginExpiring?.(({ message }) => showToast({ title: message })),
    ].filter((cleanup): cleanup is () => void => !!cleanup)

    const onAuthChanged = () => controller.handleAuthChanged()
    window.addEventListener("octo:auth-changed", onAuthChanged)
    window.addEventListener("focus", controller.checkDeadline)
    createEffect(on(directory, () => controller.handleDirectoryChanged(), { defer: true }))
    controller.start(true)
    onCleanup(() => {
      lifecycle.abort()
      controller.dispose()
      window.removeEventListener("octo:auth-changed", onAuthChanged)
      window.removeEventListener("focus", controller.checkDeadline)
      cleanups.forEach((cleanup) => cleanup())
      if (window.openLogin === launcher) window.openLogin = previous
    })
  })

  return null
}
