import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/unstable/httpapi"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"

const options = {
  params: Schema.Struct({ assetID: Schema.String }),
  query: Schema.Struct({ sessionID: Schema.String }),
  success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
}
const historyOptions = {
  params: Schema.Struct({ assetID: Schema.String, historyID: Schema.String }),
  success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
}
export const AttachmentApi = HttpApi.make("attachment-api").add(
  HttpApiGroup.make("attachment")
    .add(
      HttpApiEndpoint.get("historyContent", "/attachment/:assetID/history/:historyID/content", historyOptions),
      HttpApiEndpoint.head("historyHead", "/attachment/:assetID/history/:historyID/content", historyOptions),
      HttpApiEndpoint.get("content", "/attachment/:assetID/content", options),
      HttpApiEndpoint.head("head", "/attachment/:assetID/content", options),
      HttpApiEndpoint.post("upload", "/attachment/upload", {
        query: Schema.Struct({ sessionID: Schema.String, mime: Schema.String }),
        payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
        success: Schema.Struct({
          assetID: Schema.String,
          url: Schema.String,
          mime: Schema.String,
          size: Schema.Number,
        }),
      }),
    )
    .middleware(InstanceContextMiddleware)
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization),
)
