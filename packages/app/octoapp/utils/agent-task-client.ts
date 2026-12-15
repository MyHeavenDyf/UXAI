import { authTokenFromCredentials } from "./server"

export type AgentTaskRequest = {
  url: string
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
  signal?: AbortSignal
  onSseError?: (error: unknown) => void
}

/**
 * Minimal Product Task API client.
 *
 * The generated SDK does not expose the generic `get/post/sse` surface, so this
 * builds requests against the same server connection (URL + basic auth) the
 * rest of the app uses. The task API is internal to the app server.
 */
export type AgentTaskClient = {
  get(options: AgentTaskRequest): Promise<{ data: unknown }>
  post(options: AgentTaskRequest): Promise<{ data: unknown }>
  sse: { get(options: AgentTaskRequest): Promise<{ stream: AsyncIterable<unknown> }> }
}

export type AgentTaskServer = { url: string; username?: string; password?: string; directory?: string }

export function createAgentTaskClient(server: AgentTaskServer): AgentTaskClient {
  const base = server.url.replace(/\/$/, "")
  const headers: Record<string, string> = {
    ...(server.directory ? { "x-opencode-directory": server.directory } : {}),
    ...(server.password
      ? {
          Authorization: `Basic ${authTokenFromCredentials({
            username: server.username,
            password: server.password,
          })}`,
        }
      : {}),
  }

  const call = async (method: "GET" | "POST", options: AgentTaskRequest) => {
    const url = new URL(`${base}${options.url}`)
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value === undefined) continue
      url.searchParams.set(key, String(value))
    }
    const response = await fetch(url, {
      method,
      headers: {
        ...headers,
        ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    })
    if (!response.ok) {
      throw new Error(`${method} ${options.url} → ${response.status} ${await response.text()}`)
    }
    return { data: await response.json().catch(() => undefined) }
  }

  return {
    get: (options) => call("GET", options),
    post: (options) => call("POST", options),
    sse: {
      get: async (options) => ({ stream: readEvents(base, headers, options) }),
    },
  }
}

async function* readEvents(
  base: string,
  headers: Record<string, string>,
  options: AgentTaskRequest,
): AsyncGenerator<unknown> {
  const response = await fetch(`${base}${options.url}`, {
    headers: { ...headers, accept: "text/event-stream" },
    signal: options.signal,
  })
  if (!response.ok || !response.body) {
    const error = new Error(`GET ${options.url} → ${response.status} ${response.ok ? "empty body" : await response.text()}`)
    options.onSseError?.(error)
    throw error
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  while (true) {
    const { value, done } = await reader.read()
    if (done) return
    buffer += decoder.decode(value, { stream: true })
    const frames = buffer.split("\n\n")
    buffer = frames.pop() ?? ""
    for (const frame of frames) {
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n")
      if (!data) continue
      try {
        yield JSON.parse(data)
      } catch {
        // Sse.encode always writes JSON here; a malformed frame is dropped.
      }
    }
  }
}
