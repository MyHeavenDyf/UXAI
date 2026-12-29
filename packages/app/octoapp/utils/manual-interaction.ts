/** 用户主动发送/继续生成的内部来源标记；服务端读取后剥离，不进入持久化 extra。 */
export const MANUAL_INTERACTION = { octoInteraction: "manual" } as const

/** session.continue 没有 extra 字段，用内部 header 传递同一来源标记。 */
export const MANUAL_CONTINUE_HEADERS = { "x-octo-interaction": "manual" } as const
