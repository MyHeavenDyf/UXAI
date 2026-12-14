import { HttpServerResponse } from "effect/unstable/http"
import type { MiddlewareHandler } from "hono"
import { runtimeEnabled } from "@/runtime/service"
import {
  isRuntimeSession,
  RUNTIME_SUPPORTED_OPERATIONS,
  RUNTIME_HEADER,
} from "@/runtime/session-view"

/**
 * Session operations the DSH backend cannot provide (P0-03).
 *
 * Instead of silently hitting the in-tree database (which returns confusing
 * 500s), a DSH session answers 501 with the operation name and the list of
 * operations the runtime does support.
 */
export function unsupportedRuntimeOperationFor(method: string, path: string): string | undefined {
  const match = /\/session\/([^/]+)(\/.*)?$/.exec(path)
  if (!match) return undefined
  const rest = (match[2] ?? "").replace(/\/$/, "")

  if (method === "DELETE" && rest === "") return "session.delete"
  if (method === "DELETE" && rest.startsWith("/message/")) return "session.deleteMessage"
  if (rest.startsWith("/message/") && rest.includes("/part/")) return "session.updateMessagePart"
  if (rest === "/reorder") return "session.reorder"
  if (rest === "/share") return method === "DELETE" ? "session.unshare" : "session.share"
  if (rest === "/unshare") return "session.unshare"
  if (rest === "/export") return "session.export"
  if (rest === "/portable-share") return "session.portableShare"
  if (rest === "/share-preview") return "session.sharePreview"
  if (rest === "/revert") return "session.revert"
  if (rest === "/unrevert") return "session.unrevert"
  if (rest === "/init") return "session.init"
  if (rest === "/summarize") return "session.summarize"
  if (rest === "/shell") return "session.shell"
  if (method === "GET" && rest === "/todo") return "session.todo"
  if (method === "GET" && rest === "/children") return "session.children"
  if (method === "GET" && rest === "/diff") return "session.diff"
  return undefined
}

const payload = (operation: string) => ({
  error: {
    name: "UnsupportedRuntimeOperation",
    code: "runtime/unsupported",
    operation,
    supported: RUNTIME_SUPPORTED_OPERATIONS,
  },
})

/** Hono middleware: intercept unsupported operations on DSH sessions. */
export const runtimeSessionPolicy: MiddlewareHandler = async (c, next) => {
  if (!runtimeEnabled()) return next()
  const sessionID = c.req.param("sessionID")
  if (!sessionID || !isRuntimeSession(sessionID)) return next()
  const operation = unsupportedRuntimeOperationFor(c.req.method, c.req.path)
  if (operation === undefined) return next()
  c.header(RUNTIME_HEADER, "dsh")
  return c.json(payload(operation), 501)
}

/** Effect HttpApi equivalent of the Hono middleware. */
export function runtimeUnsupportedResponse(operation: string) {
  return HttpServerResponse.jsonUnsafe(payload(operation), { status: 501, headers: { [RUNTIME_HEADER]: "dsh" } })
}
