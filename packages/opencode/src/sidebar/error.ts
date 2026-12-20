export type SidebarErrorCode =
  | "PROJECT_NOT_FOUND"
  | "PROJECT_REMOVED"
  | "PROJECT_PATH_UNAVAILABLE"
  | "PROJECT_PATH_CONFLICT"
  | "PROJECT_BUSY"
  | "PROJECT_DEFAULT_IMMUTABLE"
  | "PROJECT_REORDER_INVALID"
  | "GROUP_NOT_FOUND"
  | "GROUP_SCOPE_MISMATCH"
  | "GROUP_NAME_CONFLICT"
  | "SESSION_NOT_ROOT"
  | "SESSION_SCOPE_MISMATCH"
  | "SESSION_TARGET_MISMATCH"
  | "DRAFT_REVISION_CONFLICT"
  | "DRAFT_TARGET_INVALID"
  | "DRAFT_PENDING_SUBMISSION"
  | "SUBMISSION_KEY_CONFLICT"
  | "SUBMISSION_NOT_FOUND"
  | "SUBMISSION_TARGET_CHANGED"
  | "MIGRATION_IN_PROGRESS"
  | "METADATA_SERVER_UNAVAILABLE"
  | "SCOPE_INVALID"
  | "SESSION_SECTION_INVALID"
  | "SEARCH_TYPE_INVALID"
  | "INVALID_CURSOR"
  | "INVALID_LIMIT"
  | "INVALID_BODY"

const statusFor = (code: SidebarErrorCode) => {
  if (
    code === "PROJECT_NOT_FOUND" ||
    code === "PROJECT_REMOVED" ||
    code === "GROUP_NOT_FOUND" ||
    code === "SESSION_TARGET_MISMATCH" ||
    code === "SUBMISSION_NOT_FOUND"
  )
    return 404
  if (
    code === "PROJECT_PATH_CONFLICT" ||
    code === "PROJECT_BUSY" ||
    code === "GROUP_NAME_CONFLICT" ||
    code === "DRAFT_REVISION_CONFLICT" ||
    code === "DRAFT_PENDING_SUBMISSION" ||
    code === "SUBMISSION_KEY_CONFLICT" ||
    code === "SUBMISSION_TARGET_CHANGED" ||
    code === "MIGRATION_IN_PROGRESS"
  )
    return 409
  if (code === "METADATA_SERVER_UNAVAILABLE") return 503
  return 400
}

export class SidebarError extends Error {
  override readonly name = "SidebarError"
  readonly status: number

  constructor(
    readonly code: SidebarErrorCode,
    message: string,
  ) {
    super(message)
    this.status = statusFor(code)
  }
}

export * as SidebarErrors from "./error"
