import { Layer, ManagedRuntime } from "effect"
import { attach } from "./run-service"
import * as Observability from "@opencode-ai/core/effect/observability"

import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { Bus } from "@/bus"
import { Auth } from "@/auth"
import { Account } from "@/account/account"
import { Config } from "@/config/config"
import { Git } from "@/git"
import { Ripgrep } from "@/file/ripgrep"
import { File } from "@/file"
import { FileWatcher } from "@/file/watcher"
import { Storage } from "@/storage/storage"
import { Snapshot } from "@/snapshot"
import { Plugin } from "@/plugin"
import { ModelsDev } from "@/provider/models"
import { Provider } from "@/provider/provider"
import { ProviderAuth } from "@/provider/auth"
import { Agent } from "@/agent/agent"
import { Skill } from "@/skill"
import { Discovery } from "@/skill/discovery"
import { Question } from "@/question"
import { Permission } from "@/permission"
import { Todo } from "@/session/todo"
import { Session } from "@/session/session"
import { SessionGroup } from "@/session/session-group"
import { SessionStatus } from "@/session/status"
import { SessionRunState } from "@/session/run-state"
import { SessionProcessor } from "@/session/processor"
import { SessionCompaction } from "@/session/compaction"
import { SessionRevert } from "@/session/revert"
import { SessionSummary } from "@/session/summary"
import { SessionPrompt } from "@/session/prompt"
import { Instruction } from "@/session/instruction"
import { LLM } from "@/session/llm"

import { LSP } from "@/lsp/lsp"
import { MCP } from "@/mcp"
import { McpAuth } from "@/mcp/auth"
import { Command } from "@/command"
import { Truncate } from "@/tool/truncate"
import { ToolRegistry } from "@/tool/registry"
import { Format } from "@/format"
import { InstanceLayer } from "@/project/instance-layer"
import { Project } from "@/project/project"
import { Vcs } from "@/project/vcs"
import { Workspace } from "@/control-plane/workspace"
import { Worktree } from "@/worktree"
import { Pty } from "@/pty"
import { PtyTicket } from "@/pty/ticket"
import { Installation } from "@/installation"
import { ShareNext } from "@/share/share-next"
import { SessionShare } from "@/share/session"
import { SyncEvent } from "@/sync"
import { Comment } from "@/comment"
import { Schedule } from "@/schedule/schedule"
import { Npm } from "@opencode-ai/core/npm"
import { memoMap } from "@opencode-ai/core/effect/memo-map"
import { setAppRuntime, type AppRuntimeRef } from "./app-runtime-ref"

/**
 * Layer list with names. Bundlers have produced `undefined` layers before (a
 * circular import evaluated a binding before assignment); failing with the
 * offending name is far more actionable than Effect's opaque
 * "cannot read properties of undefined (reading 'build')".
 */
const layerNames = [
  "Npm.defaultLayer",
  "AppFileSystem.defaultLayer",
  "Bus.defaultLayer",
  "Auth.defaultLayer",
  "Account.defaultLayer",
  "Config.defaultLayer",
  "Git.defaultLayer",
  "Ripgrep.defaultLayer",
  "File.defaultLayer",
  "FileWatcher.defaultLayer",
  "Storage.defaultLayer",
  "Snapshot.defaultLayer",
  "Plugin.defaultLayer",
  "ModelsDev.defaultLayer",
  "Provider.defaultLayer",
  "ProviderAuth.defaultLayer",
  "Agent.defaultLayer",
  "Skill.defaultLayer",
  "Discovery.defaultLayer",
  "Question.defaultLayer",
  "Permission.defaultLayer",
  "Todo.defaultLayer",
  "Session.defaultLayer",
  "SessionGroup.defaultLayer",
  "SessionStatus.defaultLayer",
  "SessionRunState.defaultLayer",
  "SessionProcessor.defaultLayer",
  "SessionCompaction.defaultLayer",
  "SessionRevert.defaultLayer",
  "SessionSummary.defaultLayer",
  "SessionPrompt.defaultLayer",
  "Instruction.defaultLayer",
  "LLM.defaultLayer",
  "LSP.defaultLayer",
  "MCP.defaultLayer",
  "McpAuth.defaultLayer",
  "Command.defaultLayer",
  "Truncate.defaultLayer",
  "ToolRegistry.defaultLayer",
  "Format.defaultLayer",
  "Comment.defaultLayer",
  "Project.defaultLayer",
  "Vcs.defaultLayer",
  "Workspace.defaultLayer",
  "Worktree.appLayer",
  "Pty.defaultLayer",
  "PtyTicket.defaultLayer",
  "Installation.defaultLayer",
  "ShareNext.defaultLayer",
  "SessionShare.defaultLayer",
  "SyncEvent.defaultLayer",
  "Schedule.defaultLayer",
] as const

