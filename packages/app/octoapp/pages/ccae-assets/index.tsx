import { createSignal, onCleanup, onMount, Show, type JSX } from "solid-js"

type DesignHubStatus = {
  running: boolean
  url: string | null
  dir: string | null
  dataDir: string | null
  error?: string
}

type DesignHubApi = {
  designHubStart?: () => Promise<DesignHubStatus>
}

function getDesignHubApi(): DesignHubApi | undefined {
  return (window as unknown as { api?: DesignHubApi }).api
}

export default function CcaeAssetsPage(): JSX.Element {
  const [url, setUrl] = createSignal<string | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [loading, setLoading] = createSignal(true)
  let disposed = false

  const load = async () => {
    setLoading(true)
    setError(null)
    const api = getDesignHubApi()
    if (typeof api?.designHubStart !== "function") {
      setError("当前环境不支持 ICT Design Hub（缺少桌面端桥接）")
      setLoading(false)
      return
    }
    try {
      const status = await api.designHubStart()
      if (disposed) return
      if (status?.url) {
        setUrl(status.url)
      } else {
        setError(status?.error || "ICT Design Hub 服务未启动")
      }
    } catch (err) {
      if (!disposed) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!disposed) setLoading(false)
    }
  }

  onMount(() => {
    void load()
  })

  onCleanup(() => {
    disposed = true
  })

  return (
    <div class="h-full w-full" style={{ background: "var(--octo-surface-page, #ffffff)" }}>
      <Show
        when={url()}
        fallback={
          <div
            class="flex h-full w-full flex-col items-center justify-center gap-3"
            style={{ color: "var(--octo-text-secondary, #6b7280)" }}
          >
            <Show when={!loading()} fallback={<span>正在启动 ICT Design Hub…</span>}>
              <span>{error() || "ICT Design Hub 服务未启动"}</span>
              <button
                type="button"
                onClick={() => void load()}
                style={{
                  padding: "6px 14px",
                  "border-radius": "6px",
                  border: "1px solid var(--octo-border-default, #d1d5db)",
                  background: "var(--octo-surface-raised, #ffffff)",
                  color: "var(--octo-text-primary, #111827)",
                  "font-size": "13px",
                  cursor: "pointer",
                }}
              >
                重试
              </button>
            </Show>
          </div>
        }
      >
        <iframe
          src={url() ?? undefined}
          title="CCAE资产"
          class="h-full w-full"
          style={{ border: "none", background: "var(--octo-surface-page, #ffffff)" }}
          allow="clipboard-read; clipboard-write"
        />
      </Show>
    </div>
  )
}
