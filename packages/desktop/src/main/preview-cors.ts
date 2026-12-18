/**
 * R-154: which origins may read the desktop preview server (`127.0.0.1:51856`).
 *
 * The server used to answer every request with `Access-Control-Allow-Origin: *`,
 * while also serving `/history/**` — the files the operator uploaded or
 * previewed. Any site the operator visited could therefore read those files
 * cross-origin from loopback. Only the app's own origins and loopback origins
 * may read it; the header is echoed (never `*`) and `Vary: Origin` is set.
 */
export function previewAllowedOrigin(origin: string | undefined) {
  if (!origin) return undefined
  if (origin === "app://-" || origin.startsWith("app://")) return origin
  if (origin === "file://" || origin.startsWith("file://")) return origin
  if (origin.startsWith("http://localhost:") || origin.startsWith("http://127.0.0.1:")) return origin
  return undefined
}
