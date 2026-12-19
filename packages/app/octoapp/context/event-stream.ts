import { dict as en } from "@/i18n/en"
import { dict as zh } from "@/i18n/zh"

// M10-D-9: pure event-stream decisions, kept out of `global-sdk.tsx` so their
// tests never load the provider's `.tsx` graph (loading it without the Solid
// transform poisons the module cache for every later `.tsx` test in the process).
/**
 * M10-D-9: what the user is told about the event stream.
 *
 * The stream loop already logged every failure (`console.error` + perf warn),
 * but nothing reached the user: a desktop client that lost its event stream
 * showed a frozen session with no explanation. The decision is kept pure so it
 * is testable without rendering the provider; `notify` below turns an alert
 * into a toast.
 */
export type EventStreamTextKey = "eventStream.lost" | "eventStream.restored" | "eventStream.offline"

export type EventStreamAlert = {
  key: EventStreamTextKey
  variant: "error" | "success"
  params?: Record<string, string | number>
}

export type EventStreamStatus = "connecting" | "connected" | "reconnecting" | "offline"

/** One silent retry first: a single blip must not interrupt the user. */
export const EVENT_STREAM_ALERT_AFTER_FAILURES = 2

// i18n keys still have to be added to octoapp/i18n/{en,zh}.ts (owned by another
// agent in this batch); until then these fallbacks keep the text readable
// instead of rendering a raw key.
const EVENT_STREAM_TEXT: Record<EventStreamTextKey, { zh: string; en: string }> = {
  "eventStream.lost": {
    zh: "实时连接中断，正在自动重连（{{error}}）",
    en: "Live connection lost, reconnecting ({{error}})",
  },
  "eventStream.restored": { zh: "实时连接已恢复", en: "Live connection restored" },
  "eventStream.offline": {
    zh: "网络已断开，恢复后将自动重连",
    en: "You are offline; the app reconnects when the network is back",
  },
}

export function eventStreamText(key: EventStreamTextKey, locale: string) {
  const dict = locale.toLowerCase().startsWith("zh") ? zh : en
  const value = (dict as Record<string, string>)[key]
  if (typeof value === "string" && value.length > 0) return value
  const entry = EVENT_STREAM_TEXT[key]
  return locale.toLowerCase().startsWith("zh") ? entry.zh : entry.en
}

export function createEventStreamAlerts() {
  let status: EventStreamStatus = "connecting"
  /** An outage is already on screen; do not stack another toast on every retry. */
  let announced = false
  let failures = 0
  return {
    get status() {
      return status
    },
    connected(): EventStreamAlert | undefined {
      if (status === "connected") return undefined
      status = "connected"
      failures = 0
      if (!announced) return undefined
      announced = false
      return { key: "eventStream.restored", variant: "success" }
    },
    failed(error: string): EventStreamAlert | undefined {
      failures += 1
      if (status !== "offline") status = "reconnecting"
      if (announced || failures < EVENT_STREAM_ALERT_AFTER_FAILURES) return undefined
      announced = true
      return { key: "eventStream.lost", variant: "error", params: { error } }
    },
    offline(): EventStreamAlert | undefined {
      status = "offline"
      if (announced) return undefined
      announced = true
      return { key: "eventStream.offline", variant: "error" }
    },
    /** Back online is not back connected: only a real connection says "restored". */
    online(): EventStreamAlert | undefined {
      if (status === "offline") status = "reconnecting"
      return undefined
    },
  }
}

/**
 * M10-D-9: `Last-Event-ID` across the outer reconnect loop.
 *
 * The SDK only remembers the last id inside one `createSseClient` call, and the
 * loop here starts a new call per attempt (`sseMaxRetryAttempts: 1`), so the id
 * has to be carried by the caller. The server does not emit `id:` yet (see the
 * report: backend change required) — sending the header is inert until then.
 */
export function createEventStreamResume() {
  let last: string | undefined
  return {
    record(id?: string) {
      if (id) last = id
    },
    headers(): Record<string, string> | undefined {
      return last ? { "Last-Event-ID": last } : undefined
    },
    get lastEventId() {
      return last
    },
  }
}