const layerValues = [
  Npm.defaultLayer,
  AppFileSystem.defaultLayer,
  Bus.defaultLayer,
  Auth.defaultLayer,
  Account.defaultLayer,
  Config.defaultLayer,
  Git.defaultLayer,
  Ripgrep.defaultLayer,
  File.defaultLayer,
  FileWatcher.defaultLayer,
  Storage.defaultLayer,
  Snapshot.defaultLayer,
  Plugin.defaultLayer,
  ModelsDev.defaultLayer,
  Provider.defaultLayer,
  ProviderAuth.defaultLayer,
  Agent.defaultLayer,
  Skill.defaultLayer,
  Discovery.defaultLayer,
  Question.defaultLayer,
  Permission.defaultLayer,
  Todo.defaultLayer,
  Session.defaultLayer,
  SessionGroup.defaultLayer,
  SessionStatus.defaultLayer,
  SessionRunState.defaultLayer,
  SessionProcessor.defaultLayer,
  SessionCompaction.defaultLayer,
  SessionRevert.defaultLayer,
  SessionSummary.defaultLayer,
  SessionPrompt.defaultLayer,
  Instruction.defaultLayer,
  LLM.defaultLayer,
  LSP.defaultLayer,
  MCP.defaultLayer,
  McpAuth.defaultLayer,
  Command.defaultLayer,
  Truncate.defaultLayer,
  ToolRegistry.defaultLayer,
  Format.defaultLayer,
  Comment.defaultLayer,
  Project.defaultLayer,
  Vcs.defaultLayer,
  Workspace.defaultLayer,
  Worktree.appLayer,
  Pty.defaultLayer,
  PtyTicket.defaultLayer,
  Installation.defaultLayer,
  ShareNext.defaultLayer,
  SessionShare.defaultLayer,
  SyncEvent.defaultLayer,
  Schedule.defaultLayer,
] as const

/**
 * Build the application layer.
 *
 * This is a function, not a module-level constant: this module participates in
 * import cycles (workspace → server → … → app-runtime), and a bundled build may
 * evaluate it before those modules assign their exports. Building the layer on
 * first use avoids reading an undefined binding.
 */
export function appLayer() {
  const missing = layerValues.flatMap((layer, index) => (layer === undefined ? [layerNames[index]] : []))
  if (missing.length > 0) throw new Error(`undefined Effect layers: ${missing.join(", ")}`)
  return Layer.mergeAll(...layerValues).pipe(
    Layer.provideMerge(InstanceLayer.layer),
    Layer.provideMerge(Observability.layer),
  )
}

const makeRuntime = () => ManagedRuntime.make(appLayer(), { memoMap })
type RuntimeHandle = ReturnType<typeof makeRuntime>
let current: RuntimeHandle | undefined
const runtimeHandle = () => (current ??= makeRuntime())

type Runtime = Pick<RuntimeHandle, "runSync" | "runPromise" | "runPromiseExit" | "runFork" | "runCallback" | "dispose">

/** Services provided by AppRuntime — i.e. what an Effect run via AppRuntime.runPromise can yield. */
export type AppServices = ManagedRuntime.ManagedRuntime.Services<RuntimeHandle>
const wrap = (effect: Parameters<RuntimeHandle["runSync"]>[0]) => attach(effect as never) as never

export const AppRuntime: Runtime = {
  runSync(effect) {
    return runtimeHandle().runSync(wrap(effect))
  },
  runPromise(effect, options) {
    return runtimeHandle().runPromise(wrap(effect), options)
  },
  runPromiseExit(effect, options) {
    return runtimeHandle().runPromiseExit(wrap(effect), options)
  },
  runFork(effect) {
    return runtimeHandle().runFork(wrap(effect))
  },
  runCallback(effect) {
    return runtimeHandle().runCallback(wrap(effect))
  },
  dispose: () => runtimeHandle().dispose(),
}

// Late binding for modules that cannot import this module without a cycle.
setAppRuntime(AppRuntime as unknown as AppRuntimeRef)
