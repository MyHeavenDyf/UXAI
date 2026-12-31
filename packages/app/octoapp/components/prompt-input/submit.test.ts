import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { Prompt } from "@/context/prompt"

let createPromptSubmit: typeof import("./submit").createPromptSubmit
let sendFollowupDraft: typeof import("./submit").sendFollowupDraft

const createdClients: string[] = []
const createdSessions: string[] = []
const enabledAutoAccept: Array<{ sessionID: string; directory: string }> = []
const disabledAutoAccept: Array<{ sessionID: string; directory: string }> = []
const optimistic: Array<{
  directory?: string
  sessionID?: string
  message: {
    agent: string
    model: { providerID: string; modelID: string }
    variant?: string
  }
}> = []
const optimisticSeeded: boolean[] = []
const storedSessions: Record<string, Array<{ id: string; title?: string }>> = {}
const promoted: Array<{ directory: string; sessionID: string }> = []
const sentShell: string[] = []
const syncedDirectories: string[] = []
const sentCommands: Array<Record<string, any>> = []
const sentPrompts: Array<Record<string, any>> = []
const abortedSessionIDs: string[] = []
const storeSetCalls: unknown[][] = []
const toastCalls: unknown[] = []
let abortResult: () => Promise<unknown> = async () => ({ data: true })

let params: { id?: string } = {}
let selected = "/repo/worktree-a"
let variant: string | undefined
let modelSelection: { providerID: string; modelID: string; candidates?: string[] } = {
  providerID: "provider",
  modelID: "model",
}
let autoCandidatesSnapshot: string[] | undefined = ["provider-a/model-a", "provider-b/model-b"]
let commandList: Array<{ name: string }> = []

let promptValue: Prompt = [{ type: "text", content: "ls", start: 0, end: 2 }]

const clientFor = (directory: string) => {
  createdClients.push(directory)
  return {
    session: {
      create: async () => {
        createdSessions.push(directory)
        return {
          data: {
            id: `session-${createdSessions.length}`,
            title: `New session ${createdSessions.length}`,
          },
        }
      },
      shell: async () => {
        sentShell.push(directory)
        return { data: undefined }
      },
      prompt: async (input: Record<string, any>) => {
        sentPrompts.push(input)
        return { data: undefined }
      },
      promptAsync: async (input: Record<string, any>) => {
        sentPrompts.push(input)
        return { data: undefined }
      },
      command: async (input: Record<string, any>) => {
        sentCommands.push(input)
        return { data: undefined }
      },
      abort: async (input: { sessionID: string }) => {
        abortedSessionIDs.push(input.sessionID)
        return abortResult()
      },
    },
    worktree: {
      create: async () => ({ data: { directory: `${directory}/new` } }),
    },
  }
}

