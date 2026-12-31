import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { ModelStatusSchema } from "@/model-status/schema"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware } from "../middleware/workspace-routing"
import { ApiNotFoundError } from "../errors"
import { described } from "./metadata"

const root = "/model-status"

export const ModelStatusApi = HttpApi.make("model-status")
  .add(
    HttpApiGroup.make("model-status")
      .add(
        HttpApiEndpoint.get("list", root, {
          success: described(ModelStatusSchema.SnapshotResponse, "Model status snapshot"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "modelStatus.list",
            summary: "List model status",
            description: "Status of every configured model: local usage plus the latest provider health check.",
          }),
        ),
        HttpApiEndpoint.get("get", `${root}/:modelKey`, {
          params: { modelKey: Schema.String },
          success: described(ModelStatusSchema.ModelStatus, "Model status"),
          error: [ApiNotFoundError],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "modelStatus.get",
            summary: "Get model status",
            description: "Status of a single model. The modelKey path segment must be URL encoded.",
          }),
        ),
        HttpApiEndpoint.post("refresh", `${root}/refresh`, {
          payload: ModelStatusSchema.RefreshPayload,
          success: described(ModelStatusSchema.RefreshResponse, "Triggered probe tasks"),
          error: [HttpApiError.BadRequest],
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "modelStatus.refresh",
            summary: "Refresh model status",
            description: "Trigger provider health probes. In-flight probes are reused, never duplicated.",
          }),
        ),
      )
      .annotateMerge(
        OpenApi.annotations({
          title: "model-status",
          description: "Model status routes.",
        }),
      )
      .middleware(InstanceContextMiddleware)
      .middleware(WorkspaceRoutingMiddleware)
      .middleware(Authorization),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "opencode HttpApi",
      version: "0.0.1",
      description: "Effect HttpApi surface for instance routes.",
    }),
  )
