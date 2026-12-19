export type SessionView = {
  sid?: string
  directory: string
  generation: number
}

export function isSameSessionView(a: SessionView, b: SessionView): boolean {
  return a.sid === b.sid && a.directory === b.directory && a.generation === b.generation
}
