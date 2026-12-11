import { Hono } from "hono"
import { attachmentResponse } from "./attachment-response"

export function AttachmentRoutes() {
  return new Hono().on(["GET", "HEAD"], "/:assetID/content", (c) =>
    attachmentResponse(c.req.raw, c.req.param("assetID"), c.req.query("sessionID") ?? ""),
  )
}
