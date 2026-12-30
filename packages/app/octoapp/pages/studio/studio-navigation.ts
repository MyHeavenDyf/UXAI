import { clearPendingGroup, setPendingGroup } from "@/context/pending-group"

// 与 lastSessionPerTab 一样，只在本次应用运行期间按目录记忆首页。
const boardHomes = new Set<string>()

export function studioHomeTab(directory: string, search: string): "conversation" | "board" {
  const query = new URLSearchParams(search)
  if (query.get("entry") === "board") return "board"
  if (query.has("hint")) return "conversation"
  return boardHomes.has(directory) ? "board" : "conversation"
}

export function rememberStudioHome(
  directory: string,
  tab: "conversation" | "board",
  setStudio: (directory: string, id: string) => void,
) {
  if (!directory) return
  if (tab === "board") boardHomes.add(directory)
  if (tab === "conversation") boardHomes.delete(directory)
  setStudio(directory, "")
}

export function studioNewBoard(search: string) {
  // entry=board alone is also used when exiting back to the board list.
  return new URLSearchParams(search).get("new") === "board"
}

export function exitStudioBoard(input: {
  base: string
  directory: string
  search: string
  sessionID?: string
  setStudio: (directory: string, id: string) => void
}) {
  clearPendingGroup("studio")
  // 返回全部画布时不会经过首页的 hint 复位，退出时统一清除会话记忆。
  rememberStudioHome(input.directory, "board", input.setStudio)
  if (!input.sessionID && studioCollection(input.search) === "board") return
  if (new URLSearchParams(input.search).get("from") === "assets")
    return studioCollectionReturn(input.base, input.search)
  if (input.sessionID || studioNewBoard(input.search)) return `${input.base}?hint=${Date.now()}&entry=board`
}

export function startStudioBoard(input: {
  base: string
  directory: string
  current: { pathname: string; search: string }
  groupID?: string
  navigate: (url: string) => void
}) {
  clearPendingGroup("studio")
  if (input.groupID) setPendingGroup("studio", input.groupID, input.directory)
  const query = new URLSearchParams({ hint: crypto.randomUUID(), entry: "board", new: "board" })
  if (studioCollection(input.current.search) === "board") {
    query.set("from", "assets")
    query.set("returnTo", input.current.pathname + input.current.search)
  }
  if (new URLSearchParams(input.current.search).get("from") === "assets") {
    query.set("from", "assets")
    query.set("returnTo", studioCollectionReturn(input.base, input.current.search))
  }
  input.navigate(`${input.base}?${query}`)
}

export function studioCollection(search: string) {
  const query = new URLSearchParams(search)
  if (query.get("list") === "board" || (query.has("history") && query.get("tab") === "board")) return "board"
  if (query.get("list") === "conversation") return "conversation"
}

export function studioCollectionReturn(base: string, search: string) {
  const target = new URLSearchParams(search).get("returnTo")
  return target && (target === base || target.startsWith(`${base}?`) || target.startsWith(`${base}/`))
    ? target
    : `${base}?hint=home`
}

export function studioCollectionURL(
  base: string,
  mode: "conversation" | "board",
  current: { pathname: string; search: string },
) {
  const target = studioCollection(current.search)
    ? studioCollectionReturn(base, current.search)
    : `${current.pathname}${current.search}`
  return `${base}?list=${mode}&returnTo=${encodeURIComponent(target)}`
}
