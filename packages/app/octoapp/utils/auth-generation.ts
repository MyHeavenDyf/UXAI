const KEY = "octoAuthGeneration"

export function getAuthGeneration() {
  if (typeof localStorage === "undefined") return 0
  const value = Number(localStorage.getItem(KEY) ?? "0")
  return Number.isFinite(value) && value > 0 ? value : 0
}

export function bumpAuthGeneration() {
  const next = getAuthGeneration() + 1
  if (typeof localStorage !== "undefined") localStorage.setItem(KEY, String(next))
  return next
}
