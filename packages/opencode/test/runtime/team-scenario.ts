export type StubCall = { id: string; name: string; args: Record<string, unknown> }
export type RequestState = { issued: Set<string>; results: Map<string, string>; role: string }

const ROLE_TOKEN = /\[\[M13T:([a-z0-9-]+)\]\]/
export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

export function textOf(message: Record<string, unknown>): string {
  const content = message.content
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((block) => {
      const value = asRecord(block)
      return value.type === "text" || value.type === undefined ? String(value.text ?? "") : ""
    })
    .join("\n")
}

export function readState(body: Record<string, unknown>): RequestState {
  const issued = new Set<string>()
  const results = new Map<string, string>()
  const messages = (body.messages ?? []) as Array<Record<string, unknown>>
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of (message.tool_calls ?? []) as Array<Record<string, unknown>>) {
        if (typeof call.id === "string") issued.add(call.id)
      }
    }
    if (message.role === "tool") {
      results.set(String(message.tool_call_id ?? message.toolCallId ?? ""), textOf(message))
    }
  }
  const token = messages
    .filter((message) => message.role === "user")
    .map((message) => ROLE_TOKEN.exec(textOf(message)))
    .filter((match) => match !== null)
    .at(-1)
  return { issued, results, role: token?.[1] ?? "" }
}

export function parseJson(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined
  try {
    return asRecord(JSON.parse(text))
  } catch {
    const match = /\{[\s\S]*\}/.exec(text)
    if (!match) return undefined
    try {
      return asRecord(JSON.parse(match[0]))
    } catch {
      return undefined
    }
  }
}

function sse(res: import("node:http").ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

export function answer(res: import("node:http").ServerResponse, calls: StubCall[] | null, text: string) {
  if (!calls || calls.length === 0) {
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" } }] })
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text } }] })
    sse(res, { id: "c", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })
    res.write("data: [DONE]\n\n")
    res.end()
    return
  }
  sse(res, {
    id: "c",
    object: "chat.completion.chunk",
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: calls.map((call, index) => ({
            index,
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          })),
        },
      },
    ],
  })
  sse(res, {
    id: "c",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
  })
  res.write("data: [DONE]\n\n")
  res.end()
}

const rootScript = (): ((state: RequestState) => StubCall[] | null) => (state) => {
  if (!state.issued.has("m13_root_create_a")) {
    return [
      {
        id: "m13_root_create_a",
        name: "team_task_create",
        args: { subject: "M13 native task A", description: "count a.txt", write_scopes: ["a.txt"] },
      },
      {
        id: "m13_root_create_b",
        name: "team_task_create",
        args: { subject: "M13 native task B", description: "count b.txt", write_scopes: ["b.txt"] },
      },
    ]
  }
  if (!state.issued.has("m13_root_sub_a")) {
    return [
      {
        id: "m13_root_sub_a",
        name: "subagent",
        args: {
          description: "child a",
          prompt: "[[M13T:child-a]] claim and complete M13 native task A",
          agent_preset: "octo_make",
        },
      },
      {
        id: "m13_root_sub_b",
        name: "subagent",
        args: {
          description: "child b",
          prompt: "[[M13T:child-b]] claim and complete M13 native task B",
          agent_preset: "octo_make",
        },
      },
    ]
  }
  return null
}

export const childScript =
  (role: string, subject: string) =>
  (state: RequestState): StubCall[] | null => {
    if (!state.issued.has(`${role}_list`)) {
      return [{ id: `${role}_list`, name: "team_task_list", args: { status: "pending" } }]
    }
    const tasks = parseJson(state.results.get(`${role}_list`))?.tasks
    if (!Array.isArray(tasks)) return null
    const task = tasks.map(asRecord).find((item) => item.subject === subject)
    if (task === undefined) return null
    const taskId = String(task.id)
    const revision = Number(task.revision)
    if (!state.issued.has(`${role}_claim`)) {
      return [
        {
          id: `${role}_claim`,
          name: "team_task_update",
          args: { task_id: taskId, expected_revision: revision, action: "claim" },
        },
      ]
    }
    const claimed = parseJson(state.results.get(`${role}_claim`))
    if (!state.issued.has(`${role}_complete`)) {
      return [
        {
          id: `${role}_complete`,
          name: "team_task_update",
          args: {
            task_id: taskId,
            expected_revision: Number(claimed?.revision ?? revision),
            action: "complete",
          },
        },
      ]
    }
    return null
  }

export function teamScenario() {
  const secondFinished = Promise.withResolvers<void>()
  const completed: string[] = []
  const scripts = new Map([
    ["root", rootScript()],
    ["child-a", childScript("child-a", "M13 native task A")],
    ["child-b", childScript("child-b", "M13 native task B")],
  ])
  return {
    completed,
    async respond(state: RequestState) {
      if (state.role === "child-a" && state.results.has("child-a_claim") && !state.issued.has("child-a_complete")) {
        const timer = setTimeout(secondFinished.resolve, 15000)
        await secondFinished.promise
        clearTimeout(timer)
      }
      if (
        state.results.has(state.role + "_complete") &&
        ["child-a", "child-b"].includes(state.role) &&
        !completed.includes(state.role)
      ) {
        completed.push(state.role)
        if (state.role === "child-b") secondFinished.resolve()
      }
      return scripts.get(state.role)?.(state) ?? null
    },
  }
}
