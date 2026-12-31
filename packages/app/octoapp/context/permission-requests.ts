import type { PermissionRequest } from "@opencode-ai/sdk/v2/client"
import { createStore } from "solid-js/store"
import { acceptKey } from "./permission-auto-respond"

type Reply = "once" | "always" | "reject"
type Result = { data?: unknown; error?: unknown; response?: { status: number } }

function failure(value: unknown) {
  const result = value as (Result & { status?: number }) | undefined
  const error = result?.error ?? value
  const detail = error as { name?: string; message?: string; code?: string; status?: number } | undefined
  const status = result?.response?.status ?? result?.status ?? detail?.status
  const message = typeof error === "string" ? error : detail?.message
  return { status, message, name: detail?.name, code: detail?.code }
}

function transient(value: unknown) {
  const error = failure(value)
  if (error.status) return [408, 429, 500, 502, 503, 504].includes(error.status)
  return (
    error.name === "TimeoutError" ||
    error.name === "NetworkError" ||
    /^(ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN)$/.test(error.code ?? "") ||
    /failed to fetch|fetch failed|network ?error|load failed|network request failed|timed out/i.test(
      error.message ?? "",
    )
  )
}

const ttl = 60 * 60 * 1000
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function retryPermission<T>(send: () => Promise<T>, valid = () => true, wait = delay) {
  for (const backoff of [500, 1500, 0]) {
    if (!valid()) return
    try {
      return await send()
    } catch (error) {
      if (!valid()) return
      if (!backoff || !transient(error)) throw error
      await wait(backoff)
    }
  }
}

export function createPermissionRequests(input: {
  pending: (perm: PermissionRequest, directory: string) => boolean
  allowed: (perm: PermissionRequest, directory: string) => boolean
  remove: (perm: Pick<PermissionRequest, "id" | "sessionID">, directory: string) => void
  send: (perm: PermissionRequest, directory: string, response: Reply) => Promise<Result>
  wait?: typeof delay
  waitingDelay?: number
}) {
  const [hidden, setHidden] = createStore<Record<string, boolean | undefined>>({})
  const [waiting, setWaiting] = createStore<Record<string, boolean | undefined>>({})
  const active = new Map<
    string,
    { valid: () => boolean; sending: boolean; manual: boolean; timer?: ReturnType<typeof setTimeout> }
  >()
  const responded = new Map<string, { time: number; done: boolean }>()
  const keyOf = (perm: Pick<PermissionRequest, "id" | "sessionID">, directory: string) =>
    acceptKey(perm.sessionID, directory) + "/" + perm.id

  function remember(key: string, done: boolean) {
    responded.delete(key)
    responded.set(key, { time: Date.now(), done })
    for (const [id, entry] of responded) {
      if (responded.size <= 1000 && Date.now() - entry.time < ttl) break
      responded.delete(id)
    }
  }

  function release(key: string) {
    const job = active.get(key)
    if (job?.timer) clearTimeout(job.timer)
    active.delete(key)
    setHidden(key, undefined)
    setWaiting(key, undefined)
  }

  function finish(perm: Pick<PermissionRequest, "id" | "sessionID">, directory: string) {
    const key = keyOf(perm, directory)
    remember(key, true)
    input.remove(perm, directory)
    release(key)
  }

  async function run(perm: PermissionRequest, directory: string, response?: Reply) {
    if (perm.permission === "retry_interrupted_tool" && !response) return
    const key = keyOf(perm, directory)
    const previous = responded.get(key)
    if (previous && Date.now() - previous.time < ttl) {
      if (previous.done) return input.remove(perm, directory)
      if (!response) return
    }
    if (!input.pending(perm, directory)) return
    const current = active.get(key)
    if (current && (!response || current.sending || current.manual)) return
    const job: { valid: () => boolean; sending: boolean; manual: boolean; timer?: ReturnType<typeof setTimeout> } = {
      manual: !!response,
      sending: false,
      valid: () => input.pending(perm, directory) && (!!response || input.allowed(perm, directory)),
    }
    if (!job.valid()) return
    active.set(key, job)
    setHidden(key, response ? undefined : true)
    if (!response) {
      job.timer = setTimeout(() => {
        if (active.get(key) === job && job.valid()) setWaiting(key, true)
      }, input.waitingDelay ?? 3000)
    }
    const valid = () => active.get(key) === job && job.valid()
    const send = async () => {
      job.sending = true
      try {
        const result = await input.send(perm, directory, response ?? "once")
        if (result?.data !== true || result.error != null || (result.response?.status ?? 200) >= 400) throw result
        return true
      } finally {
        job.sending = false
      }
    }
    try {
      const done = response ? await send() : await retryPermission(send, valid, input.wait)
      if (done && active.get(key) === job) finish(perm, directory)
    } catch (error) {
      if (active.get(key) !== job || !input.pending(perm, directory)) return
      const detail = failure(error)
      if (detail.status === 404 && detail.message === `Permission request not found: ${perm.id}`) {
        return finish(perm, directory)
      }
      remember(key, false)
      if (response) throw new Error(detail.message || "Permission request failed")
    } finally {
      if (active.get(key) === job) release(key)
    }
  }

  return {
    run,
    finish,
    completed(perm: PermissionRequest, directory: string) {
      const entry = responded.get(keyOf(perm, directory))
      return !!entry?.done && Date.now() - entry.time < ttl
    },
    hidden: (perm: PermissionRequest, directory: string) => !!hidden[keyOf(perm, directory)],
    waiting: (perm: PermissionRequest, directory: string) => !!waiting[keyOf(perm, directory)],
    recheck() {
      for (const [key, job] of active) {
        if (job.valid()) continue
        if (job.timer) clearTimeout(job.timer)
        job.timer = undefined
        setWaiting(key, undefined)
        if (job.sending) job.valid = () => false
        if (!job.sending) release(key)
      }
    },
    dispose() {
      for (const key of active.keys()) release(key)
      responded.clear()
    },
  }
}
