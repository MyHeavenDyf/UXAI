const KEY = "octoAuthGeneration"
const TOKEN_KEY = "uiplusToken"
const USER_KEY = "userInfo"

function storedLogin() {
  if (typeof localStorage === "undefined") return false
  return Boolean(localStorage.getItem(TOKEN_KEY)?.trim() || localStorage.getItem(USER_KEY)?.trim())
}

export function ensureAuthGeneration() {
  if (typeof localStorage === "undefined") return 0
  const stored = Number(localStorage.getItem(KEY) ?? "0")
  if (Number.isFinite(stored) && stored > 0) return stored
  // Upgrade path: already logged-in clients without a generation keep one stable identity.
  if (!storedLogin()) return 0
  localStorage.setItem(KEY, "1")
  return 1
}

export function getAuthGeneration() {
  return ensureAuthGeneration()
}

export function bumpAuthGeneration() {
  const next = ensureAuthGeneration() + 1
  if (typeof localStorage !== "undefined") localStorage.setItem(KEY, String(next))
  return next
}
