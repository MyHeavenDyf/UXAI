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
