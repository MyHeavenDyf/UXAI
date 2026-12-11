import { Hono } from "hono"
import { attachmentResponse, attachmentUploadResponse } from "./attachment-response"

export function AttachmentRoutes() {
  return new Hono()
    .post("/upload", async (c) =>
      attachmentUploadResponse(
        new Uint8Array(await c.req.arrayBuffer()),
        c.req.query("sessionID") ?? "",
        c.req.query("mime") ?? "application/octet-stream",
      ),
    )
    .on(["GET", "HEAD"], "/:assetID/content", (c) =>
      attachmentResponse(c.req.raw, c.req.param("assetID"), c.req.query("sessionID") ?? ""),
    )
}
