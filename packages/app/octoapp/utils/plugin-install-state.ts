import type { RuntimePluginChangeResult } from "./runtime-composition"

export type PluginInstallPhase = "idle" | "installing" | "cancelling" | "applying" | "done" | "error" | "unknown"

/**
 * Module-level install state survives closing and reopening the settings
 * dialog. It is deliberately not durable across an application restart: the
 * native manager does not retain completed request results, so the UI tells the
 * user to re-check after a restart.
 */
export type PluginInstallState = {
  directory: string
  requestId: string
  spec: string
  registry?: string | null
  expected?: { name: string; version: string }
  phase: PluginInstallPhase
  pending: boolean
  logs: string
  result?: RuntimePluginChangeResult
  error?: string
}

const installs = new Map<string, PluginInstallState>()

export function getPluginInstallState(directory: string) {
  return installs.get(directory)
}

export function setPluginInstallState(directory: string, state: PluginInstallState) {
  installs.set(directory, state)
}

export function updatePluginInstallState(
  directory: string,
  patch: Partial<Omit<PluginInstallState, "directory" | "requestId" | "spec">>,
) {
  const current = installs.get(directory)
  if (!current) return undefined
  const next = { ...current, ...patch }
  installs.set(directory, next)
  return next
}

export function clearPluginInstallState(directory: string) {
  installs.delete(directory)
}
