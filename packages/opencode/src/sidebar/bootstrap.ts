import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { Project } from "@/project/project"
import { enabledScopes } from "./scope"

// M0 technical spike: read the existing project table directly. M1 replaces this
// source with sidebar_project/sidebar_project_path. The route is deliberately
// global and must stay free of InstanceStore, Config, Plugin, or watcher access.
export function read() {
  return {
    enabledScopes: enabledScopes(),
    defaultProject: null,
    projects: Project.list().map((project, position) => ({
      id: project.id,
      kind: "linked" as const,
      baseProjectId: project.id,
      displayName: project.name,
      path: project.worktree,
      pinned: false,
      position,
    })),
    migration: { state: "done" as const },
    version: InstallationVersion,
  }
}

export * as SidebarBootstrap from "./bootstrap"
