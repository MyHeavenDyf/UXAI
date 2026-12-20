import { SidebarQuery } from "./query"

// M1-04 moves the source to sidebar_project; the response contract remains
// global-sidebar/bootstrap with migration and conflict status.
export function read(input?: { scope?: string }) {
  return SidebarQuery.bootstrap(input)
}

export * as SidebarBootstrap from "./bootstrap"
