declare module "*?raw" {
  const content: string
  export default content
}

interface ImportMetaEnv {
  readonly OCTO_CHANNEL: string
  readonly OCTO_KB_BASE_URL: string
  readonly OCTO_UXR_MCP_URL: string
  readonly OCTO_SHARE_API_URL: string
  readonly OCTO_SHARE_PAGE_URL: string
  readonly OCTO_PORTABLE_BLACKLIST_URL: string
  readonly OCTO_UPLOAD_ENDPOINT: string
  readonly OCTO_MODEL_USAGE_URL: string
  readonly OCTO_MODEL_USAGE_LOG_FILE: string
  readonly OCTO_REPORT_BASE_URL: string
  readonly OCTO_ARTIFACT_SUCCESS: string
  readonly VITE_OCTO_LOGIN_REQUIRED: string
  readonly OCTO_AUTH_LOGIN_CODE_URL: string
  readonly OCTO_AUTH_LOGIN_STATUS_URL: string
  readonly OCTO_AUTH_LOGIN_PAGE_URL: string
  readonly OCTO_AUTH_TOKEN_EXPIRATION_URL: string
  readonly OCTO_AUTH_TOKEN_REFRESH_URL: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module "virtual:opencode-server" {
  export namespace Server {
    export const listen: typeof import("../../../opencode/dist/types/src/node").Server.listen
    export type Listener = import("../../../opencode/dist/types/src/node").Server.Listener
  }
  export namespace Config {
    export const get: typeof import("../../../opencode/dist/types/src/node").Config.get
    export type Info = import("../../../opencode/dist/types/src/node").Config.Info
  }
  export namespace Log {
    export const init: typeof import("../../../opencode/dist/types/src/node").Log.init
  }
  export namespace Database {
    export const Path: typeof import("../../../opencode/dist/types/src/node").Database.Path
    export const Client: typeof import("../../../opencode/dist/types/src/node").Database.Client
  }
  export namespace JsonMigration {
    export type Progress = import("../../../opencode/dist/types/src/node").JsonMigration.Progress
    export const run: typeof import("../../../opencode/dist/types/src/node").JsonMigration.run
  }
  export const bootstrap: typeof import("../../../opencode/dist/types/src/node").bootstrap
  export const BuiltinMCP: typeof import("../../../opencode/dist/types/src/node").BuiltinMCP
}
