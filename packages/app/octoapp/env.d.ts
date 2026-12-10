interface ImportMetaEnv {
  readonly VITE_OPENCODE_SERVER_HOST: string
  readonly VITE_OPENCODE_SERVER_PORT: string
  readonly VITE_OPENCODE_CHANNEL?: "dev" | "beta" | "prod"
  readonly VITE_OCTO_UPLOAD_ENDPOINT?: string
  readonly VITE_OCTO_LOGIN_REQUIRED?: string
  readonly VITE_OCTO_AUTH_AVATAR_BASE_URL?: string
  readonly VITE_OCTO_BASE_URL?: string
  /** 设计系统页的网址（设计系统平台的独立网页，内嵌显示） */
  readonly VITE_OCTO_DESIGN_SYSTEM_URL?: string
  readonly VITE_SENTRY_DSN?: string
  readonly VITE_SENTRY_ENVIRONMENT?: string
  readonly VITE_SENTRY_RELEASE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

export declare module "solid-js" {
  namespace JSX {
    interface Directives {
      sortable: true
    }
  }
}
