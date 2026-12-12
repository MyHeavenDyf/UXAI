import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { Prompt } from "@/context/prompt"

let createPromptSubmit: typeof import("./submit").createPromptSubmit
let sendFollowupDraft: typeof import("./submit").sendFollowupDraft

const createdClients: string[] = []
const createdSessions: string[] = []
const enabledAutoAccept: Array<{ sessionID: string; directory: string }> = []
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
const directCommands: { name: string }[] = []
const directCalls: string[] = []
const restoredDrafts: Prompt[] = []
let failUpload = false
let directUploadWait: Promise<void> | undefined
let directSignal: AbortSignal | undefined
const getDirectSignal = () => directSignal

let params: { id?: string } = {}
let selected = "/repo/worktree-a"
let variant: string | undefined

const promptValue: Prompt = [{ type: "text", content: "ls", start: 0, end: 2 }]

const clientFor = (directory: string) => {
  createdClients.push(directory)
  return {
    attachment: {
      upload: async (
        value: { body: Blob; sessionID: string; directory: string },
        options?: { signal?: AbortSignal },
      ) => {
        directCalls.push("upload")
        directSignal = options?.signal
        await directUploadWait
        if (failUpload) throw new Error("direct upload failed")
        expect(value.directory).toBe("/repo/main")
        expect(value.sessionID).toBe("session-1")
        expect(new Uint8Array(await value.body.arrayBuffer())).toEqual(new Uint8Array([0, 255, 7]))
        return {
          data: {
            assetID: `ast_${"d".repeat(64)}`,
            url: `asset://ast_${"d".repeat(64)}`,
            mime: "application/octet-stream",
          },
        }
      },
    },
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
      prompt: async () => ({ data: undefined }),
      promptAsync: async () => ({ data: undefined }),
      command: async (value: { parts: { url: string }[] }) => {
        directCalls.push("command")
        expect(value.parts[0]?.url).toBe(`asset://ast_${"d".repeat(64)}`)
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
    showToast: () => 0,
  }))

  mock.module("@/context/local", () => ({
    useLocal: () => ({
      model: {
        current: () => ({ id: "model", provider: { id: "provider" } }),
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
      enableAutoAccept(sessionID: string, directory: string) {
        enabledAutoAccept.push({ sessionID, directory })
      },
    }),
  }))

  mock.module("@/context/prompt", () => ({
    usePrompt: () => ({
      current: () => promptValue,
      reset: () => undefined,
      set: (value: Prompt) => {
        restoredDrafts.push(value)
      },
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
      data: { command: directCommands, message: {} },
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

test("ordinary draft uploads binary before sending asset references", async () => {
  const id = `ast_${"c".repeat(64)}`
  const calls: string[] = []
  const input = {
    client: {
      attachment: {
        upload: async (value: { body: Blob; sessionID: string; directory: string }) => {
          calls.push("upload")
          expect(value.sessionID).toBe("ses_binary")
          expect(value.directory).toBe("/repo")
          expect(new Uint8Array(await value.body.arrayBuffer())).toEqual(new Uint8Array([0, 255, 7]))
          return { data: { assetID: id, url: `asset://${id}`, mime: "application/octet-stream" } }
        },
      },
      session: {
        promptAsync: async (value: { parts: Array<{ type: string; url?: string; assetID?: string }> }) => {
          calls.push("prompt")
          expect(value.parts.find((part) => part.type === "file")).toMatchObject({ url: `asset://${id}`, assetID: id })
        },
      },
    },
    globalSync: { child: () => [{}, () => {}] },
    sync: { data: { command: [] }, session: { optimistic: { add: () => {}, remove: () => {} } } },
    draft: {
      sessionID: "ses_binary",
      sessionDirectory: "/repo",
      agent: "test",
      model: { modelID: "test", providerID: "test" },
      context: [],
      prompt: [
        {
          type: "image",
          id: "binary",
          filename: "binary.bin",
          mime: "application/octet-stream",
          dataUrl: "data:application/octet-stream;base64,AP8H",
        },
      ],
    },
  } as unknown as Parameters<typeof sendFollowupDraft>[0]
  expect(await sendFollowupDraft(input)).toBe(true)
  expect(calls).toEqual(["upload", "prompt"])
  const original = JSON.stringify(input.draft)
  const failed = {
    ...input,
    client: {
      ...input.client,
      attachment: {
        upload: async () => {
          throw new Error("upload unavailable")
        },
      },
    },
  } as unknown as Parameters<typeof sendFollowupDraft>[0]
  await expect(sendFollowupDraft(failed)).rejects.toThrow("upload unavailable")
  expect(calls).toEqual(["upload", "prompt"])
  expect(JSON.stringify(input.draft)).toBe(original)
  const sequence: string[] = []
  let active = 0
  let peak = 0
  const multiple = {
    ...input,
    draft: { ...input.draft, prompt: [...input.draft.prompt, ...input.draft.prompt] },
    client: {
      ...input.client,
      attachment: {
        upload: async () => {
          active++
          peak = Math.max(peak, active)
          await Bun.sleep(1)
          const marker = sequence.length.toString()
          sequence.push(marker)
          active--
          return { data: { assetID: id, url: `asset://${id}`, mime: "application/octet-stream" } }
        },
      },
      session: {
        promptAsync: async (value: { parts: { type: string }[] }) => {
          expect(value.parts.filter((part) => part.type === "file")).toHaveLength(2)
        },
      },
    },
  } as unknown as Parameters<typeof sendFollowupDraft>[0]
  expect(await sendFollowupDraft(multiple)).toBe(true)
  expect(peak).toBe(1)
  expect(sequence).toHaveLength(2)
  const command = {
    ...input,
    sync: { ...input.sync, data: { command: [{ name: "test" }] } },
    client: {
      ...input.client,
      session: {
        command: async (value: { parts: Array<{ url: string }> }) => {
          calls.push("command")
          expect(value.parts[0]?.url).toBe(`asset://${id}`)
        },
      },
    },
    draft: {
      ...input.draft,
      prompt: [{ type: "text", content: "/test args", start: 0, end: 10 }, ...input.draft.prompt],
    },
  } as unknown as Parameters<typeof sendFollowupDraft>[0]
  expect(await sendFollowupDraft(command)).toBe(true)
  expect(calls).toEqual(["upload", "prompt", "upload", "command"])
  params = { id: "ses_binary" }
  const stop = createPromptSubmit({} as Parameters<typeof createPromptSubmit>[0])
  const entered = Promise.withResolvers<AbortSignal>()
  const finish = Promise.withResolvers<{ data: { assetID: string; url: string; mime: string } }>()
  const delayed = {
    ...input,
    client: {
      ...input.client,
      attachment: {
        upload: async (_value: unknown, options: { signal: AbortSignal }) => {
          entered.resolve(options.signal)
          return finish.promise
        },
      },
    },
  } as unknown as Parameters<typeof sendFollowupDraft>[0]
  const running = sendFollowupDraft(delayed)
  // Observe rejection immediately so a real transport may reject as soon as abort is signalled.
  const outcome = running.then(
    () => "sent",
    (error: unknown) => error,
  )
  const signal = await entered.promise
  await stop.abort()
  expect(signal.aborted).toBe(true)
  // A transport ignoring abort must still not trigger a prompt after returning late.
  finish.resolve({ data: { assetID: id, url: `asset://${id}`, mime: "application/octet-stream" } })
  expect(await outcome).toBeInstanceOf(Error)
  expect(calls).toEqual(["upload", "prompt", "upload", "command"])
  expect(JSON.stringify(input.draft)).toBe(original)
})

beforeEach(() => {
  directCommands.length = 0
  directCalls.length = 0
  restoredDrafts.length = 0
  failUpload = false
  directUploadWait = undefined
  directSignal = undefined
  promptValue.splice(0, promptValue.length, { type: "text", content: "ls", start: 0, end: 2 })
  createdClients.length = 0
  createdSessions.length = 0
  enabledAutoAccept.length = 0
  optimistic.length = 0
  optimisticSeeded.length = 0
  promoted.length = 0
  params = {}
  sentShell.length = 0
  syncedDirectories.length = 0
  selected = "/repo/worktree-a"
  variant = undefined
  for (const key of Object.keys(storedSessions)) delete storedSessions[key]
})

describe("prompt submit worktree selection", () => {
  test("direct command uploads first and restores its draft when upload fails", async () => {
    for (const mode of ["success", "failure", "cancel"]) {
      const failed = mode !== "success"
      const release = Promise.withResolvers<void>()
      directUploadWait = mode === "cancel" ? release.promise : undefined
      directSignal = undefined
      params = { id: "session-1" }
      failUpload = mode === "failure"
      directCommands.splice(0, directCommands.length, { name: "test" })
      directCalls.length = 0
      restoredDrafts.length = 0
      promptValue.splice(0, promptValue.length, { type: "text", content: "/test", start: 0, end: 5 })
      const image = {
        type: "image" as const,
        id: "binary",
        filename: "file.bin",
        mime: "application/octet-stream",
        dataUrl: "data:application/octet-stream;base64,AP8H",
      }
      promptValue.push(image)
      const submit = createPromptSubmit({
        info: () => ({ id: "session-1" }),
        imageAttachments: () => [image],
        commentCount: () => 0,
        autoAccept: () => false,
        mode: () => "normal",
        working: () => false,
        editor: () => undefined,
        queueScroll: () => undefined,
        promptLength: () => 5,
        addToHistory: () => undefined,
        resetHistoryNavigation: () => undefined,
        setMode: () => undefined,
        setPopover: () => undefined,
        onSubmit: () => undefined,
      })
      await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
      if (mode === "cancel") {
        for (let attempt = 0; attempt < 100 && !directSignal; attempt++) await Bun.sleep(5)
        expect(directSignal).toBeDefined()
        await submit.abort()
        expect(getDirectSignal()?.aborted).toBe(true)
        release.resolve()
      }
      for (
        let attempt = 0;
        attempt < 100 && (failed ? restoredDrafts.length === 0 : !directCalls.includes("command"));
        attempt++
      )
        await Bun.sleep(5)
      expect(directCalls).toEqual(failed ? ["upload"] : ["upload", "command"])
      if (failed) expect(restoredDrafts.at(-1)).toEqual(promptValue)
    }
  })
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

    await submit.handleSubmit(event)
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

  test("applies auto-accept to newly created sessions", async () => {
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => true,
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

    expect(enabledAutoAccept).toEqual([{ sessionID: "session-1", directory: "/repo/worktree-a" }])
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
