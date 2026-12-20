import { expect, spyOn, test } from "bun:test"
import { plugin } from "bun"
import solid from "vite-plugin-solid"
import { createComponent } from "solid-js"
import { render } from "solid-js/web"
import type { MakeGroupsContextValue } from "./make-groups"

const transform = solid({ hot: false }).transform
if (typeof transform !== "function") throw new Error("Solid transform is unavailable")
plugin({
  name: "global-make-groups-dom",
  setup(build) {
    build.onLoad({ filter: /\.(svg|png)$/ }, (args) => ({
      contents: `export default ${JSON.stringify(args.path)}`,
      loader: "js",
    }))
    build.onLoad({ filter: /\.tsx$/ }, async (args) => {
      const result: unknown = await Reflect.apply(transform, undefined, [await Bun.file(args.path).text(), args.path])
      if (!result || typeof result !== "object" || !("code" in result) || typeof result.code !== "string")
        throw new Error("Solid compilation failed")
      return { contents: result.code, loader: "ts" }
    })
  },
})

const { GlobalMakeGroupsProvider, useMakeGroupsContext } = await import("./make-groups")
const sidebarContext = await import("@/context/global-sidebar")
const sdkContext = await import("@/context/global-sdk")
const projectDir = await import("@/hooks/use-project-dir")
const router = await import("@solidjs/router")

const group = (id: string, name: string) => ({
  id,
  projectId: "p1",
  scope: "make" as const,
  name,
  position: 0,
  sessionCount: 0,
  draftCount: 0,
  timeCreated: 1,
  timeUpdated: 1,
})

test("global Make groups provider wires header operations to the global sidebar API", async () => {
  let groups = [group("g1", "Group One"), group("g2", "Group Two")]
  const calls: Array<{ name: string; args: unknown }> = []
  const sdk = {
    client: {
      global: {
        sidebar: {
          projects: {
            groups: async (args: unknown) => {
              calls.push({ name: "groups", args })
              return { data: { items: groups, nextCursor: undefined, total: groups.length } }
            },
          },
          groups: {
            create: async (args: { name: string; projectId?: string; scope?: string }) => {
              calls.push({ name: "create", args })
              const created = group("g3", args.name)
              groups = [...groups, created]
              return { data: created }
            },
            rename: async (args: unknown) => {
              calls.push({ name: "rename", args })
              return { data: group("g1", "Renamed") }
            },
            dissolve: async (args: { id: string; projectId?: string; scope?: string }) => {
              calls.push({ name: "dissolve", args })
              groups = groups.filter((item) => item.id !== args.id)
              return { data: { groupId: args.id, sessionIds: [], draftIds: [] } }
            },
            reorder: async (args: unknown) => {
              calls.push({ name: "reorder", args })
              return { data: { ids: [] } }
            },
            reorderSessions: async (args: unknown) => {
              calls.push({ name: "reorderSessions", args })
              return { data: { sessionIds: [] } }
            },
          },
          sessions: {
            group: async (args: unknown) => {
              calls.push({ name: "sessionGroup", args })
              return { data: { sessionId: "s1", groupId: "g1" } }
            },
          },
        },
      },
    },
    event: { listen: () => () => {} },
  }
  const sidebar = {
    projectByPath: () => ({ id: "p1", kind: "linked", path: "/tmp/a" }),
    createGroup: async (projectId: string, scope: string, name: string) =>
      (await sdk.client.global.sidebar.groups.create({ projectId, scope, name })).data,
    renameGroup: async (projectId: string, groupId: string, scope: string, name: string) =>
      (await sdk.client.global.sidebar.groups.rename({ id: groupId, projectId, scope, name })).data,
    dissolveGroup: async (projectId: string, groupId: string, scope: string) =>
      (await sdk.client.global.sidebar.groups.dissolve({ id: groupId, projectId, scope })).data,
    reorderGroups: async (projectId: string, scope: string, ids: string[]) =>
      (await sdk.client.global.sidebar.groups.reorder({ projectId, scope, ids })).data,
    moveSessionToGroup: async (projectId: string, scope: string, sessionId: string, groupId: string | null) =>
      (await sdk.client.global.sidebar.sessions.group({ projectId, scope, sessionId, groupId })).data,
    reorderGroupSessions: async (projectId: string, scope: string, groupId: string, sessionIds: string[]) =>
      (await sdk.client.global.sidebar.groups.reorderSessions({ id: groupId, projectId, scope, sessionIds })).data,
    locateSession: async () => ({
      project: { id: "p1", kind: "linked", path: "/tmp/a" },
      session: { id: "s1", projectId: "p1", groupId: "g1", scope: "make", section: "group", title: "s1" },
      section: "group",
    }),
  }
  const sidebarSpy = spyOn(sidebarContext, "useGlobalSidebar").mockReturnValue(sidebar as never)
  const sdkSpy = spyOn(sdkContext, "useGlobalSDK").mockReturnValue(sdk as never)
  const dirSpy = spyOn(projectDir, "useProjectDir").mockReturnValue(() => "/tmp/a")
  const paramsSpy = spyOn(router, "useParams").mockReturnValue({ id: "s1" } as never)

  let ctx: MakeGroupsContextValue | undefined
  function Probe() {
    ctx = useMakeGroupsContext()
    return document.createElement("div")
  }
  const container = document.createElement("div")
  document.body.append(container)
  const dispose = render(
    () =>
      createComponent(GlobalMakeGroupsProvider, {
        get children() {
          return createComponent(Probe, {})
        },
      }),
    container,
  )
  try {
    await Bun.sleep(0)
    expect(ctx).toBeDefined()
    expect(ctx!.groups.map((item) => item.name)).toEqual(["Group One", "Group Two"])
    expect(ctx!.mapping["s1"]?.groupId).toBe("g1")

    await ctx!.addGroup("Group Three")
    expect(calls.find((call) => call.name === "create")?.args).toMatchObject({
      projectId: "p1",
      scope: "make",
      name: "Group Three",
    })
    await ctx!.renameGroup("g1", "Renamed")
    expect(calls.find((call) => call.name === "rename")?.args).toMatchObject({ id: "g1", name: "Renamed" })
    await ctx!.moveGroup("g1", "g2", "after")
    expect(calls.find((call) => call.name === "reorder")?.args).toMatchObject({
      projectId: "p1",
      scope: "make",
      ids: ["g2", "g1", "g3"],
    })
    await ctx!.moveSessionToGroup("s1", "g2")
    expect(calls.find((call) => call.name === "sessionGroup")?.args).toMatchObject({
      sessionId: "s1",
      scope: "make",
      projectId: "p1",
      groupId: "g2",
    })
    expect(ctx!.mapping["s1"]?.groupId).toBe("g2")
    await ctx!.removeSessionFromGroup("s1")
    expect(ctx!.mapping["s1"]).toBeUndefined()
    await ctx!.reorderGroupSessions("g1", ["s2", "s1"])
    expect(calls.find((call) => call.name === "reorderSessions")?.args).toMatchObject({
      id: "g1",
      sessionIds: ["s2", "s1"],
    })
    await ctx!.removeGroup("g1")
    expect(calls.find((call) => call.name === "dissolve")?.args).toMatchObject({ id: "g1" })
  } finally {
    dispose()
    container.remove()
    sidebarSpy.mockRestore()
    sdkSpy.mockRestore()
    dirSpy.mockRestore()
    paramsSpy.mockRestore()
  }
})
