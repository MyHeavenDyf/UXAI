/** Content-version digest for a sign-off; no timestamps or synthetic IDs. */
const toBytes = (content: string, encoding?: "base64") => {
  if (encoding !== "base64") return new TextEncoder().encode(content)
  const binary = atob(content)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export async function contentVersion(content: string, encoding?: "base64") {
  const digest = await crypto.subtle.digest("SHA-256", toBytes(content, encoding))
  return [...new Uint8Array(digest)]
    .slice(0, 8)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}
