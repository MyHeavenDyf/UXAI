// 全局配置写入后的实例销毁策略(仅针对 memory 字段)。
//
// 背景:全局配置一旦变更,服务端会销毁全部项目实例以便各服务重新读取配置;
// 而实例销毁会取消该项目下所有进行中的会话轮次(见 session/run-state 的 finalizer),
// 用户在对话进行中切换"记忆全景"开关就会导致会话被中断。
//
// memory 的全部字段(enabled / personal / model / budget_tokens / extraction_interval_seconds /
// batch_tokens)都在运行时经 config.get() 读取:请求注入、后台提取、提交守卫均如此,
// 且 Config.updateGlobal 写入后已 invalidate 缓存——因此只改 memory 时无需销毁实例。
// 其他字段的变更保持既有行为(销毁全部实例),本模块不改变它们。
export const needsInstanceDisposal = (changedKeys: readonly string[]) => changedKeys.some((key) => key !== "memory")

export * as MemoryConfigReload from "./config-reload"
