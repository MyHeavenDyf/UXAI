import { Hono } from "hono"
import { attachmentResponse, attachmentUploadResponse, attachmentHistoryResponse } from "./attachment-response"

export function AttachmentRoutes() {
  return new Hono()
    .on(["GET", "HEAD"], "/:assetID/history/:historyID/content", (c) =>
      attachmentHistoryResponse(c.req.raw, c.req.param("assetID"), c.req.param("historyID")),
    )
    .post("/upload", async (c) =>
      attachmentUploadResponse(
        c.req.raw,
        c.req.query("sessionID") ?? "",
        c.req.query("mime") ?? "application/octet-stream",
      ),
    )
    .on(["GET", "HEAD"], "/:assetID/content", (c) =>
      attachmentResponse(c.req.raw, c.req.param("assetID"), c.req.query("sessionID") ?? ""),
    )
}
