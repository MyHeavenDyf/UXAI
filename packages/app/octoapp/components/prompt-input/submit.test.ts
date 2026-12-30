import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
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
      abort: async () => ({ data: undefined }),
    },
    worktree: {
      create: async () => ({ data: { directory: `${directory}/new` } }),
    },
  }
}

beforeAll(async () => {
  const rootClient = clientFor("/repo/main")

  // M12.1-5-3: replacing whole modules with `mock.module` leaked incomplete
  // context modules into later test files (Bun's mock.restore() does not undo
  // module mocks). Spy on the real hooks instead; every spy is restored by
  // mock.restore() in afterAll.
  const router = await import("@solidjs/router")
  spyOn(router, "useNavigate").mockReturnValue(() => undefined as never)
  spyOn(router, "useParams").mockImplementation(() => params as never)

  const toast = await import("@opencode-ai/ui/toast")
  spyOn(toast, "showToast").mockReturnValue(0 as never)

  const localContext = await import("@/context/local")
  spyOn(localContext, "useLocal").mockReturnValue({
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
  } as never)

  const permissionContext = await import("@/context/permission")
  spyOn(permissionContext, "usePermission").mockReturnValue({
    initializeSession(sessionID: string, directory: string, choice: boolean | undefined) {
      if (choice === true) enabledAutoAccept.push({ sessionID, directory })
      if (choice === false) disabledAutoAccept.push({ sessionID, directory })
    },
  } as never)

  const promptContext = await import("@/context/prompt")
  spyOn(promptContext, "usePrompt").mockReturnValue({
    current: () => promptValue,
    reset: () => undefined,
    set: () => undefined,
    context: {
      add: () => undefined,
      remove: () => undefined,
      items: () => [],
    },
  } as never)

  const layoutContext = await import("@/context/layout")
  spyOn(layoutContext, "useLayout").mockReturnValue({
    handoff: {
      setTabs: () => undefined,
    },
  } as never)

  const sdkContext = await import("@/context/sdk")
  spyOn(sdkContext, "useSDK").mockReturnValue({
    directory: "/repo/main",
    client: rootClient,
    url: "http://localhost:4096",
    createClient(opts: { directory: string }) {
      return clientFor(opts.directory)
    },
  } as never)

  const syncContext = await import("@/context/sync")
  spyOn(syncContext, "useSync").mockReturnValue({
    get data() {
      return { command: commandList }
    },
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
  } as never)

  const globalSyncContext = await import("@/context/global-sync")
  spyOn(globalSyncContext, "useGlobalSync").mockReturnValue({
    todo: { set: () => undefined },
    child: (directory: string) => {
      syncedDirectories.push(directory)
      storedSessions[directory] ??= []
      return [
        { session: storedSessions[directory] },
        (...args: unknown[]) => {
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
  } as never)

  const platformContext = await import("@/context/platform")
  spyOn(platformContext, "usePlatform").mockReturnValue({
    fetch: fetch,
  } as never)

  // M12.1-5-3: `mock.module("@/context/language")` leaked a translation stub
  // into later test files. Spy on the real hook instead; mock.restore() resets
  // spies cleanly.
  const languageContext = await import("@/context/language")
  spyOn(languageContext, "useLanguage").mockReturnValue({ t: (key: string) => key } as never)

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

// M12-4-1: a router module mock must not leak into other test files.
afterAll(() => mock.restore())
