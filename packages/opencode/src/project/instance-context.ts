import { LocalContext } from "@/util/local-context"
import { AppFileSystem } from "@opencode-ai/core/filesystem"
import { realpath } from "node:fs/promises"
import type * as Project from "./project"

export interface InstanceContext {
  directory: string
  worktree: string
  project: Project.Info
}

export const context = LocalContext.create<InstanceContext>("instance")

/**
 * Check if a path is within the project boundary.
 * Returns true if path is inside ctx.directory OR ctx.worktree.
 * Paths within the worktree but outside the working directory should not trigger external_directory permission.
 */
export function containsPath(filepath: string, ctx: InstanceContext): boolean {
  if (AppFileSystem.contains(ctx.directory, filepath)) return true
  // Non-git projects set worktree to "/" which would match ANY absolute path.
  // Skip worktree check in this case to preserve external_directory permissions.
  if (ctx.worktree === "/") return false
  return AppFileSystem.contains(ctx.worktree, filepath)
}

/**
 * `containsPath` with symbolic links resolved on both sides.
 *
 * The literal comparison above cannot see through a link: a path that reads as
 * inside the project may point outside it (`<workspace>/link.md` →
 * `/elsewhere/secret.md`). Entry points that read the file system must use this
 * variant before treating a path as inside the boundary. Both sides are
 * resolved, because the project directory itself may contain links (macOS
 * `/var` → `/private/var`), and resolving only the target would turn genuinely
 * internal files into false "external" hits. A path that cannot be resolved
 * (it does not exist) falls back to the literal comparison, which normalizes
 * `..` and therefore still refuses traversals.
 */
export async function containsPathResolved(filepath: string, ctx: InstanceContext): Promise<boolean> {
  const resolve = (target: string) => realpath(target).catch(() => target)
  const [target, directory, worktree] = await Promise.all([
    resolve(filepath),
    resolve(ctx.directory),
    ctx.worktree === "/" ? Promise.resolve("/") : resolve(ctx.worktree),
  ])
  if (AppFileSystem.contains(directory, target)) return true
  if (worktree === "/") return false
  return AppFileSystem.contains(worktree, target)
}