beforeAll(async () => {
  const rootClient = clientFor("/repo/main")

  mock.module("@solidjs/router", () => ({
    useNavigate: () => () => undefined,
    useParams: () => params,
  }))

  mock.module("@opencode-ai/sdk/v2/client", () => ({
    createOpencodeClient: (input: { directory: string }) => {
      createdClients.push(input.directory)
      return clientFor(input.directory)
    },
  }))

  mock.module("@opencode-ai/ui/toast", () => ({
    showToast: (value: unknown) => {
      toastCalls.push(value)
      return 0
    },
  }))

  mock.module("@opencode-ai/core/util/encode", () => ({
    base64Encode: (value: string) => value,
  }))

  mock.module("@/context/local", () => ({
    useLocal: () => ({
      model: {
        current: () => ({ id: modelSelection.modelID, provider: { id: modelSelection.providerID } }),
        request: () => ({
          model: { ...modelSelection },
          variant,
          ...(autoCandidatesSnapshot !== undefined ? { autoCandidates: autoCandidatesSnapshot } : {}),
        }),
        variant: { current: () => variant },
      },
      agent: {
        current: () => ({ name: "agent" }),
      },
      session: {
        promote(directory: string, sessionID: string) {
          promoted.push({ directory, sessionID })
        },
      },
    }),
  }))

  mock.module("@/context/permission", () => ({
    usePermission: () => ({
      initializeSession(sessionID: string, directory: string, choice: boolean | undefined) {
        if (choice === true) enabledAutoAccept.push({ sessionID, directory })
        if (choice === false) disabledAutoAccept.push({ sessionID, directory })
      },
    }),
  }))

  mock.module("@/context/prompt", () => ({
    usePrompt: () => ({
      current: () => promptValue,
      reset: () => undefined,
      set: () => undefined,
      context: {
        add: () => undefined,
        remove: () => undefined,
        items: () => [],
      },
    }),
  }))

  mock.module("@/context/layout", () => ({
    useLayout: () => ({
      handoff: {
        setTabs: () => undefined,
      },
    }),
  }))

  mock.module("@/context/sdk", () => ({
    useSDK: () => {
      const sdk = {
        directory: "/repo/main",
        client: rootClient,
        url: "http://localhost:4096",
        createClient(opts: any) {
          return clientFor(opts.directory)
        },
      }
      return sdk
    },
  }))

  mock.module("@/context/sync", () => ({
    useSync: () => ({
      data: { command: commandList, message: {} },
      session: {
        optimistic: {
          add: (value: {
            directory?: string
            sessionID?: string
            message: { agent: string; model: { providerID: string; modelID: string; variant?: string } }
          }) => {
            optimistic.push(value)
            optimisticSeeded.push(
              !!value.directory &&
                !!value.sessionID &&
                !!storedSessions[value.directory]?.find((item) => item.id === value.sessionID)?.title,
            )
          },
          remove: () => undefined,
        },
      },
      set: () => undefined,
    }),
  }))

  mock.module("@/context/global-sync", () => ({
    useGlobalSync: () => ({
      todo: {
        set: () => undefined,
      },
      child: (directory: string) => {
        syncedDirectories.push(directory)
        storedSessions[directory] ??= []
        return [
          { session: storedSessions[directory] },
          (...args: unknown[]) => {
            storeSetCalls.push(args)
            if (args[0] !== "session") return
            const next = args[1]
            if (typeof next === "function") {
              storedSessions[directory] = next(storedSessions[directory]) as Array<{ id: string; title?: string }>
              return
            }
            if (Array.isArray(next)) {
              storedSessions[directory] = next as Array<{ id: string; title?: string }>
            }
          },
        ]
      },
    }),
  }))

  mock.module("@/context/platform", () => ({
    usePlatform: () => ({
      fetch: fetch,
    }),
  }))

  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string) => key,
    }),
  }))

  const mod = await import("./submit")
  createPromptSubmit = mod.createPromptSubmit
  sendFollowupDraft = mod.sendFollowupDraft
})

beforeEach(() => {
  createdClients.length = 0
  createdSessions.length = 0
  enabledAutoAccept.length = 0
  disabledAutoAccept.length = 0
  optimistic.length = 0
  optimisticSeeded.length = 0
  promoted.length = 0
  params = {}
  sentShell.length = 0
  syncedDirectories.length = 0
  sentCommands.length = 0
  sentPrompts.length = 0
  abortedSessionIDs.length = 0
  storeSetCalls.length = 0
  toastCalls.length = 0
  abortResult = async () => ({ data: true })
  selected = "/repo/worktree-a"
  variant = undefined
  modelSelection = { providerID: "provider", modelID: "model" }
  autoCandidatesSnapshot = ["provider-a/model-a", "provider-b/model-b"]
  commandList = []
  promptValue = [{ type: "text", content: "ls", start: 0, end: 2 }]
  for (const key of Object.keys(storedSessions)) delete storedSessions[key]
})

