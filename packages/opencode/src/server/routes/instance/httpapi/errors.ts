import { Schema } from "effect"

export class ApiBadRequestError extends Schema.ErrorClass<ApiBadRequestError>("BadRequestError")(
  { message: Schema.String },
  { httpApiStatus: 400 },
) {}

// 记忆管理接口的 400:除可读消息外携带稳定原因码(如 topic-conflict、session-not-found),
// 响应体 { message, reason } 与 legacy Hono 路由一致,供 SDK/前端展示可理解的提示
export class ApiMemoryBadRequestError extends Schema.ErrorClass<ApiMemoryBadRequestError>("MemoryBadRequestError")(
  { message: Schema.String, reason: Schema.String },
  { httpApiStatus: 400 },
) {}

export class ApiInternalServerError extends Schema.ErrorClass<ApiInternalServerError>("InternalServerError")(
  { message: Schema.String },
  { httpApiStatus: 500 },
) {}

export class ApiNotFoundError extends Schema.ErrorClass<ApiNotFoundError>("NotFoundError")(
  {
    name: Schema.Literal("NotFoundError"),
    data: Schema.Struct({
      message: Schema.String,
    }),
  },
  { httpApiStatus: 404 },
) {}

export function notFound(message: string) {
  return new ApiNotFoundError({
    name: "NotFoundError",
    data: { message },
  })
}