describe("prompt submit worktree selection", () => {
  test("reads the latest worktree accessor value per submit", async () => {
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      mode: () => "shell",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    const first = submit.handleSubmit(event)
    expect(submit.creatingSession()).toBe(true)
    await submit.handleSubmit(event)
    await first
    expect(submit.creatingSession()).toBe(false)
    selected = "/repo/worktree-b"
    await submit.handleSubmit(event)

    expect(createdClients).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(createdSessions).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(sentShell).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(syncedDirectories).toEqual(["/repo/worktree-a", "/repo/worktree-a", "/repo/worktree-b", "/repo/worktree-b"])
    expect(promoted).toEqual([
      { directory: "/repo/worktree-a", sessionID: "session-1" },
      { directory: "/repo/worktree-b", sessionID: "session-2" },
    ])
    expect(syncedDirectories).toEqual(["/repo/worktree-a", "/repo/worktree-a", "/repo/worktree-b", "/repo/worktree-b"])
  })

  test.each([true, false, undefined])("applies the draft approval choice %s only to the new session", async (choice) => {
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => choice,
      mode: () => "shell",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    const created = { sessionID: "session-1", directory: "/repo/worktree-a" }
    expect(enabledAutoAccept).toEqual(choice === true ? [created] : [])
    expect(disabledAutoAccept).toEqual(choice === false ? [created] : [])
  })

  test("includes the selected variant on optimistic prompts", async () => {
    params = { id: "session-1" }
    variant = "high"

    const submit = createPromptSubmit({
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    expect(optimistic).toHaveLength(1)
    expect(optimistic[0]).toMatchObject({
      message: {
        agent: "agent",
        model: { providerID: "provider", modelID: "model", variant: "high" },
      },
    })
  })

  test("seeds new sessions before optimistic prompts are added", async () => {
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    expect(storedSessions["/repo/worktree-a"]).toEqual([{ id: "session-1", title: "New session 1" }])
    expect(optimisticSeeded).toEqual([true])
  })
})

describe("prompt submit Auto command candidates", () => {
  const makeSubmit = (overrides: Partial<Parameters<typeof createPromptSubmit>[0]> = {}) =>
    createPromptSubmit({
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      onSubmit: () => undefined,
      ...overrides,
    })

  const event = { preventDefault: () => undefined } as unknown as Event

  beforeEach(() => {
    params = { id: "session-1" }
    commandList = [{ name: "ICT" }]
    promptValue = [{ type: "text", content: "/ICT 领域规范评估", start: 0, end: 16 }]
  })

  test("sends Auto candidates and the selected variant with slash commands", async () => {
    modelSelection = {
      providerID: "auto",
      modelID: "auto",
      candidates: ["provider-a/model-a", "provider-b/model-b"],
    }
    variant = "none"

    await makeSubmit().handleSubmit(event)

    expect(sentCommands).toHaveLength(1)
    expect(sentCommands[0]).toMatchObject({
      sessionID: "session-1",
      command: "ICT",
      arguments: "领域规范评估",
      agent: "agent",
      model: "auto/auto",
      variant: "none",
      candidates: ["provider-a/model-a", "provider-b/model-b"],
    })
  })

  test("keeps Auto candidates when a slash command carries image attachments", async () => {
    modelSelection = { providerID: "auto", modelID: "auto", candidates: ["provider-a/model-a"] }
    variant = "high"
    const images = [
      {
        id: "img-1",
        type: "image" as const,
        filename: "shot.png",
        mime: "image/png",
        dataUrl: "data:image/png;base64,AAA",
      },
    ]

    await makeSubmit({ imageAttachments: () => images }).handleSubmit(event)

    expect(sentCommands[0]).toMatchObject({
      model: "auto/auto",
      variant: "high",
      candidates: ["provider-a/model-a"],
      parts: [
        expect.objectContaining({
          type: "file",
          mime: "image/png",
          filename: "shot.png",
          url: "data:image/png;base64,AAA",
        }),
      ],
    })
  })

  test("does not send model candidates for a manual model but preserves the Auto scope", async () => {
    modelSelection = { providerID: "provider", modelID: "manual" }
    autoCandidatesSnapshot = ["provider-a/model-a", "provider-b/model-b"]
    variant = "high"

    await makeSubmit().handleSubmit(event)

    expect(sentCommands[0]).toMatchObject({
      model: "provider/manual",
      variant: "high",
      autoCandidates: ["provider-a/model-a", "provider-b/model-b"],
    })
    expect("candidates" in sentCommands[0]!).toBe(false)
  })

  test("snapshots Auto candidates into queued drafts", async () => {
    modelSelection = { providerID: "auto", modelID: "auto", candidates: ["provider-a/model-a"] }
    autoCandidatesSnapshot = ["provider-a/model-a"]
    variant = "low"
    const queued: any[] = []

    await makeSubmit({
      shouldQueue: () => true,
      onQueue: (draft) => queued.push(draft),
    }).handleSubmit(event)

    expect(queued).toHaveLength(1)
    expect(queued[0].model).toEqual({ providerID: "auto", modelID: "auto", candidates: ["provider-a/model-a"] })
    expect(queued[0].autoCandidates).toEqual(["provider-a/model-a"])
    expect(queued[0].variant).toBe("low")
  })

  test("queued draft sends keep Auto candidates on the followed-up command", async () => {
    promptValue = [{ type: "text", content: "/ICT 领域规范评估", start: 0, end: 16 }]
    modelSelection = { providerID: "auto", modelID: "auto", candidates: ["provider-a/model-a", "provider-b/model-b"] }
    autoCandidatesSnapshot = ["provider-a/model-a", "provider-b/model-b"]
    variant = "none"
    const draft: any = {
      sessionID: "session-1",
      sessionDirectory: "/repo/main",
      prompt: promptValue,
      context: [],
      agent: "agent",
      model: { providerID: "auto", modelID: "auto", candidates: ["provider-a/model-a", "provider-b/model-b"] },
      variant: "none",
      autoCandidates: ["provider-a/model-a", "provider-b/model-b"],
    }
    const client = {
      session: {
        command: async (input: Record<string, any>) => {
          sentCommands.push(input)
          return { data: undefined }
        },
        promptAsync: async (input: Record<string, any>) => {
          sentPrompts.push(input)
          return { data: undefined }
        },
      },
    }
    const globalSync = {
      child: () => [{ session: [] }, () => undefined],
    }
    const sync = {
      data: { command: [{ name: "ICT" }] },
      session: { optimistic: { add: () => undefined, remove: () => undefined } },
    }

    const ok = await sendFollowupDraft({
      client: client as any,
      globalSync: globalSync as any,
      sync: sync as any,
      draft,
    } as any)

    expect(ok).toBe(true)
    expect(sentCommands[0]).toMatchObject({
      sessionID: "session-1",
      command: "ICT",
      arguments: "领域规范评估",
      model: "auto/auto",
      variant: "none",
      candidates: ["provider-a/model-a", "provider-b/model-b"],
      autoCandidates: ["provider-a/model-a", "provider-b/model-b"],
    })
  })

  test("keeps Auto candidates on ordinary prompts", async () => {
    promptValue = [{ type: "text", content: "hello", start: 0, end: 5 }]
    modelSelection = {
      providerID: "auto",
      modelID: "auto",
      candidates: ["provider-a/model-a", "provider-b/model-b"],
    }
    variant = "max"

    await makeSubmit().handleSubmit(event)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(sentPrompts[0]).toMatchObject({
      model: { providerID: "auto", modelID: "auto", candidates: ["provider-a/model-a", "provider-b/model-b"] },
      variant: "max",
      autoCandidates: ["provider-a/model-a", "provider-b/model-b"],
    })
    expect(optimistic[0]).toMatchObject({
      message: {
        model: {
          providerID: "auto",
          modelID: "auto",
          candidates: ["provider-a/model-a", "provider-b/model-b"],
          variant: "max",
        },
      },
    })
  })
})

describe("prompt submit abort", () => {
  const makeSubmit = () =>
    createPromptSubmit({
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      mode: () => "normal",
      working: () => true,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      onSubmit: () => undefined,
    })

  beforeEach(() => {
    params = { id: "session-1" }
  })

  test("does not mark the session idle when abort fails", async () => {
    abortResult = async () => ({ data: false })

    await makeSubmit().abort()

    expect(abortedSessionIDs).toEqual(["session-1"])
    expect(storeSetCalls.some((args) => args[0] === "session_status")).toBe(false)
    expect(toastCalls).toHaveLength(1)
  })

  test("marks the session idle only after abort is confirmed", async () => {
    await makeSubmit().abort()

    expect(storeSetCalls).toContainEqual(["session_status", "session-1", { type: "idle" }])
    expect(toastCalls).toHaveLength(0)
  })

  test("reuses the in-flight abort request for repeated clicks", async () => {
    let release: (value: unknown) => void = () => {}
    const gate = new Promise((resolve) => {
      release = resolve
    })
    abortResult = () => gate.then(() => ({ data: true }))
    const submit = makeSubmit()

    const first = submit.abort()
    const second = submit.abort()

    expect(abortedSessionIDs).toEqual(["session-1"])
    release(undefined)
    await Promise.all([first, second])
    expect(abortedSessionIDs).toEqual(["session-1"])
  })
})
